const waterKinds = new Set(['basin', 'canal', 'ditch', 'lake', 'pond', 'reservoir', 'river', 'sea', 'stream', 'water']);
export const locateSourceFilenames = [
  'administrative.geojson',
  'buildings.geojson',
  'green-areas.geojson',
  'places.geojson',
  'roads.geojson',
  'settlements.geojson',
  'surface.geojson'
];

function isPosition(value) {
  return Array.isArray(value) && value.length >= 2 && Number.isFinite(value[0]) && Number.isFinite(value[1]);
}

function pointOf(value) {
  return isPosition(value) ? [value[0], value[1]] : null;
}

function positionsOf(value) {
  if (!Array.isArray(value)) return [];
  if (isPosition(value)) return [pointOf(value)];
  return value.flatMap(positionsOf);
}

function boundsOf(features) {
  const positions = features.flatMap(feature => positionsOf(feature.geometry?.coordinates));
  if (!positions.length) return null;
  return positions.reduce(
    (bounds, [longitude, latitude]) => [
      [Math.min(bounds[0][0], longitude), Math.min(bounds[0][1], latitude)],
      [Math.max(bounds[1][0], longitude), Math.max(bounds[1][1], latitude)]
    ],
    [[Infinity, Infinity], [-Infinity, -Infinity]]
  );
}

function linesOf(geometry) {
  if (geometry?.type === 'LineString') return [geometry.coordinates];
  if (geometry?.type === 'MultiLineString') return geometry.coordinates;
  return [];
}

function lineLength(line) {
  let length = 0;
  for (let index = 1; index < line.length; index += 1) {
    length += Math.hypot(line[index][0] - line[index - 1][0], line[index][1] - line[index - 1][1]);
  }
  return length;
}

function midpointOfLine(line, totalLength) {
  if (!totalLength) return pointOf(line[0]);
  let travelled = 0;
  for (let index = 1; index < line.length; index += 1) {
    const first = line[index - 1];
    const second = line[index];
    const segmentLength = Math.hypot(second[0] - first[0], second[1] - first[1]);
    if (!segmentLength) continue;
    if (travelled + segmentLength >= totalLength / 2) {
      const progress = (totalLength / 2 - travelled) / segmentLength;
      return [first[0] + (second[0] - first[0]) * progress, first[1] + (second[1] - first[1]) * progress];
    }
    travelled += segmentLength;
  }
  return pointOf(line.at(-1));
}

function midpointOfLongestLine(features) {
  const lines = features.flatMap(feature => linesOf(feature.geometry));
  let longest = null;
  let longestLength = 0;
  for (const line of lines) {
    const length = lineLength(line);
    if (length > longestLength) {
      longest = line;
      longestLength = length;
    }
  }
  return longest ? midpointOfLine(longest, longestLength) : null;
}

function isInsideRing([longitude, latitude], ring) {
  let isInside = false;
  for (let index = 0, previousIndex = ring.length - 1; index < ring.length; previousIndex = index, index += 1) {
    const [currentLongitude, currentLatitude] = ring[index];
    const [previousLongitude, previousLatitude] = ring[previousIndex];
    const crossesLatitude = (currentLatitude > latitude) !== (previousLatitude > latitude);
    if (!crossesLatitude) continue;
    const crossingLongitude =
      ((previousLongitude - currentLongitude) * (latitude - currentLatitude)) /
        (previousLatitude - currentLatitude) +
      currentLongitude;
    if (longitude < crossingLongitude) isInside = !isInside;
  }
  return isInside;
}

function isInsidePolygon(point, rings) {
  return isInsideRing(point, rings[0]) && !rings.slice(1).some(ring => isInsideRing(point, ring));
}

function interiorPointOfPolygon(rings) {
  const exteriorRing = rings[0];
  const latitudes = [...new Set(rings.flatMap(ring => ring.map(position => position[1])))].sort(
    (first, second) => first - second
  );
  for (let index = 1; index < latitudes.length; index += 1) {
    const latitude = (latitudes[index - 1] + latitudes[index]) / 2;
    const crossingLongitudes = [];
    for (let edgeIndex = 0, previousIndex = exteriorRing.length - 1; edgeIndex < exteriorRing.length;
      previousIndex = edgeIndex, edgeIndex += 1) {
      const [currentLongitude, currentLatitude] = exteriorRing[edgeIndex];
      const [previousLongitude, previousLatitude] = exteriorRing[previousIndex];
      const crossesLatitude = (currentLatitude > latitude) !== (previousLatitude > latitude);
      if (!crossesLatitude) continue;
      crossingLongitudes.push(
        ((previousLongitude - currentLongitude) * (latitude - currentLatitude)) /
          (previousLatitude - currentLatitude) +
          currentLongitude
      );
    }
    crossingLongitudes.sort((first, second) => first - second);
    for (let crossingIndex = 1; crossingIndex < crossingLongitudes.length; crossingIndex += 2) {
      const point = [(crossingLongitudes[crossingIndex - 1] + crossingLongitudes[crossingIndex]) / 2, latitude];
      if (isInsidePolygon(point, rings)) return point;
    }
  }
  return null;
}

