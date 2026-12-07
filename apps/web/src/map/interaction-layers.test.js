import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parse} from 'espree';
import {interactionLayerIds} from './interaction-layers.js';
import {findRuntimeModules} from '../../tools/runtime-modules.mjs';

function layerIdValue(layer, layerFactories) {
  if (layer?.type === 'CallExpression' && layer.callee.type === 'Identifier') {
    const factory = layerFactories.get(layer.callee.name);
    layer = factory?.body.body.find(statement => statement.type === 'ReturnStatement')?.argument;
  }
  if (layer?.type !== 'ObjectExpression') return undefined;
  const idProperty = layer.properties.find(property => property.type === 'Property' && !property.computed &&
    (property.key.name ?? property.key.value) === 'id');
  return idProperty?.value;
}

function collectLayerIds(node, moduleName, layerIds, layerFactories) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) collectLayerIds(child, moduleName, layerIds, layerFactories);
    return;
  }

  const isAddLayerCall = node.type === 'CallExpression' && node.callee.type === 'MemberExpression' &&
    (node.callee.property.name ?? node.callee.property.value) === 'addLayer';
  if (isAddLayerCall) {
    const id = layerIdValue(node.arguments[0], layerFactories);
    const isStringLiteral = id?.type === 'Literal' && typeof id.value === 'string';
    assert.ok(isStringLiteral, `${moduleName}: addLayer id must be a string literal`);
    assert.ok(interactionLayerIds.has(id.value), `${moduleName}: unapproved addLayer id ${id.value}`);
    layerIds.add(id.value);
  }

  for (const child of Object.values(node)) collectLayerIds(child, moduleName, layerIds, layerFactories);
}

test('every Web runtime layer is an approved interaction overlay', async () => {
  const ids = new Set();
  const runtimeDirectory = new URL('../', import.meta.url);
  for (const moduleName of findRuntimeModules()) {
    const source = await readFile(new URL(moduleName, runtimeDirectory), 'utf8');
    const syntaxTree = parse(source, {ecmaVersion: 'latest', sourceType: 'module'});
    const layerFactories = new Map(syntaxTree.body
      .filter(statement => statement.type === 'FunctionDeclaration')
      .map(statement => [statement.id.name, statement]));
    collectLayerIds(syntaxTree, moduleName, ids, layerFactories);
  }
  assert.deepEqual([...ids].sort(), [...interactionLayerIds].sort());
});
