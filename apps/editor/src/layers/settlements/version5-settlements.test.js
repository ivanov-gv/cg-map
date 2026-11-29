import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {pinnedContractsRoot} from '../../../tests/pinned-contracts.mjs';
import {behaviorOf, createBehaviorContext, newFeatureFields} from '../shared/layer-behaviors.js';
import {rulesForBundleVersion} from '../shared/layer-rules.js';
import {registerVersion5Behaviors} from '../shared/version5-behaviors.js';
import {drawArea} from './version5-settlements.js';

registerVersion5Behaviors();

const settlementsFile = 'settlements.geojson';
const contracts = JSON.parse(readFileSync(path.join(pinnedContractsRoot, 'editor-layers.json'), 'utf8'));
const editingRules = rulesForBundleVersion(contracts, 5);
const point = (east, north) => [19.26 + east * 0.0001, 42.44 + north * 0.0001];

function featureOf(key, properties, geometry) {
  return {type: 'Feature', properties: {entityId: key, ...properties}, geometry};
}

const settlementOf = (properties = {}) =>
  featureOf('node/80', {kind: 'settlement', name: 'Town', place: 'town', source: 'OpenStreetMap', ...properties}, {
    type: 'Point',
    coordinates: point(-3, 8)
  });

const areaOf = (properties = {}) =>
  featureOf('way/81', {kind: 'settlement-area', settlementEntityId: 'node/80', ...properties}, {
    type: 'Polygon',
    coordinates: [[]]
  });

function contextFrom(entries) {
  return createBehaviorContext({
    session: null,
    rules: editingRules,
    bundleVersion: 5,
    levels: new Set(),
    entriesOf: filename => (filename === settlementsFile ? entries : [])
  });
}

function contextOf(features = [settlementOf(), areaOf()]) {
  return contextFrom(features.map(feature => ({key: feature.properties.entityId, feature})));
}

function sessionOf(features) {
  const entries = features.map(feature => ({key: feature.properties.entityId, feature}));
  return {
    baseEntries: filename => (filename === settlementsFile ? entries : []),
    workingEntries: filename => (filename === settlementsFile ? entries : [])
  };
}

const behavior = () => behaviorOf(settlementsFile, null, 5);

test('a version 5 area takes its name from the settlement it links, not from a stored copy', () => {
  const context = contextOf();
  const fields = behavior().sections(areaOf()).flatMap(({fields: names}) => names);
  assert.deepEqual(fields, ['kind', 'settlementEntityId']);
  assert.equal(behavior().title(areaOf(), context), 'Town');

  const areaWithoutSettlement = areaOf();
  assert.equal(behavior().title(areaWithoutSettlement, contextOf([areaWithoutSettlement])), 'Unnamed area');
});

test('an area card opens its settlement under the settlement name, not the area title', () => {
  const buttons = [];
  const previousDocument = globalThis.document;
  globalThis.document = {createElement: tagName => ({tagName, textContent: '', className: ''})};
  try {
    behavior().renderExtras({append: element => buttons.push(element)}, {
      typedFeature: () => areaOf(),
      context: contextOf()
    });
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].textContent, 'Open Town');
});

test('a drawn area stores only its kind and the link chosen from the same file', () => {
  const choices = [];
  drawArea({
    key: 'node/80',
    typedFeature: () => settlementOf(),
    context: {startNew: choice => choices.push(choice)}
  });
  assert.equal(choices.length, 1);
  assert.equal(choices[0].filename, settlementsFile);
  assert.deepEqual(choices[0].properties, {kind: 'settlement-area', settlementEntityId: 'node/80'});

  const localId = 'local:123e4567-e89b-42d3-a456-426614174000';
  assert.deepEqual(newFeatureFields(settlementsFile, localId, editingRules, {kind: 'settlement-area'}), {
    properties: {}
  });
  assert.deepEqual(newFeatureFields(settlementsFile, localId, editingRules, {kind: 'settlement'}), {
    properties: {source: editingRules.localPlaceSource}
  });
});

test('an area link names a settlement in this file, never another area', () => {
  const area = areaOf();
  assert.equal(behavior().problem({feature: area}, contextOf()), null);
  const toArea = behavior().problem(
    {feature: areaOf({settlementEntityId: 'way/81'})},
    contextOf([settlementOf(), area])
  );
  assert.match(toArea, /settlementEntityId must name a settlement/);
  const missing = behavior().problem({feature: areaOf({settlementEntityId: 'node/999'})}, contextOf());
  assert.match(missing, /settlementEntityId must name a settlement/);
});

test('settlement-only facts and retired fields cannot be stored on an area', () => {
  assert.match(
    behavior().problem({feature: areaOf({name: 'Town'})}, contextOf()),
    /name is not allowed for settlement-area/
  );
  assert.match(
    behavior().problem({feature: areaOf({source: 'OpenStreetMap'})}, contextOf()),
    /source is not allowed for settlement-area/
  );
  assert.match(
    behavior().problem({feature: settlementOf({municipality: 'West'})}, contextOf()),
    /municipality is retired/
  );
  assert.match(behavior().problem({feature: settlementOf({rank: 2})}, contextOf()), /rank is retired/);
});

test('deleting a settlement still named by an area is refused', () => {
  const {problem} = behavior().deletion({key: 'node/80', feature: settlementOf()}, contextOf());
  assert.match(problem, /still has 1 area/);
  assert.match(problem, /way\/81/);
  assert.equal(behavior().deletion({key: 'way/81', feature: areaOf()}, contextOf()).problem, undefined);
});

test('deleting one part of a split settlement leaves its area to the other part', () => {
  const firstPart = {key: 'way/80-a', feature: settlementOf({entityId: 'way/80'})};
  const secondPart = {key: 'way/80-b', feature: settlementOf({entityId: 'way/80'})};
  const area = {key: 'way/81', feature: areaOf({settlementEntityId: 'way/80'})};
  const context = contextFrom([firstPart, secondPart, area]);
  assert.equal(behavior().deletion(firstPart, context).problem, undefined);
  assert.equal(behavior().deletion(firstPart, context).message, 'Delete this settlement part?');

  const lastPartContext = contextFrom([secondPart, area]);
  assert.match(behavior().deletion(secondPart, lastPartContext).problem, /still has 1 area: way\/81/);
});

test('an imported second area for one settlement is refused', () => {
  const session = sessionOf([settlementOf(), areaOf()]);
  const problem = behavior().resultProblem(
    [{filename: settlementsFile, key: 'way/82', after: areaOf({entityId: 'way/82'})}],
    {...contextOf(), session}
  );
  assert.match(problem, /way\/81 and way\/82/);
  assert.match(problem, /at most one area per settlement/);
});

test('apply, delete and import judge the settlement file the step would leave', () => {
  const session = sessionOf([settlementOf(), areaOf()]);
  const dispute = behavior().resultProblem(
    [{filename: settlementsFile, key: 'node/80', after: null}],
    {...contextOf(), session}
  );
  assert.match(dispute, /settlementEntityId must name a settlement/);

  const removedLink = areaOf({settlementEntityId: undefined});
  delete removedLink.properties.settlementEntityId;
  const settled = behavior().resultProblem(
    [{filename: settlementsFile, key: 'way/81', after: removedLink}],
    {...contextOf(), session}
  );
  assert.match(settled, /settlementEntityId is required/);
});
