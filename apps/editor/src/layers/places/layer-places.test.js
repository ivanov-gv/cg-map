import test from 'node:test';
import assert from 'node:assert/strict';
import {areaOf, behaviorContextOf, entryOf, pointAt, sessionWith, sourceFeature} from '../../../tests/session-support.mjs';
import {buildingAt, buildingOfPlace, placeBehaviors, placedFeature} from './layer-places.js';
import {roleText} from './place-roles.js';

const placesFile = 'places.geojson';
const squareOf = (size, west = 0) =>
  areaOf([19 + west, 42], [19 + west + size, 42], [19 + west + size, 42 + size], [19 + west, 42 + size]);
const building = (entityId, size) => sourceFeature(entityId, {kind: 'building', building: 'yes'}, squareOf(size));
const at = (east, north) => pointAt([19 + east, 42 + north]);
const cafe = (geometry, facts = {}) =>
  sourceFeature('node/1', {kind: 'place', amenity: 'cafe', name: 'Corner cafe', ...facts}, geometry);
const newPlace = geometry => ({
  type: 'Feature',
  properties: {entityId: 'local:1', kind: 'place', amenity: 'cafe', name: 'Corner cafe'},
  geometry
});

const contextOf = (buildings, places = []) =>
  behaviorContextOf(sessionWith({'buildings.geojson': buildings, [placesFile]: places}));
const placeEntry = context => entryOf(context.session, placesFile, 'node/1');
const buildingIdAt = ({coordinates}, context) => buildingAt(coordinates, context)?.feature.properties.entityId;

test('buildingAt takes the smallest building where footprints overlap', () => {
  const context = contextOf([building('way/1', 0.1), building('way/2', 0.02)]);
  assert.equal(buildingIdAt(at(0.005, 0.005), context), 'way/2');
  assert.equal(buildingIdAt(at(0.05, 0.05), context), 'way/1');
  assert.equal(buildingAt(at(0.11, 0.11).coordinates, context), null);
});

test('buildingAt ignores the entrances and address points of the buildings file', () => {
  const entrance = sourceFeature('node/8', {kind: 'entrance', entrance: 'main', buildingEntityId: 'way/1'}, at(0.05, 0));
  const address = sourceFeature('node/9', {kind: 'address', 'addr:housenumber': '1'}, at(0.05, 0.05));
  const context = contextOf([entrance, address, building('way/1', 0.1)]);
  assert.equal(buildingIdAt(at(0.05, 0.05), context), 'way/1');
});

test('a new place records a building link only when it is inside one', () => {
  const context = contextOf([building('way/2', 0.02)]);
  const added = {filename: placesFile, key: 'local:1'};
  const inside = placedFeature(newPlace(at(0.01, 0.01)), context, added);
  assert.equal(inside.properties.buildingEntityId, 'way/2');
  const outside = placedFeature(newPlace(at(0.03, 0.03)), context, added);
  assert.deepEqual(outside.properties, newPlace(null).properties);
});

test('a moved place changes building, while an untouched one keeps what it says', () => {
  const linked = cafe(at(0.01, 0.01), {buildingEntityId: 'way/2'});
  const context = contextOf([building('way/2', 0.02)], [linked]);
  const moved = placedFeature({...linked, geometry: at(0.03, 0.03)}, context, placeEntry(context));
  assert.equal(moved.properties.buildingEntityId, undefined);

  const claimed = cafe(at(0.01, 0.01), {buildingEntityId: 'way/9'});
  const otherContext = contextOf([building('way/2', 0.02)], [claimed]);
  assert.equal(placedFeature(claimed, otherContext, placeEntry(otherContext)), claimed);
});

test('a place that names no building is in the one it stands on, and an outline of its own is in none', () => {
  const context = contextOf([building('way/2', 0.02)]);
  assert.equal(buildingOfPlace(cafe(at(0.01, 0.01)), context).feature.properties.entityId, 'way/2');
  assert.equal(buildingOfPlace(cafe(at(0.03, 0.03)), context), null);
  assert.equal(buildingOfPlace(cafe(squareOf(0.01)), context), null);
});

test('a place with an outline takes its icon along, and keeps it inside', () => {
  const school = cafe(squareOf(0.02), {iconPoint: [19.015, 42.015]});
  const context = contextOf([], [school]);
  const moved = placedFeature({...school, geometry: squareOf(0.02, 0.1)}, context, placeEntry(context));
  assert.deepEqual(moved.properties.iconPoint, [19.115, 42.015]);
  const shrunk = placedFeature({...school, geometry: squareOf(0.01)}, context, placeEntry(context));
  assert.ok(shrunk.properties.iconPoint.every((value, axis) => value > [19, 42][axis] && value < [19.01, 42.01][axis]));
});

test('a place is called by its name, or by what it is', () => {
  const {title} = placeBehaviors.place;
  assert.equal(title({properties: {name: 'Corner cafe', amenity: 'cafe'}}), 'Corner cafe');
  assert.equal(title({properties: {amenity: 'place_of_worship'}}), 'Place of worship');
  assert.equal(roleText({shop: 'yes'}), 'Shop, not said which');
  assert.equal(roleText({historic: 'castle', tourism: 'museum'}), 'Museum', 'the map shows the first of its nine facts');
  assert.equal(title({properties: {}}), 'New place');
});
