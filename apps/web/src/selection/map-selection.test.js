import test from 'node:test';
import assert from 'node:assert/strict';
import {roadLayerIds} from '../../tests/pinned-core.mjs';
import {selectTappedFeature} from './map-selection.js';

const roadLayers = roadLayerIds([
  'steps',
  'cycleways',
  'paths',
  'footways',
  'park-routes',
  'pedestrian-streets',
  'minor-roads',
  'major-roads'
]);
const GREEN_LAND_KINDS = [
  'park', 'garden', 'woods', 'meadow', 'grass',
  'scrub', 'sports', 'cemetery', 'playground'
];

test('every extracted green land kind is selectable on the basemap', () => {
  for (const kind of GREEN_LAND_KINDS) {
    const hit = {
      layer: {id: 'land'},
      properties: {kind, name: `Named ${kind}`},
      geometry: {coordinates: [19, 42]}
    };
    const map = {
      getLayer: () => ({}),
      queryRenderedFeatures(_point, {layers}) {
        return layers.includes('land') ? [hit] : [];
      }
    };
    const selected = [];
    selectTappedFeature(map, {point: {}, lngLat: {toArray: () => [19, 42]}}, {
      isMapReady: true,
      buildingAddresses: new Map(),
      placeHitLayers: [],
      placesById: new Map(),
      roadLayers,
      showPlace: () => {},
      showPoint: point => selected.push(point)
    });
    assert.equal(selected.length, 1, kind);
    assert.equal(selected[0].name, `Named ${kind}`, kind);
  }
});

function selectFrom(hits, existingLayers) {
  const map = {
    getLayer: id => existingLayers.includes(id),
    queryRenderedFeatures(_point, {layers}) {
      return hits.filter(hit => layers.includes(hit.layer.id));
    }
  };
  const selected = [];
  selectTappedFeature(map, {point: {}, lngLat: {toArray: () => [19, 42]}}, {
    isMapReady: true,
    buildingAddresses: new Map(),
    placeHitLayers: [],
    placesById: new Map(),
    roadLayers,
    showPlace: () => {},
    showPoint: point => selected.push(point)
  });
  return selected[0];
}

// Park šuma Gorica is named only on its protected area: a tap on its unnamed woods or stream picks the area, while a
// named park or lake inside a protected area stays the place.
test('a protected area wins over unnamed woods and water, never over a named park or lake', () => {
  const hit = (layer, properties) => ({layer: {id: layer}, properties, geometry: {coordinates: [19, 42]}});
  const gorica = hit('protected-areas', {kind: 'protected-area', name: 'Park šuma Gorica'});
  const layers = ['land', 'protected-areas', 'water'];
  const woods = hit('land', {kind: 'woods'});
  const stream = hit('water', {kind: 'river'});
  const park = hit('land', {kind: 'park', name: 'Park šuma Ljubović'});
  const lake = hit('water', {kind: 'lake', name: 'Skadarsko jezero'});
  const goricaCard = selectFrom([woods, gorica], layers);
  assert.equal(goricaCard.name, 'Park šuma Gorica');
  assert.equal(goricaCard.kind, 'Protected area');
  assert.equal(selectFrom([stream, gorica], layers).name, 'Park šuma Gorica');
  assert.equal(selectFrom([park, gorica], layers).name, 'Park šuma Ljubović');
  assert.equal(selectFrom([lake, gorica], layers).name, 'Skadarsko jezero');
  // An older map-core has no protected-area layer; the tap still selects the woods instead of failing.
  assert.equal(selectFrom([woods], ['land', 'water']).kind, 'Land');
});

test('road selection queries exactly the road layer ids returned by map-core', () => {
  const publishedRoadLayers = roadLayerIds(['steps', 'major-roads']);
  let geographyQueryLayers = [];
  const map = {
    getLayer: () => true,
    queryRenderedFeatures(_point, {layers}) {
      if (layers.includes('land')) geographyQueryLayers = layers;
      return [];
    }
  };
  selectTappedFeature(map, {point: {}, lngLat: {toArray: () => [19, 42]}}, {
    isMapReady: true,
    buildingAddresses: new Map(),
    placeHitLayers: [],
    placesById: new Map(),
    roadLayers: publishedRoadLayers,
    showPlace: () => {},
    showPoint: () => {}
  });
  assert.deepEqual(geographyQueryLayers, [
    'building-numbers',
    'buildings',
    'road-labels',
    ...publishedRoadLayers,
    'land',
    'protected-areas',
    'water',
    'rivers'
  ]);
});

function selectWithEvents(hits, overrides = {}) {
  const selected = {places: [], points: []};
  const map = {
    getLayer: () => true,
    queryRenderedFeatures(_point, {layers}) {
      return hits.filter(hit => layers.includes(hit.layer.id));
    }
  };
  selectTappedFeature(map, {point: {}, lngLat: {toArray: () => [19, 42]}}, {
    isMapReady: true,
    buildingAddresses: new Map(),
    placeHitLayers: ['search-place', 'search-result-places'],
    placesById: new Map(),
    roadLayers,
    showPlace: id => selected.places.push(id),
    showPoint: point => selected.points.push(point),
    ...overrides
  });
  return selected;
}

test('a shared marker opens its first known identity and skips malformed or unknown ids', () => {
  const place = (id, name) => ({properties: {id, name}});
  const placesById = new Map([
    ['node/2', place('node/2', 'Second')],
    ['node/3', place('node/3', 'Third')]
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
    {placesById}
  );
  assert.deepEqual(selected.places, ['node/2']);
  assert.deepEqual(selected.points, []);
  assert.deepEqual(selectWithEvents([hit(JSON.stringify(['node/missing']))]).places, []);
});

test('route endpoints, entrances and stops win over listing hits in map-tap order', () => {
  const feature = (layer, properties = {}) => ({
    layer: {id: layer},
    properties,
    geometry: {coordinates: [19, 42]}
  });
  const listing = {
    layer: {id: 'search-place'},
    properties: {activeIds: '["node/1"]'}
  };
  const placesById = new Map([['node/1', {properties: {id: 'node/1', name: 'Listing'}}]]);
  const endpoint = feature('route-point-circles', {name: 'Chosen point', role: 'to'});
  endpoint.geometry = {type: 'Point', coordinates: [19.01, 42.01]};
  const routeSelected = selectWithEvents([listing, endpoint], {placesById});
  assert.deepEqual(routeSelected.places, []);
  assert.equal(routeSelected.points[0].name, 'Chosen point');
  assert.equal(routeSelected.points[0].kind, 'To point');
  assert.deepEqual(routeSelected.points[0].coordinates, [19.01, 42.01]);

  const entrance = feature('entrance-points', {
    id: 'node/9',
    footprintIndex: 0,
    coordinates: [19, 42]
  });
  const entranceSelected = selectWithEvents([listing, entrance], {placesById});
  assert.deepEqual(entranceSelected.places, []);
  assert.equal(entranceSelected.points[0].kind, 'Entrance');

  const stop = feature('transport-stops', {name: 'Haltepunkt', stopId: '17'});
  const stopSelected = selectWithEvents([listing, stop], {placesById});
  assert.deepEqual(stopSelected.places, []);
  assert.equal(stopSelected.points[0].kind, 'Bus stop');
  assert.deepEqual(stopSelected.points[0].coordinates, [19, 42]);
});
