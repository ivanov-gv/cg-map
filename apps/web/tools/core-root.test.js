import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {importCoreModule, resolveCoreRoot} from './core-root.mjs';
import {pinnedCoreRoot} from '../tests/pinned-core.mjs';

function preserveEnvironment(t) {
  const previous = process.env.MAP_CORE_ROOT;
  t.after(() => {
    if (previous === undefined) delete process.env.MAP_CORE_ROOT;
    else process.env.MAP_CORE_ROOT = previous;
  });
  delete process.env.MAP_CORE_ROOT;
}

test('non-release builds select this app’s pinned core', t => {
  preserveEnvironment(t);
  assert.equal(resolveCoreRoot(), pinnedCoreRoot);
});

test('a core override selects its requested root', t => {
  preserveEnvironment(t);
  const overriddenRoot = path.resolve('temporary-map-core');
  process.env.MAP_CORE_ROOT = overriddenRoot;
  assert.equal(resolveCoreRoot(), overriddenRoot);
});

test('release builds bundle exactly the pinned core', async t => {
  preserveEnvironment(t);
  process.env.MAP_CORE_ROOT = pinnedCoreRoot;
  const {copyMapCore} = await importCoreModule('tools/assemble.mjs', resolveCoreRoot({release: true}));
  assert.equal(typeof copyMapCore, 'function');
});

test('a release build refuses any other core root', t => {
  preserveEnvironment(t);
  process.env.MAP_CORE_ROOT = path.resolve('temporary-map-core');
  assert.throws(() => resolveCoreRoot({release: true}), /release build must bundle the pinned/);
});
