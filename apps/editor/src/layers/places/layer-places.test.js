import test from 'node:test';
import assert from 'node:assert/strict';
import {buildingAt, placeBehaviors, placedFeature} from './layer-places.js';

const placesFile = 'places.geojson';
const buildingsFile = 'buildings.geojson';

const square = (entityId, size) => ({
  type: 'Feature',
  properties: {entityId, kind: 'building'},
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [0, 0],
        [size, 0],
        [size, size],
        [0, size],
        [0, 0]
      ]
    ]
  }
});

const pointAt = coordinates => ({
  type: 'Feature',
  properties: {name: 'Corner cafe'},
  geometry: {type: 'Point', coordinates}
});

// Only the entries a behavior reads matter here: the buildings under the point and the place being prepared.
function contextWith(buildings, before = null) {
  return {
    entriesOf: filename => (filename === buildingsFile ? buildings.map((feature, index) => ({key: String(index), feature})) : []),
    rules: {layers: {[placesFile]: {properties: {buildingEntityId: {}}}}},
    session: {workingFeature: () => before}
  };
}

test('buildingAt takes the smallest building where footprints overlap', () => {
  const context = contextWith([square('way/1', 10), square('way/2', 2)]);
  assert.equal(buildingAt([0.5, 0.5], context).feature.properties.entityId, 'way/2');
  assert.equal(buildingAt([5, 5], context).feature.properties.entityId, 'way/1');
  assert.equal(buildingAt([11, 11], context), null);
});

test('buildingAt ignores point entrances in the canonical buildings file', () => {
  const entrance = {type: 'Feature', properties: {kind: 'entrance'}, geometry: {type: 'Point', coordinates: [0.5, 0.5]}};
  const context = contextWith([entrance, square('way/1', 10)]);
  assert.equal(buildingAt([0.5, 0.5], context).feature.properties.entityId, 'way/1');
});

test('buildingAt finds a place within a MultiPolygon footprint', () => {
  const building = square('relation/1', 1);
  const shiftedRing = building.geometry.coordinates[0].map(([longitude, latitude]) => [longitude + 10, latitude + 10]);
  const multipolygon = {
    ...building,
    geometry: {type: 'MultiPolygon', coordinates: [building.geometry.coordinates, [shiftedRing]]}
  };
  assert.equal(buildingAt([10.5, 10.5], contextWith([multipolygon])).feature.properties.entityId, 'relation/1');
});

test('a new place records a building link only when it is inside one', () => {
  const context = contextWith([square('way/2', 2)]);
  const inside = placedFeature(pointAt([1, 1]), context, {isNew: true, key: 'new'});
  assert.deepEqual(inside.properties, {name: 'Corner cafe', kind: 'place', buildingEntityId: 'way/2'});
  const outside = placedFeature(pointAt([3, 3]), context, {isNew: true, key: 'new'});
  assert.deepEqual(outside.properties, {name: 'Corner cafe', kind: 'place'});
});

test('a place is a point when it has no building link', () => {
  const placeKind = placeBehaviors[placesFile].kind;
  assert.equal(placeKind({properties: {buildingEntityId: 'way/1'}}), 'Place');
  assert.equal(placeKind({properties: {}}), 'Point');
});

test('a moved place changes building, while an untouched one keeps what it says', () => {
  const context = contextWith([square('way/2', 2)], pointAt([1, 1]));
  const moved = placedFeature(pointAt([3, 3]), context, {isNew: false, key: '0'});
  assert.deepEqual(moved.properties, {name: 'Corner cafe'});

  const unchanged = pointAt([1, 1]);
  unchanged.properties.buildingEntityId = 'way/9';
  assert.equal(placedFeature(unchanged, contextWith([square('way/2', 2)], unchanged), {isNew: false, key: '0'}), unchanged);
});
