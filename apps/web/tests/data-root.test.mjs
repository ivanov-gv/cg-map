import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {resolveDataRoot} from '../tools/data-root.mjs';
import {pinnedDataRoot} from './pinned-data.mjs';

function preserveDataRootEnvironment(testContext) {
  const previous = process.env.MAP_DATA_ROOT;
  testContext.after(() => {
    if (previous === undefined) delete process.env.MAP_DATA_ROOT;
    else process.env.MAP_DATA_ROOT = previous;
  });
  delete process.env.MAP_DATA_ROOT;
}

test('all builds select this app’s pinned data', testContext => {
  preserveDataRootEnvironment(testContext);
  assert.equal(resolveDataRoot(), pinnedDataRoot);
});

test('a data override selects its requested root', testContext => {
  preserveDataRootEnvironment(testContext);
  const overriddenRoot = path.resolve('temporary-map-data');
  process.env.MAP_DATA_ROOT = overriddenRoot;
  assert.equal(resolveDataRoot(), overriddenRoot);
});

test('a release build refuses data outside this app’s pin', testContext => {
  preserveDataRootEnvironment(testContext);
  process.env.MAP_DATA_ROOT = path.resolve('temporary-map-data');
  assert.throws(() => resolveDataRoot({release: true}), /release build must bundle the pinned/);
});
