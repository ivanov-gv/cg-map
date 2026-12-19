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

test('installs POI markers from catalog entity iconPoint and resolves outline and icon to one entity', () => {
  const input = {
    entities: [
      {entityId: 'hotel', owner: 'buildings.geojson', kind: 'building', iconPoint: [1, 2],
        facts: {name: 'Hotel', tourism: 'hotel', amenity: 'cafe', visibilityOverride: 1}, links: {}},
      {entityId: 'missing', owner: 'places.geojson', kind: 'place', facts: {amenity: 'cafe'}, links: {}}
    ],
    layers: {label_points: []}
  };
  const before = structuredClone(input);
  withCanvas(() => {
    const map = mockMap();
    const result = installPlaces(map, input, config);
    assert.equal(result.directory.length, 1);
    assert.deepEqual(map.source.data.features[0].geometry.coordinates, [1, 2]);
    assert.equal(map.source.data.features[0].properties.icon, 'place-food');
    assert.equal(map.source.data.features[0].properties.start, 1);
    const hits = [{properties: {entityId: 'hotel'}}, map.source.data.features[0]];
    const resolved = listingsAtHits(hits, result.resolver);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].entityId, 'hotel');
    assert.equal(resolved[0].facts.name, 'Hotel');
    assert.equal(listingsAtHits([map.source.data.features[0]], result.resolver)[0].facts.name, 'Hotel');
  });
  assert.deepEqual(input, before);
});

test('listingsAtHits preserves entityPart for multipart entities', () => {
  // Entity with different roles in different parts
  const entities = [{
    entityId: 'split-poi',
    owner: 'green-areas.geojson',
    kind: 'park',
    facts: {},
    links: {},
    iconPoint: [1, 2],
    parts: {
      '0': {facts: {leisure: 'dog_park'}, links: {}},
      '1': {facts: {leisure: 'playground'}, links: {}}
    }
  }];
  const input = {entities, layers: {label_points: []}};
  withCanvas(() => {
    const map = mockMap();
    const result = installPlaces(map, input, config);
    assert.equal(result.directory.length, 1);
    // The marker should have the role from part 0 (first part with a role)
    assert.equal(result.directory[0].properties.role, 'dog_park');
    // The marker should have activeParts with entityPart
    const marker = map.source.data.features[0];
    const activeParts = JSON.parse(marker.properties.activeParts);
    assert.equal(activeParts['split-poi'], 0);
    // listingsAtHits should return the resolved entity with entityPart
    const listings = listingsAtHits([marker], result.resolver);
    assert.equal(listings.length, 1);
    assert.equal(listings[0].entityId, 'split-poi');
    assert.equal(listings[0].entityPart, 0);
    assert.deepEqual(listings[0].roles, [{field: 'leisure', value: 'dog_park'}]);
  });
});

test('installs markers for all entities with iconPoint and a role, skips entities without position or role', () => {
  const entities = [
    {entityId: 'point-poi', owner: 'places.geojson', kind: 'place', iconPoint: [1, 2],
      facts: {amenity: 'cafe'}, links: {}},
    {entityId: 'building-poi', owner: 'buildings.geojson', kind: 'building', iconPoint: [3, 4],
      facts: {tourism: 'hotel'}, links: {}},
    {entityId: 'summit-poi', owner: 'relief.geojson', kind: 'summit', iconPoint: [5, 6],
      facts: {tourism: 'viewpoint'}, links: {}},
    {entityId: 'no-position', owner: 'places.geojson', kind: 'place',
      facts: {amenity: 'cafe'}, links: {}},
    {entityId: 'no-role', owner: 'places.geojson', kind: 'place', iconPoint: [7, 8],
      facts: {name: 'Just a name'}, links: {}},
    {entityId: 'road-with-icon-point', owner: 'roads.geojson', kind: 'road', iconPoint: [9, 10],
      facts: {highway: 'traffic_signals'}, links: {}}
  ];
  const input = {entities, layers: {label_points: []}};
  const before = structuredClone(input);
  withCanvas(() => {
    const map = mockMap();
    const {directory, resolver} = installPlaces(map, input, config);
    assert.equal(directory.length, 3);
    assert.equal(map.source.data.features.length, 3);
    const coords = directory.map(f => f.geometry.coordinates).sort((a, b) => a[0] - b[0]);
    assert.deepEqual(coords, [[1, 2], [3, 4], [5, 6]]);
    // Verify resolver returns correct iconPoint
    assert.deepEqual(resolver.resolve('point-poi').iconPoint, [1, 2]);
    assert.deepEqual(resolver.resolve('building-poi').iconPoint, [3, 4]);
    assert.deepEqual(resolver.resolve('summit-poi').iconPoint, [5, 6]);
    assert.equal(resolver.resolve('no-position').iconPoint, null);
    assert.deepEqual(resolver.resolve('no-role').iconPoint, [7, 8]);
    assert.deepEqual(resolver.resolve('road-with-icon-point').roles, []);
    // no-role has no role so not in directory
    assert.equal(directory.find(f => f.properties.entityId === 'no-role'), undefined);
    assert.equal(directory.find(f => f.properties.entityId === 'road-with-icon-point'), undefined);
  });
  assert.deepEqual(input, before);
});

