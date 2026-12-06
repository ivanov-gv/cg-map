import test from 'node:test';
import assert from 'node:assert/strict';
import {readPinnedArtifact} from '../../tests/pinned-data.mjs';
import {isSelectableCanonicalEntity, selectTappedFeature} from './map-selection.js';

const entities = JSON.parse(readPinnedArtifact('map-catalog.json')).entities;
const entityById = new Map(entities.map(entity => [entity.entityId, entity]));

function selectWithEvents(hits, overrides = {}) {
  const selected = {places: [], points: []};
  const map = {
    getLayer: () => true,
    queryRenderedFeatures(_query, {layers}) {
      return hits.filter(hit => layers.includes(hit.layer.id));
    }
  };
  selectTappedFeature(map, {point: {x: 10, y: 10}, lngLat: {toArray: () => [19, 42]}}, {
    isMapReady: true,
    placesByEntityId: new Map(),
    showPlace: entityId => selected.places.push(entityId),
    canonicalPlaces: () => ({
      layerIds: ['canonical-places'],
      resolver: {resolve: entityId => entityById.get(entityId)}
    }),
    showPoint: point => selected.points.push(point),
    onEmptyTap: () => {},
    ...overrides
  });
  return selected;
}

test('canonical hit selection resolves the real entity through map-core listings', () => {
  const selected = selectWithEvents([
    {
      layer: {id: 'canonical-places'},
      properties: {entityId: 'node/12222399801'},
      geometry: {type: 'Point', coordinates: [19.26, 42.44]}
    }
  ]);

  assert.deepEqual(selected.points, [{
    id: 'node/12222399801',
    entityId: 'node/12222399801',
    name: 'Prirodnjački Muzej Crne Gore',
    coordinates: [19.2623706, 42.4340432],
    kind: 'place',
    facts: entityById.get('node/12222399801').facts,
    links: entityById.get('node/12222399801').links,
    relatedStreetName: undefined
  }]);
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

test('selection admits canonical owners but ignores incidental unnamed map context', () => {
  for (const entityId of [
    'way/1148607640',
    'node/12222399801',
    'node/10564088183',
    'node/10134166495',
    'way/28130532',
    'way/777242277',
    'relation/11525414',
    'local:3adfad6f-3128-57a9-9abc-621a5f7ac448',
    'relation/10147977'
  ]) {
    assert.equal(isSelectableCanonicalEntity(entityById.get(entityId)), true, entityId);
  }
  for (const entityId of [
    'node/10006242074',
    'way/1043686430',
    'way/1127731577',
    'way/1004606155',
    'node/10287682035',
    'node/10157763094'
  ]) {
    assert.equal(isSelectableCanonicalEntity(entityById.get(entityId)), false, entityId);
  }
});

test('a shared search marker opens its first known identity and skips malformed or unknown ids', () => {
  const placesByEntityId = new Map([
    ['node/2', {properties: {entityId: 'node/2'}}],
    ['node/3', {properties: {entityId: 'node/3'}}]
  ]);
  const hit = activeIds => ({
    layer: {id: 'search-place'},
    properties: {activeIds}
  });
  const selected = selectWithEvents(
    [
      hit('{bad json'),
      hit(JSON.stringify(['node/missing', 'node/2', 'node/3']))
    ],
    {placesByEntityId}
  );
  assert.deepEqual(selected.places, ['node/2']);
  assert.deepEqual(selected.points, []);
  assert.deepEqual(selectWithEvents([hit(JSON.stringify(['node/missing']))]).places, []);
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
  assert.deepEqual(stopSelected.points[0], {
    id: 'epodgorica:1',
    name: 'Haltepunkt',
    kind: 'Bus stop',
    coordinates: [19, 42],
    entityId: 'epodgorica:1',
    facts: {entityId: 'epodgorica:1', name: 'Haltepunkt'},
    source: 'ePodgorica'
  });

  const address = feature('canonical-places', {entityId: 'node/10564088183'});
  const addressSelected = selectWithEvents([listing, address], {placesByEntityId});
  assert.deepEqual(addressSelected.places, []);
  assert.equal(addressSelected.points[0].entityId, 'node/10564088183');
  assert.equal(addressSelected.points[0].name, 'Ulica 6 17');
});
