import test from 'node:test';
import assert from 'node:assert/strict';
import {installPlaces} from './places.js';
import {parseVisibilityConfig, listingsAtHits} from './place-visibility.js';

const config = parseVisibilityConfig({
  version: 1, levels: [{level: 1, minZoom: 12}, {level: 2, minZoom: 14}, {level: 3, minZoom: 16}],
  legacyFallbackLevel: 3
}, {fallbackLevel: 3, kinds: {hotel: 2}, categories: {food: 3}});

function mockMap() {
  return {
    addImage() {},
    addSource(_name, source) { this.source = source; },
    addLayer() {}
  };
}

function withCanvas(callback) {
  const previous = globalThis.document;
  const context = new Proxy({}, {get: () => () => ({})});
  globalThis.document = {createElement: () => ({getContext: () => context, toDataURL: () => ''})};
  try {
    callback();
  } finally {
    globalThis.document = previous;
  }
}

test('installs stored canonical icons and resolves outline and icon to one entity', () => {
  const input = {
    entities: [
      {entityId: 'hotel', owner: 'buildings.geojson', kind: 'building',
        facts: {name: 'Hotel', tourism: 'hotel', amenity: 'cafe', visibilityOverride: 1}, links: {},
        parts: {'0': {facts: {name: 'Wing'}, links: {}}}},
      {entityId: 'missing', owner: 'places.geojson', kind: 'place', facts: {amenity: 'cafe'}, links: {}}
    ],
    layers: {icon_points: [{type: 'Feature', properties: {entityId: 'hotel', entityPart: 0},
      geometry: {type: 'Point', coordinates: [1, 2]}}]}
  };
  const before = structuredClone(input);
  withCanvas(() => {
    const map = mockMap();
    const result = installPlaces(map, input, config);
    assert.equal(result.directory.length, 1);
    assert.deepEqual(map.source.data.features[0].geometry.coordinates, [1, 2]);
    assert.equal(map.source.data.features[0].properties.icon, 'place-food');
    assert.equal(map.source.data.features[0].properties.start, 1);
    const hits = [{properties: {entityId: 'hotel', entityPart: 0}}, map.source.data.features[0]];
    const resolved = listingsAtHits(hits, result.resolver);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].entityId, 'hotel');
    assert.equal(resolved[0].facts.name, 'Wing');
    assert.equal(listingsAtHits([map.source.data.features[0]], result.resolver)[0].facts.name, 'Wing');
  });
  assert.deepEqual(input, before);
});

test('uses stored Point owner geometry only when an explicit icon placement is absent', () => {
  const entities = ['point', 'explicit', 'polygon'].map(entityId => ({
    entityId, owner: 'places.geojson', kind: 'place', facts: {amenity: 'cafe'}, links: {}
  }));
  const owner = (entityId, geometry) => ({type: 'Feature', properties: {entityId}, geometry});
  const input = {
    entities,
    layers: {
      places: [
        owner('point', {type: 'Point', coordinates: [1, 2]}),
        owner('explicit', {type: 'Point', coordinates: [3, 4]}),
        owner('polygon', {type: 'Polygon', coordinates: [[[0, 0], [1, 0], [0, 1], [0, 0]]]})
      ],
      icon_points: [owner('explicit', {type: 'Point', coordinates: [5, 6]})]
    }
  };
  const before = structuredClone(input);
  withCanvas(() => {
    const map = mockMap();
    const {directory, resolver} = installPlaces(map, input, config);
    assert.equal(directory.length, 2);
    assert.equal(map.source.data.features.length, 2);
    assert.deepEqual(directory.find(feature => feature.properties.entityId === 'point').geometry.coordinates, [1, 2]);
    assert.deepEqual(directory.find(feature => feature.properties.entityId === 'explicit').geometry.coordinates, [5, 6]);
    assert.equal(resolver.resolve('polygon').iconPoint, null);
    const pointMarker = map.source.data.features.find(feature => feature.geometry.coordinates[0] === 1);
    assert.equal(listingsAtHits([pointMarker], resolver)[0].entityId, 'point');
    assert.deepEqual(resolver.resolve('point').iconPoint, [1, 2]);
    assert.deepEqual(resolver.resolve('explicit').iconPoint, [5, 6]);
  });
  assert.deepEqual(input, before);
});

test('empty, invalid and many stored placements are handled without invented icons', () => {
  withCanvas(() => {
    const empty = mockMap();
    assert.deepEqual(installPlaces(empty, {entities: []}, config).directory, []);
    assert.deepEqual(empty.source.data.features, []);

    const entities = Array.from({length: 500}, (_, index) => ({
      entityId: `place/${index}`, owner: 'places.geojson', kind: 'place',
      facts: {tourism: 'hotel'}, links: {}
    }));
    const icon_points = entities.map((entity, index) => ({
      type: 'Feature', properties: {entityId: entity.entityId},
      geometry: {type: 'Point', coordinates: [index, 2]}
    }));
    const map = mockMap();
    const result = installPlaces(map, {entities, layers: {icon_points}}, config);
    assert.equal(result.directory.length, 500);
    assert.equal(map.source.data.features.length, 500);
    assert.equal(map.source.data.features[0].properties.start, 2);
    assert.throws(() => installPlaces(mockMap(), {
      entities, layers: {icon_points: [{...icon_points[0], properties: {entityId: 'unknown'}}]}
    }, config), /missing entity unknown/);
    assert.throws(() => installPlaces(mockMap(), {
      entities, layers: {icon_points: [icon_points[0], icon_points[0]]}
    }, config), /Duplicate/);
  });
});
