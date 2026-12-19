import test from 'node:test';
import assert from 'node:assert/strict';
import {readPinnedArtifact} from '../../tests/pinned-data.mjs';
import {
  createBridgeTitlesByEntityId,
  isSelectableCanonicalEntity,
  selectTappedFeature
} from './map-selection.js';

const entities = JSON.parse(readPinnedArtifact('map-catalog.json')).entities;
const entityById = new Map(entities.map(entity => [entity.entityId, entity]));
const bridgeTitlesByEntityId = createBridgeTitlesByEntityId(entities);

function selectWithEvents(hits, overrides = {}) {
  const {renderedFeaturesForQuery, ...contextOverrides} = overrides;
  const selected = {places: [], points: [], vehicles: [], stops: []};
  const queries = [];
  const map = {
    getLayer: () => true,
    project: coordinates => ({x: coordinates[0], y: coordinates[1]}),
    queryRenderedFeatures(query, {layers}) {
      queries.push({query, layers});
      if (renderedFeaturesForQuery) return renderedFeaturesForQuery(query, layers);
      return hits.filter(hit => layers.includes(hit.layer.id));
    }
  };
  selectTappedFeature(map, {point: {x: 10, y: 10}, lngLat: {toArray: () => [19, 42]}}, {
    isMapReady: true,
    placesByEntityId: new Map(),
    bridgeTitlesByEntityId,
    showPlace: entityId => selected.places.push(entityId),
    canonicalPlaces: () => ({
      layerIds: ['canonical-places'],
      resolver: {resolve: entityId => entityById.get(entityId)}
    }),
    showPoint: point => selected.points.push(point),
    showVehicle: feature => selected.vehicles.push(feature),
    showStop: feature => selected.stops.push(feature),
    onEmptyTap: () => {},
    ...contextOverrides
  });
  return {...selected, queries};
}

function isTapBoxQuery(query) {
  return Array.isArray(query[0]);
}

test('canonical place hits use the listing card path', () => {
  const selected = selectWithEvents([
    {
      layer: {id: 'canonical-places'},
      properties: {entityId: 'node/12222399801'},
      geometry: {type: 'Point', coordinates: [19.26, 42.44]}
    }
  ]);

  assert.deepEqual(selected.places, ['node/12222399801']);
  assert.deepEqual(selected.points, []);
});

test('a bus stop tap opens the stop-specific transport card path', () => {
  const stop = {
    layer: {id: 'transport-stops'},
    properties: {entityId: 'epodgorica:500', name: 'Central stop'},
    geometry: {type: 'Point', coordinates: [19.26, 42.44]}
  };
  const selected = selectWithEvents([stop]);

  assert.deepEqual(selected.stops, [stop]);
  assert.deepEqual(selected.points, []);
});

test('a road hit selects its linked canonical street owner', () => {
  const selected = selectWithEvents([
    {
      layer: {id: 'canonical-places'},
      properties: {
        entityId: 'way/1040557020',
        streetEntityId: 'local:b0c1248d-9321-5486-880c-27621af418d3'
      },
      geometry: {type: 'LineString', coordinates: [[19.25, 42.42], [19.251, 42.421]]}
    }
  ]);

  assert.equal(selected.points[0].entityId, 'local:b0c1248d-9321-5486-880c-27621af418d3');
  assert.equal(selected.points[0].name, 'Jerevanska');
});

test('pinned bridge-deck hits select their owner and use linked street names as card titles', () => {
  const bridgeCases = [
    ['way/1132053052', 'Union Bridge'],
    ['way/777242277', 'Moskovski most']
  ];

  for (const [bridgeEntityId, expectedTitle] of bridgeCases) {
    const bridgeEntity = entityById.get(bridgeEntityId);
    const deckRoad = entities.find(entity =>
      entity.links?.bridgeEntityId === bridgeEntityId && entity.links.streetEntityId
    );
    assert.ok(bridgeEntity, `pinned catalog must include ${bridgeEntityId}`);
    assert.ok(deckRoad, `pinned catalog must include a named deck road for ${bridgeEntityId}`);

    const selected = selectWithEvents([{
      layer: {id: 'canonical-places'},
      properties: {
        entityId: deckRoad.entityId,
        streetEntityId: deckRoad.links.streetEntityId,
        bridgeEntityId
      },
      geometry: {type: 'LineString', coordinates: [[19.258687, 42.443891], [19.259, 42.444]]}
    }]);

    assert.equal(selected.points[0].entityId, bridgeEntityId);
    assert.equal(selected.points[0].name, expectedTitle);
    assert.deepEqual(selected.points[0].facts, bridgeEntity.facts);
  }
});

