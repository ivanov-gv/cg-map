import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {interactionLayerIds} from './interaction-layers.js';

const runtimeModules = [
  '../location/position.js',
  '../routing/route-planner.js',
  '../search/search-highlights.js',
  '../selection/route-points.js',
  '../transport/transport.js'
];

function layerIds(source) {
  return [...source.matchAll(/\bid:\s*'([^']+)'/g)].map(match => match[1]);
}

test('Web runtime layers are all approved interaction overlays', async () => {
  const ids = new Set();
  for (const module of runtimeModules) {
    const source = await readFile(new URL(module, import.meta.url), 'utf8');
    for (const id of layerIds(source)) ids.add(id);
  }
  assert.deepEqual([...ids].sort(), [...interactionLayerIds].sort());
});
