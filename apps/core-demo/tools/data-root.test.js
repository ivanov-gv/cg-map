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

test('builds select the data pin by default', t => {
  preserveEnvironment(t);
  assert.equal(resolveDataRoot(), pinnedDataRoot);
});

test('an explicit root selects a candidate data package', t => {
  preserveEnvironment(t);
  const candidateRoot = path.join('/tmp', 'map-data-candidate');
  process.env.MAP_DATA_ROOT = candidateRoot;
  assert.equal(resolveDataRoot(), candidateRoot);
});

test('an empty data root is a configuration error', t => {
  preserveEnvironment(t);
  process.env.MAP_DATA_ROOT = '';
  assert.throws(() => resolveDataRoot(), /MAP_DATA_ROOT is set but empty/);
});
