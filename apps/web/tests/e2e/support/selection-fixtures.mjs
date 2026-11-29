// Small, local fixtures for selection component tests. They use editable coordinates only: no published data file is
// read, so a data release cannot change what these tests mean.

export function placeFeature(id, coordinates, properties = {}) {
  return {
    type: 'Feature',
    geometry: {type: 'Point', coordinates},
    properties: {
      id,
      name: `Place ${id}`,
      category: 'food',
      kind: 'cafe',
      ...properties
    }
  };
}

export function featureCollectionOf(features) {
  return {type: 'FeatureCollection', features};
}

export function buildingGeometry(centre = [19.26, 42.44], radiusDegrees = 0.0002) {
  const [longitude, latitude] = centre;
  return {
    type: 'Polygon',
    coordinates: [[
      [longitude - radiusDegrees, latitude - radiusDegrees],
      [longitude + radiusDegrees, latitude - radiusDegrees],
      [longitude + radiusDegrees, latitude + radiusDegrees],
      [longitude - radiusDegrees, latitude + radiusDegrees],
      [longitude - radiusDegrees, latitude - radiusDegrees]
    ]]
  };
}

export function labelFeature(footprintIndex, properties = {}) {
  return {
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.26, 42.44]},
    properties: {
      footprintIndex,
      'addr:street': 'Ulica Slobode',
      ...properties
    }
  };
}

export function buildingHit(footprintIndex, geometry = buildingGeometry()) {
  return {
    id: footprintIndex,
    sourceLayer: 'buildings',
    layer: {id: 'buildings'},
    properties: {kind: 'building'},
    geometry
  };
}

export function placeHit(activeIds) {
  return {
    layer: {id: 'search-place'},
    properties: {activeIds: JSON.stringify(activeIds)}
  };
}

export function buildingNumberHit(properties, coordinates = [19.26, 42.44]) {
  return {
    layer: {id: 'building-numbers'},
    properties: {kind: 'building', ...properties},
    geometry: {type: 'Point', coordinates}
  };
}

export function entranceHit(properties, coordinates = [19.26, 42.44]) {
  return {
    layer: {id: 'entrance-points'},
    properties: {footprintIndex: 0, coordinates, ...properties},
    geometry: {type: 'Point', coordinates}
  };
}

export function routeEndpointHit(name, role = 'from', coordinates = [19.26, 42.44]) {
  return {
    layer: {id: 'route-point-circles'},
    properties: {name, role},
    geometry: {type: 'Point', coordinates}
  };
}

export function streetHit(name) {
  return {
    layer: {id: 'minor-roads'},
    properties: {name, kind: 'road'},
    geometry: {type: 'LineString', coordinates: [[19.26, 42.44], [19.2601, 42.4401]]}
  };
}

export function entrance(number, coordinates, extra = {}) {
  return {id: `node/${number}`, number: String(number), coordinates, bearing: 0, ...extra};
}