test('bridge title index joins distinct street names and skips missing links', () => {
  const titlesByBridgeId = createBridgeTitlesByEntityId([
    {entityId: 'local:street-one', facts: {name: 'First Road'}},
    {entityId: 'local:street-two', facts: {name: 'Second Road'}},
    {entityId: 'way:road-one', links: {bridgeEntityId: 'way:bridge-one', streetEntityId: 'local:street-one'}},
    {entityId: 'way:road-two', links: {bridgeEntityId: 'way:bridge-one', streetEntityId: 'local:street-two'}},
    {entityId: 'way:road-three', links: {bridgeEntityId: 'way:bridge-one', streetEntityId: 'local:street-one'}},
    {entityId: 'way:road-four', links: {bridgeEntityId: 'way:bridge-two', streetEntityId: 'local:missing'}}
  ]);

  assert.equal(titlesByBridgeId.get('way:bridge-one'), 'First Road / Second Road');
  assert.equal(titlesByBridgeId.has('way:bridge-two'), false);
});

test('a bridge without a linked street name uses Bridge instead of its entity ID', () => {
  const bridgeEntityId = 'way/777242277';
  const deckRoad = entities.find(entity => entity.links?.bridgeEntityId === bridgeEntityId);
  const selected = selectWithEvents([{
    layer: {id: 'canonical-places'},
    properties: {
      entityId: deckRoad.entityId,
      streetEntityId: deckRoad.links.streetEntityId,
      bridgeEntityId
    },
    geometry: {type: 'LineString', coordinates: [[19.258687, 42.443891], [19.259, 42.444]]}
  }], {bridgeTitlesByEntityId: new Map()});

  assert.equal(selected.points[0].name, 'Bridge');
  assert.equal(selected.points[0].entityId, bridgeEntityId);
});

test('selection admits useful canonical owners and rejects incidental map context', () => {
  const selectableEntities = [
    ['building', 'way/1148607640'],
    ['place', 'node/12222399801'],
    ['address point', 'node/10564088183'],
    ['addressed entrance', 'node/10134166495'],
    ['named green area', 'way/28130532'],
    ['bridge', 'way/777242277'],
    ['named water area', 'relation/11525414'],
    ['named street', 'local:3adfad6f-3128-57a9-9abc-621a5f7ac448'],
    ['protected area', 'relation/10147977'],
    ['named lake', 'relation/12851982']
  ];
  const unselectableEntities = [
    ['unaddressed entrance', 'node/10006242074'],
    ['link ramp', 'way/1043686430'],
    ['unnamed green area', 'way/1127731577'],
    ['unnamed footway', 'way/1004606155'],
    ['summit', 'node/10287682035'],
    // The pinned catalog has no unnamed settlement; all settlement kinds remain unselectable.
    ['settlement', 'node/10157763094'],
    ['unnamed service road', 'way/1011079095'],
    ['unnamed lake', 'relation/11934309'],
    ['junction', 'node/10005161777']
  ];

  for (const [entityClass, entityId] of selectableEntities) {
    const entity = entityById.get(entityId);
    assert.ok(entity, `pinned catalog must include ${entityId}`);
    assert.equal(isSelectableCanonicalEntity(entity), true, `${entityClass}: ${entityId}`);
  }
  for (const [entityClass, entityId] of unselectableEntities) {
    const entity = entityById.get(entityId);
    assert.ok(entity, `pinned catalog must include ${entityId}`);
    assert.equal(isSelectableCanonicalEntity(entity), false, `${entityClass}: ${entityId}`);
  }
});

test('a shared search marker opens its first known identity and skips malformed or unknown ids', () => {
  const firstPlace = entityById.get('node/10029273791');
  const secondPlace = entityById.get('node/10007380492');
  assert.ok(firstPlace, 'pinned catalog must include the first place');
  assert.ok(secondPlace, 'pinned catalog must include the second place');
  const placesByEntityId = new Map([firstPlace, secondPlace].map(entity => [
    entity.entityId,
    {properties: {entityId: entity.entityId}}
  ]));
  const hit = activeIds => ({
    layer: {id: 'search-place'},
    properties: {activeIds}
  });
  const selected = selectWithEvents(
    [
      hit('{bad json'),
      hit(JSON.stringify(['node/missing', firstPlace.entityId, secondPlace.entityId]))
    ],
    {placesByEntityId}
  );
  assert.deepEqual(selected.places, [firstPlace.entityId]);
  assert.deepEqual(selected.points, []);
  assert.deepEqual(
    selectWithEvents([hit(JSON.stringify([secondPlace.entityId]))], {placesByEntityId}).places,
    [secondPlace.entityId]
  );
  assert.deepEqual(selectWithEvents([hit(JSON.stringify(['node/missing']))]).places, []);
  assert.deepEqual(selectWithEvents([hit(JSON.stringify([firstPlace.entityId]))]).places, []);
});

