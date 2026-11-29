// Exact decimal polygon geometry shared by the version-5 checks and the one-time seeders. Published coordinates are
// decimal text, so converting them to one integer scale keeps a point on a shared outline inside that outline.

export function polygonRings(geometry) {
  if (geometry?.type === 'Polygon') return [geometry.coordinates];
  if (geometry?.type === 'MultiPolygon') return geometry.coordinates;
  return [];
}

function decimalParts(value) {
  if (!Number.isFinite(value)) throw new Error(`coordinate is not finite: ${value}`);
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(String(value));
  if (!match) throw new Error(`coordinate is not a decimal: ${value}`);
  const fraction = match[3] ?? '';
  return {
    isNegative: match[1] === '-',
    digits: `${match[2]}${fraction}`,
    exponent: Number(match[4] ?? 0) - fraction.length
  };
}

function decimalScale(parts) {
  return parts.reduce((scale, part) => Math.max(scale, -part.exponent), 0);
}

function integerCoordinate(parts, scale) {
  const magnitude = BigInt(parts.digits) * 10n ** BigInt(scale + parts.exponent);
  return parts.isNegative ? -magnitude : magnitude;
}

function integerPoint(point, scale) {
  return [decimalParts(point[0]), decimalParts(point[1])]
    .map(parts => integerCoordinate(parts, scale));
}

function integerPolygons(geometry, scale) {
  return polygonRings(geometry).map(rings => rings.map(ring => ring.map(point => integerPoint(point, scale))));
}

function scaledGeometries(geometries, extraPoints = []) {
  const parts = [
    ...geometries.flatMap(geometry =>
      polygonRings(geometry).flatMap(rings =>
        rings.flatMap(ring => ring.flatMap(point => [decimalParts(point[0]), decimalParts(point[1])])))),
    ...extraPoints.flatMap(point => [decimalParts(point[0]), decimalParts(point[1])])
  ];
  const scale = decimalScale(parts);
  return {scale, polygons: geometries.map(geometry => integerPolygons(geometry, scale))};
}

// Twice the signed triangle area; zero means the point lies on the edge's line.
function orientation(start, end, point) {
  const longitudeSpan = end[0] - start[0];
  const latitudeSpan = end[1] - start[1];
  return longitudeSpan * (point[1] - start[1]) - latitudeSpan * (point[0] - start[0]);
}

function squaredLength(start, end) {
  const longitudeSpan = end[0] - start[0];
  const latitudeSpan = end[1] - start[1];
  return longitudeSpan * longitudeSpan + latitudeSpan * latitudeSpan;
}

// A zero-length closing edge is only the vertex itself, not every collinear point.
function pointOnEdge(point, start, end) {
  const lengthSquared = squaredLength(start, end);
  if (lengthSquared === 0n) return point[0] === start[0] && point[1] === start[1];
  if (orientation(start, end, point) !== 0n) return false;
  const along = (point[0] - start[0]) * (end[0] - start[0]) + (point[1] - start[1]) * (end[1] - start[1]);
  return along >= 0n && along <= lengthSquared;
}

function pointOnRingEdge(point, ring) {
  return ring.some((vertex, index) => pointOnEdge(point, vertex, ring[(index + 1) % ring.length]));
}

// Even-odd ray casting on integer coordinates; true when the point lies inside the closed ring.
function isInsideIntegerRing([longitude, latitude], ring) {
  let isInside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const [startLongitude, startLatitude] = ring[previous];
    const [endLongitude, endLatitude] = ring[index];
    const latitudeSpan = endLatitude - startLatitude;
    if ((startLatitude > latitude) === (endLatitude > latitude)) continue;
    const crossingNumerator = startLongitude * latitudeSpan +
      (latitude - startLatitude) * (endLongitude - startLongitude);
    const crossedLongitude = longitude * latitudeSpan;
    const isCrossing = latitudeSpan > 0n
      ? crossedLongitude < crossingNumerator
      : crossedLongitude > crossingNumerator;
    if (isCrossing) isInside = !isInside;
  }
  return isInside;
}

