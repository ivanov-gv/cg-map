// Small, local fixtures for selection component tests. They use editable coordinates only: no published data file is
// read, so a data release cannot change what these tests mean.

export function placeFeature(id, coordinates, properties = {}) {
  return {
    type: 'Feature',
    geometry: {type: 'Point', coordinates},
    properties: {
      entityId: id,
      name: `Place ${id}`,
      category: 'food',
      kind: 'cafe',
      ...properties
    }
  };
}

export function canonicalEntity(entityId, kind, facts, links = []) {
  return {
    entityId,
    kind,
    facts,
    links
  };
}

export function canonicalEntityHit(entityId, coordinates = [19.26, 42.44]) {
  return {
    layer: {id: 'canonical-entities'},
    properties: {entityId},
    geometry: {type: 'Point', coordinates}
  };
}

export function placeHit(activeIds) {
  return {
    layer: {id: 'search-place'},
    properties: {activeIds: JSON.stringify(activeIds)}
  };
}


export function routeEndpointHit(name, role = 'from', coordinates = [19.26, 42.44]) {
  return {
    layer: {id: 'route-point-circles'},
    properties: {name, role},
    geometry: {type: 'Point', coordinates}
  };
}

