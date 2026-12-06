import test from 'node:test';
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import {fileURLToPath} from 'node:url';
import {availableLayers, editorLayers} from '../src/layers/shared/editor-layers.js';
import {canonicalEditableFilenames, canonicalEditingRules} from '../src/data-client/editing-rules.js';
import {bridgeBehaviors} from '../src/layers/roads/layer-bridges.js';
import {drawChoicesOf} from '../src/layers/shared/layer-behaviors.js';
import {kindLabel, objectName} from '../src/layers/shared/object-names.js';
import {railwayBehaviors} from '../src/layers/transport/layer-railways.js';

const pinnedContractsPath = fileURLToPath(new URL(import.meta.resolve('@ivanov-gv/map-contracts/editor-layers.json')));
const pinnedContracts = JSON.parse(fileSystem.readFileSync(pinnedContractsPath));
const rules = canonicalEditingRules(
  {version: 6, layers: canonicalEditableFilenames.map(filename => ({filename}))},
  pinnedContracts
);
const layerOf = id => editorLayers.find(layer => layer.id === id);

test('the layer picker lists one layer for every canonical file', () => {
  const available = availableLayers(canonicalEditableFilenames);
  assert.equal(available.length, 13);
  assert.deepEqual(available.flatMap(({files}) => files).sort(), [...canonicalEditableFilenames].sort());
  assert.ok(available.every(({files}) => files.length === 1));
});

test('bridges and railways each have their own canonical layer', () => {
  assert.deepEqual(layerOf('bridges').files, ['bridges.geojson']);
  assert.equal(layerOf('railways').group, 'Transport');
  assert.deepEqual(layerOf('railways').files, ['railways.geojson']);
});

test('a new bridge or railway states only kinds and origins the rules allow', () => {
  const choices = [
    ...drawChoicesOf(layerOf('bridges'), rules),
    ...drawChoicesOf(layerOf('railways'), rules)
  ].filter(({filename}) => ['bridges.geojson', 'railways.geojson'].includes(filename));
  assert.deepEqual(choices.map(({label}) => label), [
    'Draw bridge',
    'Add station',
    'Add halt',
    'Draw rail',
    'Draw disused rail',
    'Draw platform'
  ]);
  for (const choice of choices) {
    const rule = rules.layers[choice.filename];
    assert.ok(rule.operations.includes('add'));
    assert.ok(rule.geometries.includes(choice.shape));
    assert.ok(rule.properties.kind.enum.includes(choice.properties.kind));
    for (const [name, value] of Object.entries(choice.properties)) {
      const propertyRule = rule.properties[name];
      assert.ok(propertyRule, `${choice.filename} ${name} must be an editable fact`);
      assert.ok(propertyRule.requiredOnAdd || propertyRule.addOnly, `${choice.filename} ${name} must be allowed on add`);
      if (propertyRule.enum) assert.ok(propertyRule.enum.includes(value));
    }
  }
});

test('bridge and railway objects get names that say what they are', () => {
  assert.equal(kindLabel('bridges.geojson'), 'Bridge');
  assert.equal(kindLabel('railways.geojson'), 'Railway');
  assert.equal(objectName({properties: {name: 'Most'}}, 'bridges.geojson'), 'Most');
  assert.equal(bridgeBehaviors['bridges.geojson'].title({properties: {kind: 'bridge'}}), 'Bridge');
  assert.equal(railwayBehaviors['railways.geojson'].title({properties: {kind: 'station'}}), 'Station');
});
