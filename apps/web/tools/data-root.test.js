import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {resolveDataRoot} from './data-root.mjs';
import {pinnedDataRoot} from '../tests/pinned-data.mjs';

function preserveEnvironment(t) {
  const previous = process.env.MAP_DATA_ROOT;
  t.after(() => {
    if (previous === undefined) delete process.env.MAP_DATA_ROOT;
    else process.env.MAP_DATA_ROOT = previous;
  });
  delete process.env.MAP_DATA_ROOT;
}

test('all builds select this app’s pinned data', t => {
  preserveEnvironment(t);
  assert.equal(resolveDataRoot(), pinnedDataRoot);
});

test('a data override selects its requested root', t => {
  preserveEnvironment(t);
  const overriddenRoot = path.resolve('temporary-map-data');
  process.env.MAP_DATA_ROOT = overriddenRoot;
  assert.equal(resolveDataRoot(), overriddenRoot);
});

test('a release build refuses data outside this app’s pin', t => {
  preserveEnvironment(t);
  process.env.MAP_DATA_ROOT = path.resolve('temporary-map-data');
  assert.throws(() => resolveDataRoot({release: true}), /release build must bundle the pinned/);
});