// A point on any ring edge is inside (a shared outline is allowed); a point in a hole is not.
function ringsBounds(rings) {
  const points = rings.flat();
  const bounds = {minX: points[0][0], maxX: points[0][0], minY: points[0][1], maxY: points[0][1]};
  for (const [x, y] of points.slice(1)) {
    if (x < bounds.minX) bounds.minX = x;
    if (x > bounds.maxX) bounds.maxX = x;
    if (y < bounds.minY) bounds.minY = y;
    if (y > bounds.maxY) bounds.maxY = y;
  }
  return bounds;
}

function boundsOverlap(first, second) {
  return !(first.maxX < second.minX || second.maxX < first.minX ||
    first.maxY < second.minY || second.maxY < first.minY);
}

function pointInBounds(point, bounds) {
  return point[0] >= bounds.minX && point[0] <= bounds.maxX &&
    point[1] >= bounds.minY && point[1] <= bounds.maxY;
}

function pointInsideIntegerPolygon(point, rings) {
  if (rings.some(ring => pointOnRingEdge(point, ring))) return true;
  if (!isInsideIntegerRing(point, rings[0])) return false;
  return rings.slice(1).every(hole => !isInsideIntegerRing(point, hole));
}

// Strictly inside a polygon, with a boundary point treated as outside.
function strictlyInsideIntegerPolygon(point, rings) {
  if (rings.some(ring => pointOnRingEdge(point, ring))) return false;
  if (!isInsideIntegerRing(point, rings[0])) return false;
  return rings.slice(1).every(hole => !isInsideIntegerRing(point, hole));
}

function edgeSide(start, end, point) {
  const signedArea = orientation(start, end, point);
  if (signedArea === 0n) return 0;
  return signedArea > 0n ? 1 : -1;
}

// Only endpoints strictly on opposite sides count; a shared or touching edge does not cross.
function edgesCrossProperly(firstStart, firstEnd, secondStart, secondEnd) {
  return edgeSide(firstStart, firstEnd, secondStart) * edgeSide(firstStart, firstEnd, secondEnd) < 0 &&
    edgeSide(secondStart, secondEnd, firstStart) * edgeSide(secondStart, secondEnd, firstEnd) < 0;
}

function edgesTouch(firstStart, firstEnd, secondStart, secondEnd) {
  return edgesCrossProperly(firstStart, firstEnd, secondStart, secondEnd) ||
    collinearOverlap(firstStart, firstEnd, secondStart, secondEnd) ||
    samePoint(firstStart, secondStart) || samePoint(firstStart, secondEnd) ||
    samePoint(firstEnd, secondStart) || samePoint(firstEnd, secondEnd);
}

// Only edges whose bounding boxes meet can touch. Sweeping by the leftmost coordinate keeps a long coastline linear
// instead of comparing every edge with every other edge; the exact comparison above still decides each candidate.
function edgeBounds(edge) {
  const [[startX, startY], [endX, endY]] = edge;
  return {
    minX: startX < endX ? startX : endX,
    maxX: startX < endX ? endX : startX,
    minY: startY < endY ? startY : endY,
    maxY: startY < endY ? endY : startY
  };
}

function indexedEdges(edges, source = 0) {
  return edges.map((edge, index) => ({edge, index, source, ...edgeBounds(edge)}));
}

function compareIndexedEdges(first, second) {
  if (first.minX !== second.minX) return first.minX < second.minX ? -1 : 1;
  if (first.source !== second.source) return first.source - second.source;
  return first.index - second.index;
}

