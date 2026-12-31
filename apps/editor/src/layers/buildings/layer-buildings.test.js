import test from 'node:test';
import assert from 'node:assert/strict';
import {areaOf, behaviorContextOf, entryOf, pointAt, sessionWith, sourceFeature} from '../../../tests/session-support.mjs';
import {interiorPoint, isInside} from '../../geometry/interior-point.js';
import {behaviorOf, registerBehaviors} from '../shared/layer-behaviors.js';
import {buildingBehaviors, preparedBuilding} from './layer-buildings.js';
import {nextEntranceNumber} from './entrances.js';
import {placeInside} from './moved-shapes.js';

registerBehaviors(buildingBehaviors);

const buildingsFile = 'buildings.geojson';
const placesFile = 'places.geojson';
const mainStreet = 'local:00000000-0000-4000-8000-000000000001';
const squareCorners = (west, south, size) => [
  [west, south],
  [west + size, south],
  [west + size, south + size],
  [west, south + size]
];
const square = (west, size = 0.001) => areaOf(...squareCorners(west, 42.44, size));
const rounded = ([longitude, latitude]) => [longitude, latitude].map(value => Math.round(value * 1e6) / 1e6);
const building = (entityId, geometry, facts = {}) =>
  sourceFeature(entityId, {kind: 'building', building: 'yes', ...facts}, geometry);

const labelPoint = [19.2505, 42.4405];
const entrance = sourceFeature(
  'node/1',
  {kind: 'entrance', entrance: 'main', ref: '1', buildingEntityId: 'way/1'},
  pointAt([19.2505, 42.44])
);
const address = sourceFeature(
  'node/2',
  {kind: 'address', 'addr:housenumber': '14b', buildingEntityId: 'way/1'},
  pointAt([19.2501, 42.4401])
);
const cafe = sourceFeature(
  'node/3',
  {kind: 'place', amenity: 'cafe', name: 'Cafe', buildingEntityId: 'way/1'},
  pointAt([19.2509, 42.4409])
);
// Most places of the sources do not say which building they are in.
const shop = sourceFeature('node/4', {kind: 'place', shop: 'shoes', name: 'Shoes'}, pointAt([19.2508, 42.4408]));
const street = sourceFeature(mainStreet, {kind: 'street', name: 'Main street'});

const townSession = (features = [building('way/1', square(19.25), {labelPoint}), entrance, address]) =>
  sessionWith({[buildingsFile]: features, [placesFile]: [cafe, shop], 'roads.geojson': [street]});

const behavior = behaviorOf(buildingsFile, building('way/1', square(19.25)));

// What Apply records when the building gets another shape: the building itself and everything that goes along.
function reshaped(session, geometry) {
  const context = behaviorContextOf(session);
  const before = entryOf(session, buildingsFile, 'way/1');
  const feature = behavior.prepared({...before.feature, geometry}, context, before);
  const edits = behavior.companionEdits({...before, feature, before: before.feature}, context);
  const afterOf = (filename, entityId) => {
    const {key} = entryOf(session, filename, entityId);
    return edits.find(edit => edit.filename === filename && edit.key === key)?.after;
  };
  return {feature, edits, afterOf};
}

test('a moved building takes its label, its entrances, its addresses and the places inside with it', () => {
  const {feature, afterOf} = reshaped(townSession(), square(19.251));
  assert.deepEqual(rounded(feature.properties.labelPoint), [19.2515, 42.4405]);
  assert.deepEqual(rounded(afterOf(buildingsFile, 'node/1').geometry.coordinates), [19.2515, 42.44]);
  assert.deepEqual(rounded(afterOf(buildingsFile, 'node/2').geometry.coordinates), [19.2511, 42.4401]);
  assert.deepEqual(rounded(afterOf(placesFile, 'node/3').geometry.coordinates), [19.2519, 42.4409]);
  assert.deepEqual(rounded(afterOf(placesFile, 'node/4').geometry.coordinates), [19.2518, 42.4408]);
});

// Bug: the place on the wall was looked for twice, and rounding gave the wall a corner a digit beside the entrance.
test('an entrance on a wall of any slant stands exactly on a corner of it', () => {
  const {limitedGeometry, companionEdits} = buildingBehaviors.entrance;
  for (let slant = 1; slant <= 300; slant += 1) {
    const wallEnd = [19.2503 + slant * 1e-6, 42.4401 + slant * 0.7e-6];
    const outline = areaOf([19.25, 42.44], wallEnd, [19.25, 42.4408]);
    const session = townSession([building('way/1', outline), entrance]);
    const context = behaviorContextOf(session);
    const entry = entryOf(session, buildingsFile, 'node/1');
    const geometry = limitedGeometry(pointAt([19.25013, 42.44001]), entry, context);
    const [{after}] = companionEdits({...entry, feature: {...entry.feature, geometry}, before: entry.feature}, context);
    const corners = after.geometry.coordinates[0].map(String);
    assert.ok(corners.includes(String(geometry.coordinates)), `slant ${slant}`);
  }
});

