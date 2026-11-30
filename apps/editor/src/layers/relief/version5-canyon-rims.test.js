import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {pinnedContractsRoot} from '../../../tests/pinned-contracts.mjs';
import {behaviorOf, createBehaviorContext, drawChoicesOf} from '../shared/layer-behaviors.js';
import {rulesForBundleVersion} from '../shared/layer-rules.js';
import {registerVersion5Behaviors} from '../shared/version5-behaviors.js';

registerVersion5Behaviors();

const rimFile = 'canyon-rims.geojson';
const surfaceFile = 'surface.geojson';
const contracts = JSON.parse(readFileSync(path.join(pinnedContractsRoot, 'editor-layers.json'), 'utf8'));
const editingRules = rulesForBundleVersion(contracts, 5);
const riverKinds = editingRules.layers[surfaceFile].properties.riverEntityId.referenceKinds.line;
const point = (east, north) => [19.26 + east * 0.0001, 42.44 + north * 0.0001];

function entry(key, kind, geometry) {
  const feature = {type: 'Feature', properties: {entityId: key, kind}, geometry};
  return {key, feature};
}

const waterway = (key, kind) => entry(key, kind, {type: 'LineString', coordinates: [point(0, 0), point(1, 1)]});
const rimOf = (properties = {}) => ({
  type: 'Feature',
  properties: {entityId: 'derived:rim-1', height: 5, width: 2, bank: 'left', riverEntityId: 'way/61', ...properties},
  geometry: {type: 'LineString', coordinates: [point(0, 0), point(1, 0)]}
});

function contextOf(surface = []) {
  return createBehaviorContext({
    rules: editingRules,
    bundleVersion: 5,
    levels: new Set(),
    entriesOf: filename => (filename === surfaceFile ? surface : [])
  });
}

function sessionOf({surface = [], rims = []} = {}) {
  const byFile = new Map([[surfaceFile, surface], [rimFile, rims]]);
  return {
    baseEntries: filename => byFile.get(filename) ?? [],
    workingEntries: filename => byFile.get(filename) ?? []
  };
}

const behavior = () => behaviorOf(rimFile, null, 5);
const riverEntry = () => waterway('way/61', riverKinds[0]);

test('a rim stores only its own facts and is offered as a drawing choice', () => {
  assert.deepEqual(behavior().sections(rimOf()).flatMap(({fields}) => fields), [
    'height', 'width', 'bank', 'riverEntityId'
  ]);
  const choices = drawChoicesOf({id: 'relief', files: ['relief.geojson', rimFile]}, editingRules);
  assert.ok(choices.some(({filename, shape}) => filename === rimFile && shape === 'LineString'));
});

test('a rim names a contract-approved waterway in the surface file', () => {
  const surface = [riverEntry()];
  assert.equal(behavior().problem({feature: rimOf()}, contextOf(surface)), null);
  assert.match(
    behavior().problem({feature: rimOf({riverEntityId: 'way/999'})}, contextOf(surface)),
    /riverEntityId must name a waterway in surface.geojson/
  );
  const lake = entry('way/60', 'lake', {type: 'Polygon', coordinates: [[]]});
  assert.match(
    behavior().problem({feature: rimOf({riverEntityId: 'way/60'})}, contextOf([lake])),
    /riverEntityId must name a waterway/
  );
  for (const [index, kind] of riverKinds.entries()) {
    const key = `way/${index + 1}`;
    assert.equal(
      behavior().problem({feature: rimOf({riverEntityId: key})}, contextOf([waterway(key, kind)])),
      null
    );
  }
});

test('a copied river name or derived length cannot be stored on a rim', () => {
  for (const properties of [
    {name: 'Creek'},
    {'name:en': 'Creek'},
    {'name:sr-Latn': 'Creek'},
    {river: 'Creek'},
    {riverName: 'Creek'},
    {lengthMetres: 20}
  ]) {
    assert.match(
      behavior().problem({feature: rimOf(properties)}, contextOf([riverEntry()])),
      /is retired|is not allowed/
    );
  }
  assert.match(behavior().problem({feature: rimOf({height: 2601})}, contextOf([riverEntry()])), /height is above 2600/);
});

test('deleting the waterway a rim names is refused by the whole-step check', () => {
  const surface = [riverEntry()];
  const rims = [{key: 'derived:rim-1', feature: rimOf()}];
  const session = sessionOf({surface, rims});
  const problem = behavior().resultProblem(
    [{filename: surfaceFile, key: 'way/61', after: null}],
    {...contextOf(surface), session}
  );
  assert.match(problem, /riverEntityId must name a waterway/);
});