test('a missing canonical tile id does not prevent resolving the next hit identity', () => {
  const entityId = 'node/10564088183';
  const selected = selectWithEvents(
    [{
      layer: {id: 'canonical-places'},
      properties: {activeIds: ['way/not-in-catalog', entityId]},
      geometry: {type: 'Point', coordinates: [19.26, 42.44]}
    }],
    {
      canonicalPlaces: () => ({
        layerIds: ['canonical-places'],
        resolver: {
          resolve(id) {
            const entity = entityById.get(id);
            if (!entity) throw new Error(`Missing canonical entity ${id}`);
            return entity;
          }
        }
      })
    }
  );

  assert.equal(selected.points[0].entityId, entityId);
  assert.equal(selected.points[0].name, 'Ulica 6 17');
});

test('a car-park badge hit wins over the expanded target of a nearby stop', () => {
  // Browser trace: this badge point misses the stop, but the 40 px query returns epodgorica:51.
  const carParkEntityId = 'way/parking-5';
  const carParkBadge = {
    layer: {id: 'transport-car-parks'},
    properties: {entityId: carParkEntityId, label: '22', isFull: false},
    geometry: {type: 'Point', coordinates: [19.24733340740204, 42.4448640515437]}
  };
  const nearbyStop = {
    layer: {id: 'transport-stops'},
    properties: {entityId: 'epodgorica:51', name: 'Blok 5 I (A)'},
    geometry: {type: 'Point', coordinates: [19.246233701705933, 42.44578638679661]}
  };
  const placesByEntityId = new Map([[carParkEntityId, {properties: {entityId: carParkEntityId}}]]);
  const renderedFeaturesForQuery = (query, layers) => {
    const layerId = layers[0];
    if (layerId === 'transport-stops') return isTapBoxQuery(query) ? [nearbyStop] : [];
    if (layerId === 'transport-car-parks') return isTapBoxQuery(query) ? [] : [carParkBadge];
    return [];
  };
  const selected = selectWithEvents([carParkBadge, nearbyStop], {placesByEntityId, renderedFeaturesForQuery});

  assert.deepEqual(selected.places, [carParkEntityId]);
  assert.deepEqual(selected.stops, []);
  assert.deepEqual(selected.points, []);
});

test('a car-park badge without a known place falls through to a nearby stop', () => {
  const carParkBadge = {
    layer: {id: 'transport-car-parks'},
    properties: {entityId: 'way/missing-parking', label: '22', isFull: false},
    geometry: {type: 'Point', coordinates: [19.24733340740204, 42.4448640515437]}
  };
  const nearbyStop = {
    layer: {id: 'transport-stops'},
    properties: {entityId: 'epodgorica:51', name: 'Blok 5 I (A)'},
    geometry: {type: 'Point', coordinates: [19.246233701705933, 42.44578638679661]}
  };
  const selected = selectWithEvents([carParkBadge, nearbyStop], {
    renderedFeaturesForQuery: (query, layers) => {
      if (layers[0] === 'transport-stops') return isTapBoxQuery(query) ? [nearbyStop] : [];
      if (layers[0] === 'transport-car-parks') return isTapBoxQuery(query) ? [] : [carParkBadge];
      return [];
    }
  });

  assert.deepEqual(selected.places, []);
  assert.deepEqual(selected.stops, [nearbyStop]);
});

test('a direct stop hit keeps priority over a car-park badge', () => {
  const carParkBadge = {
    layer: {id: 'transport-car-parks'},
    properties: {entityId: 'way/parking-5', label: '22', isFull: false},
    geometry: {type: 'Point', coordinates: [19.24733340740204, 42.4448640515437]}
  };
  const stop = {
    layer: {id: 'transport-stops'},
    properties: {entityId: 'epodgorica:51', name: 'Blok 5 I (A)'},
    geometry: {type: 'Point', coordinates: [19.246233701705933, 42.44578638679661]}
  };
  const selected = selectWithEvents([carParkBadge, stop], {
    renderedFeaturesForQuery: (query, layers) => {
      if (layers[0] === 'transport-stops' && !isTapBoxQuery(query)) return [stop];
      if (layers[0] === 'transport-car-parks' && !isTapBoxQuery(query)) return [carParkBadge];
      return [];
    }
  });

  assert.deepEqual(selected.places, []);
  assert.deepEqual(selected.stops, [stop]);
});