// Bug: the sources write the properties of a shape in another order than the Editor, and that alone counted as a change.
test('an entrance that stays where it is on a reshaped building is not changed', () => {
  const {type, coordinates} = entrance.geometry;
  const session = townSession([building('way/1', square(19.25)), {...entrance, geometry: {coordinates, type}}]);
  const [corners] = square(19.25).coordinates;
  const taller = corners.map(([longitude, latitude]) => [longitude, latitude > 42.4405 ? latitude + 0.0002 : latitude]);
  const {feature, edits} = reshaped(session, {type: 'Polygon', coordinates: [taller]});
  const own = {filename: buildingsFile, key: entryOf(session, buildingsFile, 'way/1').key, after: feature};
  session.recordEdits('buildings', [own, ...edits]);
  assert.equal(session.changeCount(), 1);
});

test('after a corner edit entrances return to the outline and what fell outside comes back in', () => {
  const narrowed = square(19.25, 0.0004);
  const {feature, afterOf} = reshaped(townSession(), narrowed);
  const isWithin = coordinate => isInside(coordinate, narrowed.coordinates);
  assert.ok(isWithin(feature.properties.labelPoint));
  assert.ok(isWithin(afterOf(placesFile, 'node/3').geometry.coordinates));
  assert.deepEqual(afterOf(buildingsFile, 'node/2').geometry, address.geometry, 'what is still inside stays');
  assert.deepEqual(rounded(afterOf(buildingsFile, 'node/1').geometry.coordinates), [19.2504, 42.44]);
  assert.deepEqual(afterOf(placesFile, 'node/4').geometry, shop.geometry, 'a place that only stood there is not moved');
});

test('an entrance is a corner of the outline, on a slanted wall too', () => {
  const slanted = areaOf([19.25, 42.44], [19.2511, 42.4403], [19.2509, 42.4413], [19.2499, 42.441]);
  const {feature, afterOf} = reshaped(townSession(), slanted);
  const {coordinates} = afterOf(buildingsFile, 'node/1').geometry;
  assert.ok(feature.geometry.coordinates[0].some(corner => String(corner) === String(coordinates)));
  assert.equal(feature.geometry.coordinates[0].length, slanted.coordinates[0].length + 1);
});

test('a building that gets a number or becomes a place gets the point where the map shows it', () => {
  const session = townSession([building('way/1', square(19.25))]);
  const context = behaviorContextOf(session);
  const entry = entryOf(session, buildingsFile, 'way/1');
  const withFact = facts => preparedBuilding({...entry.feature, properties: {...entry.feature.properties, ...facts}}, context, entry);
  const {coordinates} = entry.feature.geometry;
  assert.ok(isInside(withFact({'addr:housenumber': '16'}).properties.labelPoint, coordinates));
  assert.ok(isInside(withFact({tourism: 'hotel'}).properties.iconPoint, coordinates));
  assert.deepEqual(withFact({'building:levels': '5'}).properties, {...entry.feature.properties, 'building:levels': '5'});
  const formerHotel = withFact({iconPoint: labelPoint});
  assert.equal(formerHotel.properties.iconPoint, undefined, 'an icon goes with the place it stood for');
});

test('a building marked as having no number loses its number', () => {
  const session = townSession();
  const contradicting = building('way/1', square(19.25), {nohousenumber: 'yes', 'addr:housenumber': '14'});
  const entry = entryOf(session, buildingsFile, 'way/1');
  const prepared = behavior.prepared(contradicting, behaviorContextOf(session), entry);
  assert.equal(prepared.properties['addr:housenumber'], undefined);
});