// Visits only edges from different lists whose bounding boxes overlap. The exact predicate still decides each pair.
function nearbyEdgePairs(firstEdges, secondEdges, visit) {
  const indexed = [...indexedEdges(firstEdges), ...indexedEdges(secondEdges, 1)]
    .sort(compareIndexedEdges);
  const active = [];
  for (const current of indexed) {
    for (let index = active.length - 1; index >= 0; index -= 1) {
      const previous = active[index];
      if (previous.maxX < current.minX) {
        active.splice(index, 1);
        continue;
      }
      if (previous.source === current.source) continue;
      if (current.minY > previous.maxY || previous.minY > current.maxY) continue;
      if (visit(previous.edge, current.edge)) return true;
    }
    active.push(current);
  }
  return false;
}

function ringEdgesTouch(edges) {
  const indexed = indexedEdges(edges).sort(compareIndexedEdges);
  const active = [];
  for (const current of indexed) {
    for (let index = active.length - 1; index >= 0; index -= 1) {
      const previous = active[index];
      if (previous.maxX < current.minX) {
        active.splice(index, 1);
        continue;
      }
      if (current.minY > previous.maxY || previous.minY > current.maxY) continue;
      const areNeighbours = Math.abs(previous.index - current.index) === 1 ||
        Math.min(previous.index, current.index) === 0 &&
        Math.max(previous.index, current.index) === edges.length - 1;
      if (areNeighbours) continue;
      const [firstStart, firstEnd] = previous.edge;
      const [secondStart, secondEnd] = current.edge;
      if (edgesTouch(firstStart, firstEnd, secondStart, secondEnd)) return true;
    }
    active.push(current);
  }
  return false;
}

function ringEdgesCross(firstRing, secondRing) {
  const firstEdges = firstRing.slice(0, -1).map((start, index) => [start, firstRing[index + 1]]);
  const secondEdges = secondRing.slice(0, -1).map((start, index) => [start, secondRing[index + 1]]);
  return nearbyEdgePairs(firstEdges, secondEdges, (first, second) =>
    edgesCrossProperly(first[0], first[1], second[0], second[1]));
}

function polygonEdgesCross(firstRings, secondRings) {
  return firstRings.some(firstRing => secondRings.some(secondRing => ringEdgesCross(firstRing, secondRing)));
}

function pointInsideShadePolygon(point, rings) {
  return isInsideIntegerRing(point, rings[0]) && rings.slice(1).every(hole => !isInsideIntegerRing(point, hole));
}

// Twice the signed ring area on the common integer scale. A positive ring runs counterclockwise.
function signedRingArea(ring) {
  let doubledArea = 0n;
  for (let index = 0; index < ring.length; index += 1) {
    const [longitude, latitude] = ring[index];
    const [nextLongitude, nextLatitude] = ring[(index + 1) % ring.length];
    doubledArea += longitude * nextLatitude - nextLongitude * latitude;
  }
  return doubledArea;
}

// Twice the ring area, with the sign removed for comparisons of hole and outline size.
function integerRingArea(ring) {
  const doubledArea = signedRingArea(ring);
  return doubledArea < 0n ? -doubledArea : doubledArea;
}

const samePoint = (first, second) => first[0] === second[0] && first[1] === second[1];

function ringValidityProblem(ring) {
  const edges = ring.slice(0, -1).map((start, index) => [start, ring[index + 1]]);
  if (ringEdgesTouch(edges)) return 'ring edges cross or touch';
  return signedRingArea(ring) === 0n ? 'ring has no area' : null;
}

function polygonValidityProblem(rings) {
  const ringProblem = rings.map(ringValidityProblem).find(Boolean);
  if (ringProblem) return ringProblem;
  for (let first = 0; first < rings.length; first += 1) {
    for (let second = first + 1; second < rings.length; second += 1) {
      if (ringEdgesCross(rings[first], rings[second])) return 'polygon rings cross';
    }
  }
  return rings.slice(1).some(hole => hole.some(point => !strictlyInsideIntegerPolygon(point, [rings[0]])))
    ? 'a hole is outside its polygon'
    : null;
}