test('route endpoints and transport stops win over listing hits in map-tap order', () => {
  const feature = (layer, properties = {}) => ({
    layer: {id: layer},
    properties,
    geometry: {coordinates: [19, 42]}
  });
  const listing = {
    layer: {id: 'search-place'},
    properties: {activeIds: '["node/1"]'}
  };
  const placesByEntityId = new Map([['node/1', {properties: {entityId: 'node/1'}}]]);
  const endpoint = feature('route-point-circles', {name: 'Chosen point', role: 'to'});
  endpoint.geometry = {type: 'Point', coordinates: [19.01, 42.01]};
  const routeSelected = selectWithEvents([listing, endpoint], {placesByEntityId});
  assert.deepEqual(routeSelected.places, []);
  assert.equal(routeSelected.points[0].name, 'Chosen point');
  assert.equal(routeSelected.points[0].kind, 'To point');
  assert.deepEqual(routeSelected.points[0].coordinates, [19.01, 42.01]);

  const stop = feature('transport-stops', {entityId: 'epodgorica:1', name: 'Haltepunkt'});
  const stopSelected = selectWithEvents([listing, stop], {placesByEntityId});
  assert.deepEqual(stopSelected.places, []);
  assert.deepEqual(stopSelected.stops, [stop]);
  assert.deepEqual(stopSelected.points, []);

  const address = feature('canonical-places', {entityId: 'node/10564088183'});
  const addressSelected = selectWithEvents([listing, address], {placesByEntityId});
  assert.deepEqual(addressSelected.places, []);
  assert.equal(addressSelected.points[0].entityId, 'node/10564088183');
  assert.equal(addressSelected.points[0].name, 'Ulica 6 17');
});

test('buses win and stops retain a 40 pixel fallback target', () => {
  const feature = (layer, properties = {}) => ({
    layer: {id: layer},
    properties,
    geometry: {type: 'Point', coordinates: [19, 42]}
  });
  const bus = feature('transport-buses', {id: 'vehicle-1', line: '19'});
  const stop = feature('transport-stops', {entityId: 'stop/1', name: 'Central'});
  const tapBox = [[-10, -10], [30, 30]];
  const busSelection = selectWithEvents([bus, stop]);

  assert.deepEqual(busSelection.vehicles, [bus]);
  assert.equal(busSelection.queries.length, 2);
  assert.deepEqual(busSelection.queries[1], {query: tapBox, layers: ['transport-buses']});

  const stopSelection = selectWithEvents([stop], {
    renderedFeaturesForQuery: (query, layers) =>
      layers[0] === 'transport-stops' && isTapBoxQuery(query) ? [stop] : []
  });
  assert.deepEqual(stopSelection.stops, [stop]);
  assert.deepEqual(stopSelection.queries[2], {query: [10, 10], layers: ['transport-stops']});
  assert.deepEqual(stopSelection.queries[3], {query: [10, 10], layers: ['transport-car-parks']});
  assert.deepEqual(stopSelection.queries[4], {query: tapBox, layers: ['transport-stops']});
});

test('the nearest bus or stop wins regardless of feature order', () => {
  const feature = (layer, id, coordinates) => ({
    layer: {id: layer},
    properties: layer === 'transport-buses' ? {id} : {entityId: id, name: id},
    geometry: {type: 'Point', coordinates}
  });

  for (const layer of ['transport-buses', 'transport-stops']) {
    const nearFeature = feature(layer, 'near', [11, 10]);
    const farFeature = feature(layer, 'far', [20, 10]);
    for (const hits of [[farFeature, nearFeature], [nearFeature, farFeature]]) {
      const selected = selectWithEvents(hits);
      const selectedFeature = layer === 'transport-buses'
        ? selected.vehicles[0]
        : selected.stops[0];
      const selectedId = layer === 'transport-buses'
        ? selectedFeature?.properties.id
        : selectedFeature?.properties.entityId;

      assert.equal(selectedId, 'near', `nearest ${layer} should win for ${hits[0].properties.id} first`);
    }
  }
});