test('deleting a building takes its entrances and addresses, and asks about the places inside', async () => {
  const target = building('way/7', square(19.26));
  const session = townSession([building('way/1', square(19.25)), entrance, address, target]);
  const entry = entryOf(session, buildingsFile, 'way/1');
  const targetEntry = entryOf(session, buildingsFile, 'way/7');
  const deletionWith = picked => behavior.deletion(entry, behaviorContextOf(session, {pick: async () => picked}));

  const {edits, options, message} = deletionWith(targetEntry);
  assert.match(message, /Cafe, Shoes/);
  assert.deepEqual(edits, [
    {filename: buildingsFile, key: '1', after: null},
    {filename: buildingsFile, key: '2', after: null}
  ]);
  const [move, remove] = options;
  const moved = await move.resolve();
  assert.deepEqual(moved.map(({after}) => after.properties.buildingEntityId), ['way/7', 'way/7']);
  assert.ok(moved.every(({after}) => isInside(after.geometry.coordinates, target.geometry.coordinates)));
  assert.deepEqual(remove.edits, [
    {filename: placesFile, key: '0', after: null},
    {filename: placesFile, key: '1', after: null}
  ]);
  const [keepsWhenCancelled] = deletionWith(null).options;
  assert.equal(await keepsWhenCancelled.resolve(), null);
});

test('an entrance is always on the outline of its building, which gets a corner there', () => {
  const session = townSession();
  const context = behaviorContextOf(session);
  const entranceBehavior = behaviorOf(buildingsFile, entrance);
  const event = {lngLat: {toArray: () => [19.2507, 42.4398]}};
  assert.deepEqual(rounded(entranceBehavior.snappedPoint(event, context, entrance)), [19.2507, 42.44]);
  const outside = {type: 'Point', coordinates: [19.2514, 42.4405]};
  const dragged = entranceBehavior.limitedGeometry(outside, {feature: entrance}, context);
  assert.deepEqual(rounded(dragged.coordinates), [19.251, 42.4405]);
  const [wall] = entranceBehavior.companionEdits({feature: {...entrance, geometry: dragged}, before: entrance}, context);
  assert.equal(wall.key, '0');
  assert.ok(wall.after.geometry.coordinates[0].some(corner => String(corner) === String(dragged.coordinates)));
  assert.deepEqual(entranceBehavior.companionEdits({feature: entrance, before: entrance}, context), []);
});

test('an entrance beside a corner stands on that corner', () => {
  const event = {lngLat: {toArray: () => [19.250001, 42.4399999]}};
  const context = behaviorContextOf(townSession());
  assert.deepEqual(behaviorOf(buildingsFile, entrance).snappedPoint(event, context, entrance), [19.25, 42.44]);
});

test('an interior point is inside a shape whose centre is not', () => {
  const ringOf = corners => [...corners, corners[0]];
  const courtyard = [
    ringOf(squareCorners(19.25, 42.44, 0.001)),
    ringOf(squareCorners(19.2503, 42.4403, 0.0004)).toReversed()
  ];
  assert.ok(isInside(interiorPoint(courtyard), courtyard));
  const hook = [
    [
      [19.25, 42.44],
      [19.251, 42.44],
      [19.251, 42.441],
      [19.2508, 42.441],
      [19.2508, 42.4402],
      [19.25, 42.4402],
      [19.25, 42.44]
    ]
  ];
  assert.ok(isInside(interiorPoint(hook), hook));
});

test('a label is put in the middle of a building, or where there is room when the middle is not inside', () => {
  assert.deepEqual(rounded(placeInside(square(19.25))), [19.2505, 42.4405]);
  // The inner corner of this house is exactly in the middle of its box.
  const corners = [[19.25, 42.44], [19.251, 42.44], [19.251, 42.4405], [19.2505, 42.4405], [19.2505, 42.441], [19.25, 42.441]];
  const [longitude, latitude] = placeInside(areaOf(...corners));
  assert.ok(longitude > 19.25 && longitude < 19.251 && latitude > 42.44 && latitude < 42.4405);
});

test('a new entrance gets the next number after the ones already on the building', () => {
  const entranceWith = ref => ({feature: sourceFeature('node/9', {kind: 'entrance', ref}, entrance.geometry)});
  assert.equal(nextEntranceNumber([]), '1');
  assert.equal(nextEntranceNumber([entranceWith('1'), entranceWith('2')]), '3');
  assert.equal(nextEntranceNumber([entranceWith('7'), entranceWith('side')]), '8');
});

test('the inspector title stays short, while an overlap says what an untitled building is', () => {
  const context = behaviorContextOf(townSession());
  const titles = facts => {
    const feature = building('way/1', square(19.25), facts);
    return [behavior.title(feature, context), behavior.overlapTitle(feature, context)];
  };
  assert.deepEqual(titles({}), ['No address', 'a building without an address']);
  assert.deepEqual(titles({name: 'Corner cafe'}), ['Corner cafe', 'Corner cafe']);
  const addressed = titles({'addr:streetEntityId': mainStreet, 'addr:housenumber': '14'});
  assert.deepEqual(addressed, ['Main street 14', 'Main street 14']);
});
