import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from './index.js';

const config = core.parseVisibilityConfig({
  version: 1,
  levels: [{level: 1, minZoom: 10}, {level: 2, minZoom: 12}, {level: 3, minZoom: 14}],
  legacyFallbackLevel: 3
}, {fallbackLevel: 3, kinds: {hotel: 2}, categories: {sights: 2}});

const entity = (entityId, owner, kind, facts = {}, links = {}) => ({entityId, owner, kind, facts, links});
const placement = (entityId, type, coordinates) => ({
  type: 'Feature', properties: {entityId}, geometry: {type, coordinates}
});

test('resolves owner roles, stored placements, policy and links without changing inputs', () => {
  const entities = [
    entity('hotel', 'buildings.geojson', 'building', {tourism: 'hotel', visibilityOverride: 1},
      {'addr:streetEntityId': 'street'}),
    entity('peak', 'relief.geojson', 'summit', {tourism: 'viewpoint'}),
    entity('lake', 'surface.geojson', 'lake', {tourism: 'attraction'}),
    entity('point', 'places.geojson', 'place', {amenity: 'cafe'}, {buildingEntityId: 'hotel'}),
    entity('street', 'roads.geojson', 'street', {name: 'Main'})
  ];
  const layers = {
    icon_points: [placement('hotel', 'Point', [1, 2]), placement('point', 'Point', [1, 2])],
    label_points: [placement('hotel', 'Point', [2, 3])],
    label_lines: [placement('lake', 'LineString', [[0, 0], [1, 1]])]
  };
  const before = structuredClone({entities, layers});
  const resolver = core.createCanonicalEntityResolver({entities, layers}, config);
  const hotel = resolver.resolve('hotel');
  assert.equal(hotel.entityId, 'hotel');
  assert.deepEqual(hotel.roles, [{field: 'tourism', value: 'hotel'}]);
  assert.equal(hotel.visibilityLevel, 1);
  assert.deepEqual(hotel.iconPoint, [1, 2]);
  assert.deepEqual(hotel.labelPoint, [2, 3]);
  assert.equal(resolver.resolve(hotel.links['addr:streetEntityId']).facts.name, 'Main');
  assert.equal(resolver.resolve('peak').visibilityLevel, 2);
  assert.equal(resolver.resolve('peak').iconPoint, null);
  assert.equal(resolver.resolve('lake').visibilityLevel, 2);
  assert.deepEqual(resolver.resolve('lake').labelLine, [[0, 0], [1, 1]]);
  assert.equal(resolver.resolve('point').links.buildingEntityId, 'hotel');
  assert.deepEqual(resolver.resolve('point').iconPoint, [1, 2]);
  hotel.iconPoint[0] = 99;
  hotel.facts.tourism = 'changed';
  assert.deepEqual({entities, layers}, before);
});

test('selects the first genuine role in documented order, including unknown values', () => {
  const entities = [entity('multi', 'buildings.geojson', 'building',
    {amenity: 'unknown', tourism: 'hotel', shop: 'books', category: 'stay', visibilityLevel: 1})];
  const resolved = core.createCanonicalEntityResolver({entities}, config).resolve('multi');
  assert.deepEqual(resolved.roles, [
    {field: 'amenity', value: 'unknown'}, {field: 'shop', value: 'books'}, {field: 'tourism', value: 'hotel'}
  ]);
  assert.equal(resolved.visibilityLevel, 3);
  const hotel = entity('default', 'buildings.geojson', 'building', {tourism: 'hotel'});
  assert.equal(core.createCanonicalEntityResolver({entities: [hotel]}, config).resolve('default').visibilityLevel, 2);
});

test('merges only the selected multipart facts and links', () => {
  const entities = [{
    ...entity('area', 'surface.geojson', 'lake', {name: 'Lake'}, {riverEntityId: 'river'}),
    parts: {'0': {facts: {tourism: 'attraction'}, links: {}}, '1': {facts: {amenity: 'cafe'}, links: {}}}
  }];
  const resolver = core.createCanonicalEntityResolver({entities}, config);
  assert.deepEqual(resolver.resolve('area', 0).roles, [{field: 'tourism', value: 'attraction'}]);
  assert.deepEqual(resolver.resolve('area', 1).roles, [{field: 'amenity', value: 'cafe'}]);
  assert.equal(resolver.resolve('area', 0).links.riverEntityId, 'river');
  assert.throws(() => resolver.resolve('area', 2), /part.*area/i);
});

test('rejects missing and duplicate identities and invalid placements or overrides', () => {
  const valid = entity('one', 'places.geojson', 'place', {amenity: 'cafe'});
  assert.throws(() => core.createCanonicalEntityResolver({entities: [{...valid, entityId: ''}]}, config), /entityId/);
  assert.throws(() => core.createCanonicalEntityResolver({entities: [valid, valid]}, config), /duplicate.*one/i);
  assert.throws(() => core.createCanonicalEntityResolver({
    entities: [valid], layers: {icon_points: [placement('one', 'Point', [0, 0]), placement('one', 'Point', [1, 1])]}
  }, config), /duplicate.*one/i);
  assert.throws(() => core.createCanonicalEntityResolver({
    entities: [valid], layers: {icon_points: [placement('missing', 'Point', [0, 0])]}
  }, config), /missing/);
  assert.throws(() => core.createCanonicalEntityResolver({
    entities: [valid], layers: {icon_points: [placement('', 'Point', [0, 0])]}
  }, config), /entityId/);
  assert.throws(() => core.createCanonicalEntityResolver({
    entities: [valid], layers: {label_points: [placement('one', 'LineString', [[0, 0], [1, 1]])]}
  }, config), /label_points/);
  const resolver = core.createCanonicalEntityResolver({
    entities: [entity('bad', 'places.geojson', 'place', {visibilityOverride: 99})]
  }, config);
  assert.throws(() => resolver.resolve('bad'), /bad.*visibilityOverride/);
  assert.throws(() => resolver.resolve('missing'), /missing/);
});