test('co-located entities share a marker', () => {
  const entities = [
    {entityId: 'cafe', owner: 'places.geojson', kind: 'place', iconPoint: [1, 2],
      facts: {amenity: 'cafe', name: 'Cafe'}, links: {}},
    {entityId: 'shop', owner: 'places.geojson', kind: 'place', iconPoint: [1, 2],
      facts: {shop: 'bakery', name: 'Bakery'}, links: {}}
  ];
  const input = {entities, layers: {label_points: []}};
  withCanvas(() => {
    const map = mockMap();
    const {directory} = installPlaces(map, input, config);
    assert.equal(directory.length, 2);
    // Co-located entities share one marker, so only 1 feature in the source (one band)
    assert.equal(map.source.data.features.length, 1);
    assert.deepEqual(map.source.data.features[0].geometry.coordinates, [1, 2]);
    // But they share a marker key (co-located)
    const markerKeys = new Set(map.source.data.features.map(f => f.properties.markerKey));
    assert.equal(markerKeys.size, 1);
    // Both entity IDs are in the marker's activeIds
    const activeIds = map.source.data.features[0].properties.activeIds;
    assert.deepEqual(activeIds.sort(), ['cafe', 'shop'].sort());
  });
});

test('empty and invalid inputs are handled without invented icons', () => {
  withCanvas(() => {
    const empty = mockMap();
    assert.deepEqual(installPlaces(empty, {entities: []}, config).directory, []);
    assert.deepEqual(empty.source.data.features, []);

    // Entity with invalid iconPoint throws at resolver creation
    assert.throws(() => installPlaces(mockMap(), {
      entities: [{entityId: 'bad', owner: 'places.geojson', kind: 'place', iconPoint: [1], facts: {amenity: 'cafe'}, links: {}}],
      layers: {label_points: []}
    }, config), /Invalid iconPoint/);

    // Unknown entity in layers still throws (for label_points)
    const entities = [{entityId: 'place/1', owner: 'places.geojson', kind: 'place', iconPoint: [1, 2], facts: {tourism: 'hotel'}, links: {}}];
    const label_points = [{type: 'Feature', properties: {entityId: 'unknown'}, geometry: {type: 'Point', coordinates: [0, 0]}}];
    assert.throws(() => installPlaces(mockMap(), {entities, layers: {label_points}}, config), /missing entity unknown/);
  });
});

test('installs POI marker for entity whose role exists only in a part', () => {
  // way/709 from map-catalog-cases.json: park with leisure=dog_park only in parts["0"].facts
  const entities = [{
    entityId: 'way/709',
    owner: 'green-areas.geojson',
    kind: 'park',
    facts: {},  // No role at root level
    links: {},
    iconPoint: [19.26, 42.44],
    parts: {
      '0': {facts: {leisure: 'dog_park'}, links: {}},
      '1': {facts: {}, links: {}}
    }
  }];
  const input = {entities, layers: {label_points: []}};
  const before = structuredClone(input);
  withCanvas(() => {
    const map = mockMap();
    const result = installPlaces(map, input, config);
    // Should install a marker because part 0 has a POI role (leisure)
    assert.equal(result.directory.length, 1);
    assert.deepEqual(map.source.data.features[0].geometry.coordinates, [19.26, 42.44]);
    // The directory feature should have the role from part 0
    assert.equal(result.directory[0].properties.role, 'dog_park');
    // Verify resolver returns the part's role
    const resolved = result.resolver.resolve('way/709', 0);
    assert.deepEqual(resolved.roles, [{field: 'leisure', value: 'dog_park'}]);
    // Position should come from owner iconPoint, not from part
    assert.deepEqual(resolved.iconPoint, [19.26, 42.44]);
    // entityPart should be included in the resolved entity
    assert.equal(resolved.entityPart, 0);
  });
  assert.deepEqual(input, before);
});

test('installs POI marker for entity with empty part 0 and role on part 1', () => {
  // Owner with empty part 0 (no role) and a role on part 1 gets a marker
  const entities = [{
    entityId: 'way/empty-first-part',
    owner: 'green-areas.geojson',
    kind: 'park',
    facts: {},  // No role at root level
    links: {},
    iconPoint: [10, 20],
    parts: {
      '0': {facts: {}, links: {}},  // Empty part 0 - no role
      '1': {facts: {leisure: 'playground'}, links: {}}  // Role on part 1
    }
  }];
  const input = {entities, layers: {label_points: []}};
  const before = structuredClone(input);
  withCanvas(() => {
    const map = mockMap();
    const result = installPlaces(map, input, config);
    // Should install a marker because part 1 has a POI role (leisure)
    assert.equal(result.directory.length, 1);
    assert.deepEqual(map.source.data.features[0].geometry.coordinates, [10, 20]);
    // The directory feature should have the role from part 1
    assert.equal(result.directory[0].properties.role, 'playground');
    // Verify resolver returns the part's role
    const resolved = result.resolver.resolve('way/empty-first-part', 1);
    assert.deepEqual(resolved.roles, [{field: 'leisure', value: 'playground'}]);
    // Position should come from owner iconPoint
    assert.deepEqual(resolved.iconPoint, [10, 20]);
    // entityPart should be 1
    assert.equal(resolved.entityPart, 1);
  });
  assert.deepEqual(input, before);
});

test('many entities with iconPoint are handled efficiently', () => {
  withCanvas(() => {
    const entities = Array.from({length: 500}, (_, index) => ({
      entityId: `place/${index}`, owner: 'places.geojson', kind: 'place', iconPoint: [index, 2],
      facts: {tourism: 'hotel'}, links: {}
    }));
    const map = mockMap();
    const result = installPlaces(map, {entities, layers: {label_points: []}}, config);
    assert.equal(result.directory.length, 500);
    assert.equal(map.source.data.features.length, 500);
    assert.equal(map.source.data.features[0].properties.start, 2);
  });
});
