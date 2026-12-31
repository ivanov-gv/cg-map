import test from 'node:test';
import assert from 'node:assert/strict';
import {areaOf, behaviorContextOf, entryOf, pointAt, sessionWith, sourceFeature} from '../../../tests/session-support.mjs';
import {settlementBehaviors} from './layer-settlements.js';

const settlementsFile = 'settlements.geojson';
const administrativeFile = 'administrative.geojson';

const town = sourceFeature('node/1', {kind: 'settlement', name: 'Town', place: 'village'}, pointAt([0.5, 0.5]));
const area = sourceFeature('way/2', {kind: 'settlement-area', settlementEntityId: 'node/1'}, areaOf([0, 0], [1, 0], [1, 1], [0, 1]));
const village = sourceFeature('node/3', {kind: 'settlement', name: 'Village', place: 'hamlet'}, pointAt([5, 5]));
const street = sourceFeature('local:street', {kind: 'street', name: 'Street', settlementEntityId: 'node/1'});

function townWithArea() {
  const session = sessionWith({[settlementsFile]: [town, area, village], 'roads.geojson': [street]});
  return {session, context: behaviorContextOf(session), entry: entityId => entryOf(session, settlementsFile, entityId)};
}
const changeOf = (entry, changed) => ({...entry, feature: {...entry.feature, ...changed}, before: entry.feature, extras: {}});

test('deleting a settlement also deletes its area, and its streets name no settlement', () => {
  const {session, context, entry} = townWithArea();
  const {message, edits} = settlementBehaviors.settlement.deletion(entry('node/1'), context);
  assert.equal(message, 'Its area goes with it.');
  assert.deepEqual(edits[0], {filename: settlementsFile, key: entry('way/2').key, after: null});
  assert.equal(edits[1].key, entryOf(session, 'roads.geojson', 'local:street').key);
  assert.equal(edits[1].after.properties.settlementEntityId, undefined);
  assert.deepEqual(settlementBehaviors.settlement.deletion(entry('node/3'), context), {message: '', edits: []});
});

// Bug: the import refused every change of a day in which a town went whose streets had the names of streets without a town.
test('a settlement stays while its streets would be mistaken for others without it', () => {
  const streets = ['Main  street', 'Side street', 'Lake road'].map((name, index) =>
    sourceFeature(`way/${index}`, {kind: 'street', name, settlementEntityId: 'node/1'})
  );
  const loose = sourceFeature('way/9', {kind: 'street', name: 'main Street'});
  const session = sessionWith({[settlementsFile]: [town], 'roads.geojson': [...streets, loose]});
  const context = behaviorContextOf(session);
  const {deletion} = settlementBehaviors.settlement;
  const entry = entryOf(session, settlementsFile, 'node/1');
  assert.match(deletion(entry, context).problem, /would have the names of others: Main {2}street\. Give them another town/);
  session.recordEdit('roads.geojson', entryOf(session, 'roads.geojson', 'way/9').key, null);
  assert.equal(deletion(entry, context).edits.length, 3);
});

test('a settlement stays inside its area, from either side', () => {
  const {context, entry} = townWithArea();
  const {settlement, settlementArea} = settlementBehaviors;
  assert.match(settlement.problem(changeOf(entry('node/1'), {geometry: pointAt([2, 2])}), context), /Town must stay inside its area/);
  assert.equal(settlement.problem(changeOf(entry('node/1'), {geometry: pointAt([0.2, 0.2])}), context), null);
  assert.equal(settlement.problem(changeOf(entry('node/3'), {geometry: pointAt([9, 9])}), context), null, 'it has no area');
  const smaller = areaOf([0, 0], [0.4, 0], [0.4, 0.4], [0, 0.4]);
  assert.match(settlementArea.problem(changeOf(entry('way/2'), {geometry: smaller}), context), /must have Town inside it/);
  assert.equal(settlementArea.problem(changeOf(entry('way/2'), {geometry: areaOf([0, 0], [2, 0], [2, 2], [0, 2])}), context), null);
});

test('an area belongs to one settlement, and each settlement has one area', () => {
  const {context} = townWithArea();
  const {problem, title} = settlementBehaviors.settlementArea;
  const drawn = settlementEntityId => ({
    filename: settlementsFile,
    key: 'local:1',
    feature: sourceFeature('local:1', {kind: 'settlement-area', settlementEntityId}, areaOf([0, 0], [9, 0], [9, 9], [0, 9])),
    before: null,
    extras: {}
  });
  assert.match(problem(drawn(undefined), context), /Choose the settlement/);
  assert.match(problem(drawn('node/1'), context), /Town has an area already/);
  assert.equal(problem(drawn('node/3'), context), null);
  assert.equal(title(area, context), 'Area of Town');
});

const municipality = (entityId, name, ...corners) =>
  sourceFeature(entityId, {kind: 'municipality', name, labelPoint: [-0.5, -0.5]}, areaOf(...corners));
const west = municipality('relation/90', 'West', [-1, -1], [0, -1], [0, 0], [-1, 0]);
const east = municipality('relation/91', 'East', [0, 0], [0, -1], [1, -1], [1, 0]);

test('moving a shared border vertex updates the adjacent municipality', () => {
  const session = sessionWith({[administrativeFile]: [west, east]});
  const context = behaviorContextOf(session);
  const entry = entryOf(session, administrativeFile, 'relation/90');
  const change = changeOf(entry, {geometry: areaOf([-1, -1], [0, -1], [0.5, 0], [-1, 0])});
  assert.equal(settlementBehaviors.municipality.problem(change, context), null);
  const edits = settlementBehaviors.municipality.companionEdits(change, context);
  assert.equal(edits.length, 1);
  assert.equal(edits[0].filename, administrativeFile);
  assert.equal(edits[0].after.properties.entityId, 'relation/91');
  assert.deepEqual(edits[0].after.geometry.coordinates[0][0], [0.5, 0]);
  assert.deepEqual(edits[0].after.geometry.coordinates[0].at(-1), [0.5, 0]);
});

test('a municipality keeps its label inside, and a border is moved and never deleted', () => {
  const session = sessionWith({[administrativeFile]: [west, east]});
  const context = behaviorContextOf(session);
  const {filename, key, feature} = entryOf(session, administrativeFile, 'relation/90');
  const narrow = {...feature, geometry: areaOf([-1, -1], [0, -1], [0, -0.9], [-1, -0.9])};
  const {labelPoint} = settlementBehaviors.municipality.prepared(narrow, context, {filename, key}).properties;
  assert.ok(labelPoint[1] > -1 && labelPoint[1] < -0.9);
  assert.match(settlementBehaviors.municipality.deletion().problem, /not deleted/);
  assert.equal(settlementBehaviors.country.isReshapable({isPhone: () => true}), false);
});