function interiorPointOfGeometry(geometry) {
  if (geometry?.type === 'Point') return pointOf(geometry.coordinates);
  const polygons = geometry?.type === 'Polygon' ? [geometry.coordinates] : geometry?.type === 'MultiPolygon'
    ? geometry.coordinates
    : [];
  for (const rings of polygons) {
    const point = interiorPointOfPolygon(rings);
    if (point) return point;
  }
  return ['LineString', 'MultiLineString'].includes(geometry?.type) ? midpointOfLongestLine([{geometry}]) : null;
}

function addLocation(locations, entityId, point, bounds = null) {
  if (!entityId || !point) return;
  const location = {point};
  if (bounds) location.bounds = bounds;
  locations.set(entityId, location);
}

function addPlaces(locations, features, catalogEntities) {
  const iconPointsByEntityId = new Map(
    catalogEntities
      .filter(entity => entity.kind === 'place' && entity.iconPoint)
      .map(entity => [entity.entityId, pointOf(entity.iconPoint)])
  );
  for (const feature of features) {
    const entityId = feature.properties.entityId;
    const point = iconPointsByEntityId.get(entityId) ??
      pointOf(feature.properties.iconPoint) ??
      interiorPointOfGeometry(feature.geometry);
    addLocation(locations, entityId, point);
  }
}

function addAddressedBuildings(locations, features) {
  const addressedBuildingIds = new Set(
    features
      .filter(feature =>
        feature.properties.kind === 'building' &&
        typeof feature.properties['addr:housenumber'] === 'string' &&
        feature.properties['addr:housenumber'].trim()
      )
      .map(feature => feature.properties.entityId)
  );
  const buildingsById = new Map();
  for (const feature of features) {
    const entityId = feature.properties.entityId;
    if (feature.properties.kind !== 'building' || !addressedBuildingIds.has(entityId)) continue;
    if (!buildingsById.has(entityId)) buildingsById.set(entityId, []);
    buildingsById.get(entityId).push(feature);
  }
  for (const [entityId, buildingParts] of buildingsById) {
    const point = buildingParts.map(feature => pointOf(feature.properties.labelPoint)).find(Boolean);
    addLocation(locations, entityId, point);
  }
}

function addAddressPoints(locations, features) {
  for (const feature of features) {
    if (feature.properties.kind !== 'address' || feature.geometry?.type !== 'Point') continue;
    addLocation(locations, feature.properties.entityId, pointOf(feature.geometry.coordinates));
  }
}

function addStreets(locations, features) {
  const namedStreetIds = new Set(
    features
      .filter(feature => feature.properties.kind === 'street' && feature.properties.name)
      .map(feature => feature.properties.entityId)
  );
  const roadPartsByStreetId = new Map();
  for (const feature of features) {
    const streetEntityId = feature.properties.streetEntityId;
    if (!namedStreetIds.has(streetEntityId) || !linesOf(feature.geometry).length) continue;
    if (!roadPartsByStreetId.has(streetEntityId)) roadPartsByStreetId.set(streetEntityId, []);
    roadPartsByStreetId.get(streetEntityId).push(feature);
  }
  for (const [streetEntityId, roadParts] of roadPartsByStreetId) {
    addLocation(locations, streetEntityId, midpointOfLongestLine(roadParts), boundsOf(roadParts));
  }
}

function addNamedOwners(locations, features, isSearchable) {
  const searchableOwnerIds = new Set(
    features
      .filter(feature => feature.properties.name && isSearchable(feature))
      .map(feature => feature.properties.entityId)
  );
  const featuresByOwnerId = new Map();
  for (const feature of features) {
    const {entityId, labelPoint} = feature.properties;
    if (!searchableOwnerIds.has(entityId) || !isSearchable(feature)) continue;
    if (!featuresByOwnerId.has(entityId)) featuresByOwnerId.set(entityId, []);
    featuresByOwnerId.get(entityId).push({...feature, storedPoint: pointOf(labelPoint)});
  }
  for (const [entityId, ownerParts] of featuresByOwnerId) {
    const bounds = boundsOf(ownerParts);
    const point = ownerParts.map(feature => feature.storedPoint).find(Boolean) ??
      ownerParts.map(feature => interiorPointOfGeometry(feature.geometry)).find(Boolean);
    addLocation(locations, entityId, point, bounds);
  }
}

// Builds one position per searchable owner from the pinned canonical documents.
export function buildLocateView(documents) {
  const locations = new Map();
  addPlaces(
    locations,
    documents.get('places.geojson').features,
    documents.get('map-catalog.json').entities
  );
  addAddressedBuildings(locations, documents.get('buildings.geojson').features);
  addAddressPoints(locations, documents.get('buildings.geojson').features);
  addStreets(locations, documents.get('roads.geojson').features);
  addNamedOwners(locations, documents.get('green-areas.geojson').features, () => true);
  addNamedOwners(locations, documents.get('surface.geojson').features, feature => waterKinds.has(feature.properties.kind));
  addNamedOwners(locations, documents.get('settlements.geojson').features, () => true);
  addNamedOwners(locations, documents.get('administrative.geojson').features, () => true);
  const entities = Object.fromEntries([...locations].sort(([firstId], [secondId]) => firstId.localeCompare(secondId)));
  return {version: 1, entities};
}