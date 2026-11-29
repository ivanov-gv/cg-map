import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {pinnedContractsRoot} from '../../../tests/pinned-contracts.mjs';
import {behaviorOf, newFeatureFields} from './layer-behaviors.js';
import {rulesForBundleVersion} from './layer-rules.js';
import {registerVersion5Behaviors} from './version5-behaviors.js';

registerVersion5Behaviors();

const stopsFile = 'transport-stops.geojson';
const contracts = JSON.parse(readFileSync(path.join(pinnedContractsRoot, 'editor-layers.json'), 'utf8'));
const editingRules = rulesForBundleVersion(contracts, 5);
const localId = 'local:123e4567-e89b-42d3-a456-426614174000';

const stopOf = (properties = {}, key = 'epodgorica:1') => ({
  type: 'Feature',
  properties: {entityId: key, name: 'West stop', stopId: localId, ...properties},
  geometry: {type: 'Point', coordinates: [19.25, 42.44]}
});

function sessionOf(features) {
  const entries = features.map(feature => ({key: feature.properties.entityId, feature}));
  return {
    baseEntries: filename => (filename === stopsFile ? entries : []),
    workingEntries: filename => (filename === stopsFile ? entries : [])
  };
}

const behavior = () => behaviorOf(stopsFile, null, 5);
const context = () => ({rules: editingRules, levels: new Set(), bundleVersion: 5, session: sessionOf([stopOf()])});

test('a version 5 stop keeps only its name and local stop ID', () => {
  assert.deepEqual(behavior().sections(stopOf()).flatMap(({fields}) => fields), ['name', 'name:en', 'stopId']);
  assert.deepEqual(newFeatureFields(stopsFile, localId, editingRules), {properties: {stopId: localId}});
  const stop = stopOf();
  assert.equal(behavior().problem({feature: stop}, context()), null);
  assert.equal(stop.id, undefined);
});

test('lines and the road side are not written to a stop', () => {
  assert.match(behavior().problem({feature: stopOf({lines: ['6']})}, context()), /lines is retired/);
  assert.match(behavior().problem({feature: stopOf({side: 'right'})}, context()), /side is retired/);
  const imported = behavior().resultProblem(
    [{filename: stopsFile, key: 'epodgorica:1', after: stopOf({side: 'right'})}],
    context()
  );
  assert.match(imported, /epodgorica:1: side is retired/);
});

test('a released feature-level id is not carried into a version 5 stop', () => {
  const stop = {...stopOf(), id: 123};
  assert.match(behavior().problem({feature: stop}, context()), /id is retired/);
  const imported = behavior().resultProblem(
    [{filename: stopsFile, key: 'epodgorica:1', after: stop}],
    context()
  );
  assert.match(imported, /epodgorica:1: id is retired/);
});

test('an imported file cannot give two stops the same stopId', () => {
  const session = sessionOf([stopOf({stopId: '42'})]);
  const problem = behavior().resultProblem(
    [{filename: stopsFile, key: 'epodgorica:2', after: stopOf({stopId: '42'}, 'epodgorica:2')}],
    {...context(), session}
  );
  assert.match(problem, /epodgorica:1 and epodgorica:2/);
  assert.match(problem, /unique stopId/);
});

test('the active rules require a name and bound the stop ID', () => {
  assert.match(behavior().problem({feature: stopOf({name: ''})}, context()), /name must be nonempty text/);
  const withoutId = stopOf();
  delete withoutId.properties.stopId;
  assert.match(behavior().problem({feature: withoutId}, context()), /stopId is required/);
  assert.match(behavior().problem({feature: stopOf({stopId: 'x'.repeat(65)})}, context()), /stopId is too long/);
});
