import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import test from 'node:test';
import {URL} from 'node:url';

// Keep the package pin and the vendored bundle in sync.
test('vendored PMTiles build matches its pinned package IIFE', async () => {
  const packageJsonPath = createRequire(import.meta.url).resolve('pmtiles/package.json');
  const packageDirectory = dirname(packageJsonPath);
  const [vendorBuild, packageBuild] = await Promise.all([
    readFile(new URL('../assets/vendor/pmtiles.js', import.meta.url)),
    readFile(join(packageDirectory, 'dist/pmtiles.js'))
  ]);
  assert.ok(vendorBuild.equals(packageBuild), 'vendored PMTiles build must match the pinned package');
});