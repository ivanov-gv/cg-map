import test from 'node:test';
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {canonicalEditingRules} from './editing-rules.js';
import {sourceFiles} from '../source-data/source-bundle.js';
import {pinnedContractsRoot} from '../../tests/pinned-contracts.mjs';
import {readEditingRules} from '../../tools/data-client/pinned-editing-rules.mjs';

const artifactDirectory = fileURLToPath(new URL('../../../../dist/editor/', import.meta.url));
const manifestPath = path.join(artifactDirectory, 'data/editor-bundle/manifest.json');
const editingRulesPath = path.join(artifactDirectory, 'data/editing-rules.json');
const contractsPath = path.join(pinnedContractsRoot, 'editor-layers.json');

const readJSON = filename => JSON.parse(fileSystem.readFileSync(filename, 'utf8'));

const retiredDerivedFiles = [
  'building-labels.geojson',
  'building-entrances.geojson',
  'road-nodes.geojson',
  'turn-restrictions.json',
  'water.geojson',
  'land.geojson',
  'transport-stops.geojson'
];

// Whether a fact is required may be stricter than in the pinned rules; the next test says where.
const withoutRequirement = ({required: _required, requiredForKinds: _requiredForKinds, ...propertyRule}) => propertyRule;

// The facts whose requirement differs between two sets of rules, as {'file name': [required, kinds]}.
function changedRequirements(rules, pinnedLayers) {
  const requirementOf = ({required = false, requiredForKinds = []}) => [required, requiredForKinds];
  const facts = Object.entries(rules.layers).flatMap(([filename, {properties}]) =>
    Object.entries(properties).map(([name, propertyRule]) => ({
      fact: `${filename} ${name}`,
      requirement: requirementOf(propertyRule),
      pinnedRequirement: requirementOf(pinnedLayers[filename].properties[name])
    }))
  );
  const changed = facts.filter(({requirement, pinnedRequirement}) => !isDeepStrictEqual(requirement, pinnedRequirement));
  return Object.fromEntries(changed.map(({fact, requirement}) => [fact, requirement]));
}

test('canonical editing rules project the pinned rules onto every file in the bundle', () => {
  const manifest = readJSON(manifestPath);
  const contracts = readJSON(contractsPath);
  const rules = readEditingRules(manifest, pinnedContractsRoot);
  const pinnedBundleRules = contracts.bundleRules['6'].layers;
  const generatedRules = readJSON(editingRulesPath);
  const filenames = manifest.layers.map(layer => layer.filename);

  assert.equal(manifest.version, 6);
  assert.deepEqual([...filenames].sort(), [...sourceFiles].sort());
  for (const filename of filenames) {
    const rule = rules.layers[filename];
    const pinnedRule = pinnedBundleRules[filename];
    assert.ok(rule, `${filename} must have editing rules`);
    assert.ok(Array.isArray(rule.operations), `${filename} must declare operations`);
    assert.ok(Array.isArray(rule.geometries), `${filename} must declare geometries`);
    assert.ok(Array.isArray(rule.editableKinds), `${filename} must declare editable kinds`);
    assert.deepEqual(rule.operations, pinnedRule.operations, `${filename} operations must come from pinned contracts`);
    assert.deepEqual(rule.geometries, pinnedRule.geometries, `${filename} geometries must come from pinned contracts`);
    assert.deepEqual(
      rule.geometriesForKinds,
      pinnedRule.geometriesForKinds,
      `${filename} kind geometries must come from pinned contracts`
    );
    assert.deepEqual(rule.limitedKinds, pinnedRule.limitedKinds, `${filename} kind limits must come from pinned contracts`);
    assert.deepEqual(Object.keys(rule.properties), Object.keys(pinnedRule.properties), `${filename} lists the pinned facts`);
    for (const [name, propertyRule] of Object.entries(rule.properties)) {
      assert.deepEqual(
        withoutRequirement(propertyRule),
        withoutRequirement(pinnedRule.properties[name]),
        `${filename} ${name} must come from pinned contracts`
      );
    }
    assert.deepEqual(rule.records, pinnedRule.records, `${filename} records must come from pinned contracts`);
  }
  const roadsKinds = Object.keys(pinnedBundleRules['roads.geojson'].geometriesForKinds);
  assert.deepEqual(rules.layers['administrative.geojson'].editableKinds, ['country', 'municipality']);
  assert.deepEqual(
    rules.layers['green-areas.geojson'].editableKinds,
    pinnedBundleRules['green-areas.geojson'].editableKinds
  );
  assert.deepEqual(rules.layers['places.geojson'].editableKinds, ['place']);
  assert.deepEqual(rules.layers['roads.geojson'].editableKinds, roadsKinds);
  assert.deepEqual(rules.layers['transit-routes.json'].editableKinds, ['line', 'direction', 'variant']);
  assert.deepEqual(generatedRules, rules);
  for (const filename of retiredDerivedFiles) assert.equal(Object.hasOwn(rules.layers, filename), false);
});

test('a fact that the schema of its file requires is required, although the pinned rules do not say so', () => {
  const rules = readEditingRules(readJSON(manifestPath), pinnedContractsRoot);
  assert.deepEqual(changedRequirements(rules, readJSON(contractsPath).bundleRules['6'].layers), {
    'administrative.geojson kind': [true, []],
    'administrative.geojson name': [false, ['country', 'municipality']],
    'administrative.geojson ISO3166-2': [false, ['municipality']],
    'administrative.geojson labelPoint': [false, ['municipality']],
    'bridges.geojson kind': [true, []],
    'bridges.geojson method': [true, []],
    'canyon-rims.geojson kind': [true, []],
    'canyon-rims.geojson method': [true, []],
    'railways.geojson kind': [true, []],
    'settlements.geojson kind': [true, []]
  });
});

test('canonical editing rules refuse a file without a pinned schema', () => {
  const manifest = readJSON(manifestPath);
  assert.throws(() => canonicalEditingRules(manifest, readJSON(contractsPath), {}), /no schema of/);
});

test('canonical editing rules refuse manifests with a missing bundle file', () => {
  const manifest = readJSON(manifestPath);
  const contracts = readJSON(contractsPath);
  assert.throws(() => canonicalEditingRules({...manifest, layers: manifest.layers.slice(1)}, contracts), /exactly the 12/);
});
