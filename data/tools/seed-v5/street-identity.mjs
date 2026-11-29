import {Buffer} from 'node:buffer';
import {createHash} from 'node:crypto';

const streetNamespaceUuid = 'd5f3a1c2-7b4e-4f6a-9c8d-0e1b2a3c4d5e';
const streetNamespaceBytes = Buffer.from(streetNamespaceUuid.replaceAll('-', ''), 'hex');
const earthRadiusMetres = 6371008.8;
const geometryTolerance = 1e-12;
const lengthTieToleranceMetres = 1e-6;

// Fold matching names without transliterating or changing the value kept on the street object.
export function foldName(name) {
  return name.trim().split(/\s+/u).join(' ').toLowerCase();
}

// Return the RFC 4122 UUID v5 for a scope entity and its folded street name.
export function localStreetEntityId(scopeEntityId, streetName) {
  if (typeof scopeEntityId !== 'string' || typeof streetName !== 'string') {
    throw new TypeError('a street identity needs a scope entity ID and name');
  }
  const foldedName = foldName(streetName);
  const identityName = JSON.stringify([scopeEntityId, foldedName]);
  const digest = createHash('sha1').update(streetNamespaceBytes).update(identityName).digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `local:${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function featuresOf(source) {
  if (Array.isArray(source)) return source;
  return source?.features ?? [];
}

function polygonsOf(geometry) {
  if (geometry?.type === 'Polygon') return [geometry.coordinates];
  if (geometry?.type === 'MultiPolygon') return geometry.coordinates;
  return [];
}

function compareStrings(first, second) {
  if (first < second) return -1;
  if (first > second) return 1;
  return 0;
}

function boundsOfRings(rings) {
  const coordinates = rings.flat();
  if (coordinates.length === 0) return undefined;
  let west = Number.POSITIVE_INFINITY;
  let south = Number.POSITIVE_INFINITY;
  let east = Number.NEGATIVE_INFINITY;
  let north = Number.NEGATIVE_INFINITY;
  for (const [longitude, latitude] of coordinates) {
    west = Math.min(west, longitude);
    south = Math.min(south, latitude);
    east = Math.max(east, longitude);
    north = Math.max(north, latitude);
  }
  return {west, south, east, north};
}

function areaEntries(source, scopeIdForFeature) {
  const entries = [];
  for (const feature of featuresOf(source)) {
    const scopeEntityId = scopeIdForFeature(feature);
    if (typeof scopeEntityId !== 'string') continue;
    for (const rings of polygonsOf(feature.geometry)) {
      const bounds = boundsOfRings(rings);
      if (bounds) entries.push({scopeEntityId, rings, bounds});
    }
  }
  return entries.sort((first, second) => compareStrings(first.scopeEntityId, second.scopeEntityId));
}

// Build the settlement-first polygon index shared by road and address identity lookups.
export function createStreetScopeIndex(settlementAreas, municipalities) {
  const settlementEntries = areaEntries(settlementAreas, feature => feature.properties?.settlementEntityId);
  const municipalityEntries = areaEntries(municipalities, feature =>
    feature.properties?.kind === 'municipality' ? feature.properties.entityId : undefined);
  const settlementEntityIds = new Set(settlementEntries.map(entry => entry.scopeEntityId));
  return {settlementEntries, municipalityEntries, settlementEntityIds};
}

function pointOnSegment(point, start, end) {
  const longitudeSpan = end[0] - start[0];
  const latitudeSpan = end[1] - start[1];
  const cross = longitudeSpan * (point[1] - start[1]) - latitudeSpan * (point[0] - start[0]);
  if (Math.abs(cross) > geometryTolerance) return false;
  return point[0] >= Math.min(start[0], end[0]) - geometryTolerance &&
    point[0] <= Math.max(start[0], end[0]) + geometryTolerance &&
    point[1] >= Math.min(start[1], end[1]) - geometryTolerance &&
    point[1] <= Math.max(start[1], end[1]) + geometryTolerance;
}

function pointInRing(point, ring) {
  let isInside = false;
  for (let index = 0; index < ring.length; index += 1) {
    const start = ring[index];
    const end = ring[(index + 1) % ring.length];
    if (pointOnSegment(point, start, end)) return 'boundary';
    const crossesLatitude = (start[1] > point[1]) !== (end[1] > point[1]);
    if (!crossesLatitude) continue;
    const crossingLongitude = start[0] + (point[1] - start[1]) * (end[0] - start[0]) / (end[1] - start[1]);
    if (point[0] < crossingLongitude) isInside = !isInside;
  }
  return isInside ? 'inside' : 'outside';
}

function pointInPolygon(point, rings) {
  if (rings.length === 0) return false;
  const outerRelation = pointInRing(point, rings[0]);
  if (outerRelation === 'outside') return false;
  if (outerRelation === 'boundary') return true;
  for (const hole of rings.slice(1)) {
    const holeRelation = pointInRing(point, hole);
    if (holeRelation === 'boundary') return true;
    if (holeRelation === 'inside') return false;
  }
  return true;
}

function pointInAreaEntries(point, entries) {
  return entries.find(entry => {
    const {west, south, east, north} = entry.bounds;
    const isInBounds = point[0] >= west && point[0] <= east && point[1] >= south && point[1] <= north;
    return isInBounds && pointInPolygon(point, entry.rings);
  });
}

function validPosition(point) {
  return Array.isArray(point) && point.length >= 2 && point.slice(0, 2).every(Number.isFinite);
}

// Return the settlement at a point, or its municipality when the point is outside settlements.
export function scopeEntityIdForPoint(point, scopeIndex) {
  if (!validPosition(point)) return undefined;
  const settlement = pointInAreaEntries(point, scopeIndex.settlementEntries);
  if (settlement) return settlement.scopeEntityId;
  return pointInAreaEntries(point, scopeIndex.municipalityEntries)?.scopeEntityId;
}

function segmentBounds(start, end) {
  return {
    west: Math.min(start[0], end[0]),
    south: Math.min(start[1], end[1]),
    east: Math.max(start[0], end[0]),
    north: Math.max(start[1], end[1])
  };
}

function boundsOverlap(first, second) {
  return first.west <= second.east && first.east >= second.west &&
    first.south <= second.north && first.north >= second.south;
}

function crossingFraction(start, end, boundaryStart, boundaryEnd) {
  const directionLongitude = end[0] - start[0];
  const directionLatitude = end[1] - start[1];
  const edgeLongitude = boundaryEnd[0] - boundaryStart[0];
  const edgeLatitude = boundaryEnd[1] - boundaryStart[1];
  const denominator = directionLongitude * edgeLatitude - directionLatitude * edgeLongitude;
  if (Math.abs(denominator) <= geometryTolerance) return undefined;

  const offsetLongitude = boundaryStart[0] - start[0];
  const offsetLatitude = boundaryStart[1] - start[1];
  const fraction = (offsetLongitude * edgeLatitude - offsetLatitude * edgeLongitude) / denominator;
  const edgeFraction = (offsetLongitude * directionLatitude - offsetLatitude * directionLongitude) / denominator;
  const crossesRoadInterior = fraction > geometryTolerance && fraction < 1 - geometryTolerance;
  const crossesBoundarySegment = edgeFraction >= -geometryTolerance && edgeFraction <= 1 + geometryTolerance;
  return crossesRoadInterior && crossesBoundarySegment ? fraction : undefined;
}

function boundaryCuts(start, end, entries) {
  const cuts = [0, 1];
  for (const entry of entries) {
    for (const ring of entry.rings) {
      for (let index = 0; index < ring.length; index += 1) {
        const fraction = crossingFraction(start, end, ring[index], ring[(index + 1) % ring.length]);
        if (fraction !== undefined) cuts.push(fraction);
      }
    }
  }
  cuts.sort((first, second) => first - second);
  const uniqueCuts = [];
  for (const fraction of cuts) {
    const previousCut = uniqueCuts.at(-1);
    if (previousCut === undefined || fraction - previousCut > 1e-10) uniqueCuts.push(fraction);
  }
  return uniqueCuts;
}

function interpolatePosition(start, end, fraction) {
  return [
    start[0] + (end[0] - start[0]) * fraction,
    start[1] + (end[1] - start[1]) * fraction
  ];
}

function segmentLengthMetres(start, end) {
  const latitudeStart = start[1] * Math.PI / 180;
  const latitudeEnd = end[1] * Math.PI / 180;
  const latitudeDifference = latitudeEnd - latitudeStart;
  const longitudeDifference = (end[0] - start[0]) * Math.PI / 180;
  const haversine = Math.sin(latitudeDifference / 2) ** 2 +
    Math.cos(latitudeStart) * Math.cos(latitudeEnd) * Math.sin(longitudeDifference / 2) ** 2;
  return 2 * earthRadiusMetres * Math.asin(Math.sqrt(haversine));
}

function addSegmentLengths(lengthsByScope, start, end, scopeIndex) {
  const bounds = segmentBounds(start, end);
  const settlementCandidates = scopeIndex.settlementEntries.filter(entry => boundsOverlap(bounds, entry.bounds));
  const municipalityCandidates = scopeIndex.municipalityEntries.filter(entry => boundsOverlap(bounds, entry.bounds));
  const candidates = [...settlementCandidates, ...municipalityCandidates];
  const cuts = boundaryCuts(start, end, candidates);

  for (let index = 1; index < cuts.length; index += 1) {
    const startFraction = cuts[index - 1];
    const endFraction = cuts[index];
    if (endFraction <= startFraction) continue;
    const midpoint = interpolatePosition(start, end, (startFraction + endFraction) / 2);
    const scopeEntityId = scopeEntityIdForPoint(midpoint, {
      settlementEntries: settlementCandidates,
      municipalityEntries: municipalityCandidates
    });
    if (scopeEntityId === undefined) continue;
    const intervalStart = interpolatePosition(start, end, startFraction);
    const intervalEnd = interpolatePosition(start, end, endFraction);
    const lengthMetres = segmentLengthMetres(intervalStart, intervalEnd);
    lengthsByScope.set(scopeEntityId, (lengthsByScope.get(scopeEntityId) ?? 0) + lengthMetres);
  }
}

function compareScopeLengths(first, second) {
  const lengthDifference = second[1] - first[1];
  if (Math.abs(lengthDifference) > lengthTieToleranceMetres) return lengthDifference;
  return compareStrings(first[0], second[0]);
}

// Split every way part at polygon edges. If a settlement covers the way, choose the settlement holding the greatest
// total length; otherwise choose its municipality. Ties use the lexicographically first entity ID.
export function scopeEntityIdForLines(geometries, scopeIndex) {
  const lengthsByScope = new Map();
  for (const geometry of geometries) {
    if (geometry?.type !== 'LineString' || geometry.coordinates.length < 2) continue;
    for (let index = 1; index < geometry.coordinates.length; index += 1) {
      addSegmentLengths(lengthsByScope, geometry.coordinates[index - 1], geometry.coordinates[index], scopeIndex);
    }
  }
  const settlementLengths = [...lengthsByScope.entries()].filter(([entityId]) =>
    scopeIndex.settlementEntityIds.has(entityId));
  const lengthsToCompare = settlementLengths.length > 0
    ? settlementLengths
    : [...lengthsByScope.entries()];
  return lengthsToCompare.sort(compareScopeLengths)[0]?.[0];
}

function ringAreaAndCentroid(ring) {
  let twiceArea = 0;
  let longitudeTotal = 0;
  let latitudeTotal = 0;
  for (let index = 0; index < ring.length; index += 1) {
    const first = ring[index];
    const second = ring[(index + 1) % ring.length];
    const cross = first[0] * second[1] - second[0] * first[1];
    twiceArea += cross;
    longitudeTotal += (first[0] + second[0]) * cross;
    latitudeTotal += (first[1] + second[1]) * cross;
  }
  if (Math.abs(twiceArea) <= geometryTolerance) return {area: 0, centroid: undefined};
  return {
    area: Math.abs(twiceArea) / 2,
    centroid: [longitudeTotal / (3 * twiceArea), latitudeTotal / (3 * twiceArea)]
  };
}

function polygonArea(rings) {
  return Math.max(0, ringAreaAndCentroid(rings[0]).area -
    rings.slice(1).reduce((total, ring) => total + ringAreaAndCentroid(ring).area, 0));
}

function polygonCentroid(rings) {
  const outer = ringAreaAndCentroid(rings[0]);
  if (outer.centroid === undefined) return undefined;
  let totalArea = outer.area;
  let longitudeTotal = outer.centroid[0] * outer.area;
  let latitudeTotal = outer.centroid[1] * outer.area;
  for (const hole of rings.slice(1)) {
    const holeCentroid = ringAreaAndCentroid(hole);
    if (holeCentroid.centroid === undefined) continue;
    totalArea -= holeCentroid.area;
    longitudeTotal -= holeCentroid.centroid[0] * holeCentroid.area;
    latitudeTotal -= holeCentroid.centroid[1] * holeCentroid.area;
  }
  if (totalArea <= geometryTolerance) return outer.centroid;
  return [longitudeTotal / totalArea, latitudeTotal / totalArea];
}

function horizontalIntersections(latitude, rings) {
  const longitudes = [];
  for (const ring of rings) {
    for (let index = 0; index < ring.length; index += 1) {
      const start = ring[index];
      const end = ring[(index + 1) % ring.length];
      const crossesLatitude = (start[1] > latitude) !== (end[1] > latitude);
      if (!crossesLatitude) continue;
      longitudes.push(start[0] + (latitude - start[1]) * (end[0] - start[0]) / (end[1] - start[1]));
    }
  }
  return longitudes.sort((first, second) => first - second);
}

function widestInteriorPoint(rings) {
  const latitudes = [...new Set(rings.flat().map(([, latitude]) => latitude))].sort((a, b) => a - b);
  const scanlines = [(latitudes[0] + latitudes.at(-1)) / 2];
  for (let index = 1; index < latitudes.length; index += 1) {
    scanlines.push((latitudes[index - 1] + latitudes[index]) / 2);
  }
  let bestPoint;
  let widestSpan = 0;
  for (const latitude of scanlines) {
    const longitudes = horizontalIntersections(latitude, rings);
    for (let index = 1; index < longitudes.length; index += 1) {
      const west = longitudes[index - 1];
      const east = longitudes[index];
      const point = [(west + east) / 2, latitude];
      const width = east - west;
      if (width <= widestSpan || !pointInPolygon(point, rings)) continue;
      bestPoint = point;
      widestSpan = width;
    }
  }
  return bestPoint;
}

// Return a deterministic point on the footprint interior, falling back from an exterior centroid for concave shapes.
export function representativePoint(geometry) {
  const polygons = polygonsOf(geometry).filter(rings => rings[0]?.length > 0);
  const rings = polygons.sort((first, second) => polygonArea(second) - polygonArea(first))[0];
  if (!rings) return undefined;
  const centroid = polygonCentroid(rings);
  if (centroid && pointInPolygon(centroid, rings)) return centroid;
  return widestInteriorPoint(rings);
}
