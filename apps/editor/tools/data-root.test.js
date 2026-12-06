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

test('editor builds resolve the pinned data root and callers can override it', t => {
  preserveEnvironment(t);
  assert.equal(resolveDataRoot(), pinnedDataRoot);
  process.env.MAP_DATA_ROOT = '/candidate/data';
  assert.equal(resolveDataRoot(), '/candidate/data');
});

test('an empty data root is a configuration error', t => {
  preserveEnvironment(t);
  process.env.MAP_DATA_ROOT = '';
  assert.throws(() => resolveDataRoot(), /MAP_DATA_ROOT is set but empty/);
});

test('a release build refuses data outside the app pin', t => {
  preserveEnvironment(t);
  process.env.MAP_DATA_ROOT = path.resolve('temporary-map-data');
  assert.throws(() => resolveDataRoot({release: true}), /release build must bundle the pinned/);
});