// Returns why a Polygon or MultiPolygon is not a set of simple closed shapes, or null.
export function geometryValidityProblem(geometry) {
  const {polygons} = scaledGeometries([geometry]);
  return polygons.flat().map(polygonValidityProblem).find(Boolean) ?? null;
}

function boundaryEdges(rings, isOutline) {
  const area = signedRingArea(rings[0]);
  const isCounterclockwise = area > 0n;
  const isForward = isOutline ? isCounterclockwise : !isCounterclockwise;
  const orientedRing = isForward ? rings[0].slice(0, -1) : [...rings[0]].reverse().slice(0, -1);
  return orientedRing.map((start, index) => [start, orientedRing[(index + 1) % orientedRing.length]]);
}

const segmentKey = (start, end) => `${start[0]},${start[1]}|${end[0]},${end[1]}`;
const pointKey = point => `${point[0]},${point[1]}`;

function cancelSharedEdges(geometries) {
  const {polygons} = scaledGeometries(geometries);
  const remaining = new Map();
  for (const geometryPolygons of polygons) {
    for (const rings of geometryPolygons) {
      for (const [index, ring] of rings.entries()) {
        for (const edge of boundaryEdges([ring], index === 0)) {
          const key = segmentKey(...edge);
          const oppositeKey = segmentKey(edge[1], edge[0]);
          const opposite = remaining.get(oppositeKey);
          if (opposite?.count > 0) {
            opposite.count -= 1;
            if (opposite.count === 0) remaining.delete(oppositeKey);
          } else {
            const entry = remaining.get(key) ?? {edge, count: 0};
            entry.count += 1;
            remaining.set(key, entry);
          }
        }
      }
    }
  }
  return [...remaining.values()].flatMap(entry => Array.from({length: entry.count}, () => entry.edge));
}

function traceBoundaryCycles(edges) {
  const outgoing = new Map();
  for (const edge of edges) {
    const start = pointKey(edge[0]);
    outgoing.set(start, [...(outgoing.get(start) ?? []), edge]);
  }
  const cycles = [];
  while (outgoing.size > 0) {
    const firstPoint = outgoing.keys().next().value;
    const cycle = [];
    let currentPoint = firstPoint;
    while (outgoing.get(currentPoint)?.length > 0) {
      const fromPoint = outgoing.get(currentPoint);
      const edge = fromPoint.shift();
      if (fromPoint.length === 0) outgoing.delete(currentPoint);
      cycle.push(edge);
      currentPoint = pointKey(edge[1]);
      if (currentPoint === firstPoint) break;
    }
    if (currentPoint !== firstPoint) return null;
    cycles.push(cycle);
  }
  return cycles;
}

// Returns why frame polygons do not tile a gapless surface, or null. Interior gaps keep a clockwise boundary cycle
// after the equal shared edges cancel; a valid tiling leaves only the counterclockwise outside boundary.
export function frameGapProblem(geometries) {
  const cycles = traceBoundaryCycles(cancelSharedEdges(geometries));
  if (cycles === null) return 'frame polygons do not tile without gaps';
  return cycles.some(cycle => signedRingArea(cycle.map(edge => edge[0])) < 0n)
    ? 'frame polygons leave a gap'
    : null;
}

function polygonHasArea(rings) {
  const outsideArea = integerRingArea(rings[0]);
  const holeArea = rings.slice(1).reduce((total, hole) => total + integerRingArea(hole), 0n);
  return outsideArea > holeArea;
}

function greenHoleCoveredByShade(greenPolygons, shadePolygons) {
  return greenPolygons.some(rings => rings.slice(1).some(hole => hole.some(vertex =>
    shadePolygons.some(shade => pointInsideShadePolygon(vertex, shade)))));
}

