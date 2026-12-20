import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {URL} from 'node:url';

test('vendored PMTiles build matches its pinned package IIFE', async () => {
  const [vendorBuild, packageBuild] = await Promise.all([
    readFile(new URL('../assets/vendor/pmtiles.js', import.meta.url)),
    readFile(new URL('../node_modules/pmtiles/dist/pmtiles.js', import.meta.url))
  ]);
  assert.ok(vendorBuild.equals(packageBuild), 'vendored PMTiles build must match the pinned package');
});