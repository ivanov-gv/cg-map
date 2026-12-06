import test from 'node:test';
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {canonicalEditingRules, canonicalEditableFilenames} from './editing-rules.js';

const artifactDirectory = fileURLToPath(new URL('../../../../dist/editor/', import.meta.url));
const manifestPath = path.join(artifactDirectory, 'data/editor-bundle/manifest.json');
const editingRulesPath = path.join(artifactDirectory, 'data/editing-rules.json');
const contractsPath = fileURLToPath(new URL(import.meta.resolve('@ivanov-gv/map-contracts/editor-layers.json')));

const readJSON = filename => JSON.parse(fileSystem.readFileSync(filename, 'utf8'));

const retiredDerivedFiles = [
  'building-labels.geojson',
  'building-entrances.geojson',
  'road-nodes.geojson',
  'turn-restrictions.json',
  'water.geojson',
  'land.geojson'
];

test('canonical editing rules project the pinned rules onto every file in the bundle', () => {
  const manifest = readJSON(manifestPath);
  const contracts = readJSON(contractsPath);
  const rules = canonicalEditingRules(manifest, contracts);
  const pinnedBundleRules = contracts.bundleRules['6'].layers;
  const generatedRules = readJSON(editingRulesPath);
  const filenames = manifest.layers.map(layer => layer.filename);

  assert.equal(manifest.version, 6);
  assert.deepEqual([...filenames].sort(), [...canonicalEditableFilenames].sort());
  for (const filename of filenames) {
    const rule = rules.layers[filename];
    const pinnedRule = pinnedBundleRules[filename];
    assert.ok(rule, `${filename} must have editing rules`);
    assert.ok(Array.isArray(rule.operations), `${filename} must declare operations`);
    assert.ok(Array.isArray(rule.geometries), `${filename} must declare geometries`);
    assert.equal(rule.stableIdField, 'entityId', `${filename} must name the stable id field`);
    assert.ok(Array.isArray(rule.editableKinds), `${filename} must declare editable kinds`);
    assert.deepEqual(rule.operations, pinnedRule.operations, `${filename} operations must come from pinned contracts`);
    assert.deepEqual(rule.geometries, pinnedRule.geometries, `${filename} geometries must come from pinned contracts`);
    assert.deepEqual(
      rule.geometriesForKinds,
      pinnedRule.geometriesForKinds,
      `${filename} kind geometries must come from pinned contracts`
    );
    assert.deepEqual(rule.limitedKinds, pinnedRule.limitedKinds, `${filename} kind limits must come from pinned contracts`);
    assert.deepEqual(rule.properties, pinnedRule.properties, `${filename} facts must come from pinned contracts`);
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
  assert.deepEqual(rules.layers['transport-stops.geojson'].editableKinds, []);
  assert.deepEqual(generatedRules, rules);
  for (const filename of retiredDerivedFiles) assert.equal(Object.hasOwn(rules.layers, filename), false);
});

test('canonical editing rules refuse manifests with a missing bundle file', () => {
  const manifest = readJSON(manifestPath);
  const contracts = readJSON(contractsPath);
  assert.throws(() => canonicalEditingRules({...manifest, layers: manifest.layers.slice(1)}, contracts), /exactly the 13/);
});