// True when the first geometry lies wholly in the second, including a shared outline and no hole.
export function geometryInsideGeometry(inner, outer) {
  const {polygons} = scaledGeometries([inner, outer]);
  const [innerPolygons, outerPolygons] = polygons;
  if (greenHoleCoveredByShade(outerPolygons, innerPolygons)) return false;
  const outerRings = outerPolygons.flat();
  return innerPolygons.every(shape =>
    shape.flat().every(point => outerPolygons.some(rings => pointInsideIntegerPolygon(point, rings))) &&
    !polygonEdgesCross(shape, outerRings));
}

// True when a Polygon or MultiPolygon encloses area after its holes are removed.
export function geometryHasArea(geometry) {
  const {polygons} = scaledGeometries([geometry]);
  return polygons.some(polygonHasArea);
}

// True only for the shade geometry the version-5 contract requires.
export function geometryIsMultiPolygon(geometry) {
  return geometry?.type === 'MultiPolygon';
}

// Shared names let the seeder's shade check and the general file check call the same containment rule.
export function geometryIsWithin(inner, outer) {
  return geometryInsideGeometry(inner, outer);
}

// Shared name for the pairwise polygon overlap rule the shade check needs.
export function geometryPartsOverlap(first, second) {
  return geometriesOverlap(first, second);
}

// True when the point lies on any polygon outline, including a hole's outline.
export function pointOnGeometryOutline(point, geometry) {
  const {scale, polygons} = scaledGeometries([geometry], [point]);
  const integer = integerPoint(point, scale);
  return polygons.flat().some(rings => rings.some(ring => pointOnRingEdge(integer, ring)));
}

// True when the point is inside or on the outline of a Polygon or MultiPolygon.
export function pointInGeometry(point, geometry) {
  const {scale, polygons} = scaledGeometries([geometry], [point]);
  const integer = integerPoint(point, scale);
  return polygons.flat().some(rings => pointInsideIntegerPolygon(integer, rings));
}

// True when the point is strictly inside, so an outline or hole boundary is not enough.
export function pointStrictlyInGeometry(point, geometry) {
  const {scale, polygons} = scaledGeometries([geometry], [point]);
  const integer = integerPoint(point, scale);
  return polygons.flat().some(rings => strictlyInsideIntegerPolygon(integer, rings));
}

// True when two polygon geometries share any area. Shared vertices or one shared edge alone are not an overlap.
export function geometriesOverlap(first, second) {
  const {polygons} = scaledGeometries([first, second]);
  const [firstPolygons, secondPolygons] = polygons;
  return firstPolygons.some(firstRings => {
    const firstPoints = firstRings.flat();
    if (firstPoints.length === 0) return false;
    const firstBounds = ringsBounds(firstRings);
    return secondPolygons.some(secondRings => {
      const secondPoints = secondRings.flat();
      if (secondPoints.length === 0) return false;
      const secondBounds = ringsBounds(secondRings);
      if (!boundsOverlap(firstBounds, secondBounds)) return false;
      const firstInsideSecond = firstPoints.every(point =>
        pointInBounds(point, secondBounds) && pointInsideIntegerPolygon(point, secondRings));
      const secondInsideFirst = secondPoints.every(point =>
        pointInBounds(point, firstBounds) && pointInsideIntegerPolygon(point, firstRings));
      return firstInsideSecond && secondInsideFirst ||
        firstPoints.some(point =>
          pointInBounds(point, secondBounds) && strictlyInsideIntegerPolygon(point, secondRings)) ||
        secondPoints.some(point =>
          pointInBounds(point, firstBounds) && strictlyInsideIntegerPolygon(point, firstRings)) ||
        polygonEdgesCross(firstRings, secondRings);
    });
  });
}

function collinearOverlap(firstStart, firstEnd, secondStart, secondEnd) {
  if (orientation(firstStart, firstEnd, secondStart) !== 0n ||
    orientation(firstStart, firstEnd, secondEnd) !== 0n) return null;
  const squared = squaredLength(firstStart, firstEnd);
  if (squared === 0n) return null;
  const projections = [secondStart, secondEnd].map(point =>
    ((point[0] - firstStart[0]) * (firstEnd[0] - firstStart[0]) +
      (point[1] - firstStart[1]) * (firstEnd[1] - firstStart[1])));
  const lower = projections[0] < projections[1] ? projections[0] : projections[1];
  const upper = projections[0] > projections[1] ? projections[0] : projections[1];
  const overlapStart = lower > 0n ? lower : 0n;
  const overlapEnd = upper < squared ? upper : squared;
  return overlapEnd > overlapStart ? {overlapStart, overlapEnd, squared} : null;
}

function sameSegment(first, second) {
  return (pointOnEdge(first[0], second[0], second[1]) && pointOnEdge(first[1], second[0], second[1])) ||
    (pointOnEdge(second[0], first[0], first[1]) && pointOnEdge(second[1], first[0], first[1]));
}

// A shared border is one line stored in two polygons. It is equal only when the same extent is stored on both sides;
// a partial or displaced overlap is a topology problem, not a second border.
export function sharedBorderProblem(first, second) {
  const {polygons} = scaledGeometries([first, second]);
  const firstEdges = polygons[0].flat().flatMap(rings =>
    rings.slice(0, -1).map((start, index) => [start, rings[index + 1]]));
  const secondEdges = polygons[1].flat().flatMap(rings =>
    rings.slice(0, -1).map((start, index) => [start, rings[index + 1]]));
  const mismatch = nearbyEdgePairs(firstEdges, secondEdges, (firstEdge, secondEdge) => {
    const overlap = collinearOverlap(firstEdge[0], firstEdge[1], secondEdge[0], secondEdge[1]);
    if (!overlap) return false;
    return overlap.overlapStart !== 0n || overlap.overlapEnd !== overlap.squared ||
      !sameSegment(firstEdge, secondEdge);
  });
  return mismatch ? 'shared borders are not the same line' : null;
}

// Return the elevation of the highest closed contour that covers a point, or null when none does.
export function enclosingContourElevation(point, contours) {
  const prepared = contours.map(contour => {
    const coordinates = contour.geometry?.coordinates;
    if (contour.geometry?.type !== 'LineString' || !Array.isArray(coordinates) ||
      coordinates.length < 4 || String(coordinates[0]) !== String(coordinates.at(-1))) return null;
    return {elevation: contour.properties.elevation, coordinates};
  }).filter(Boolean);
  const {scale, polygons} = scaledGeometries(prepared.map(contour => ({
    type: 'Polygon',
    coordinates: [contour.coordinates]
  })), [point]);
  const location = integerPoint(point, scale);
  let highest = null;
  for (const [index, contour] of prepared.entries()) {
    if (!pointInsideIntegerPolygon(location, polygons[index])) continue;
    if (highest === null || contour.elevation > highest) highest = contour.elevation;
  }
  return highest;
}

// True when two contour lines cross at a point neither endpoint shares.
export function contoursCross(first, second) {
  const firstPath = first.geometry?.coordinates ?? [];
  const secondPath = second.geometry?.coordinates ?? [];
  const {scale} = scaledGeometries([{type: 'Polygon', coordinates: [firstPath]}, {
    type: 'Polygon',
    coordinates: [secondPath]
  }]);
  for (let firstIndex = 0; firstIndex < firstPath.length - 1; firstIndex += 1) {
    for (let secondIndex = 0; secondIndex < secondPath.length - 1; secondIndex += 1) {
      const firstStart = integerPoint(firstPath[firstIndex], scale);
      const firstEnd = integerPoint(firstPath[firstIndex + 1], scale);
      const secondStart = integerPoint(secondPath[secondIndex], scale);
      const secondEnd = integerPoint(secondPath[secondIndex + 1], scale);
      if (edgesCrossProperly(firstStart, firstEnd, secondStart, secondEnd)) return true;
    }
  }
  return false;
}
