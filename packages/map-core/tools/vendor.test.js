import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import test from 'node:test';
import {URL} from 'node:url';

const require = createRequire(import.meta.url);
const maplibrePackageDirectory = dirname(require.resolve('maplibre-gl/package.json'));

async function assertVendoredMapLibreAssetMatches(vendorFilename, packageFilename) {
  const [vendoredAsset, packageAsset] = await Promise.all([
    readFile(new URL(`../assets/vendor/${vendorFilename}`, import.meta.url)),
    readFile(join(maplibrePackageDirectory, packageFilename))
  ]);
  assert.ok(vendoredAsset.equals(packageAsset), `vendored ${vendorFilename} must match the pinned MapLibre package`);
}

test('vendored PMTiles build matches its pinned package IIFE', async () => {
  const packageJsonPath = require.resolve('pmtiles/package.json');
  const packageDirectory = dirname(packageJsonPath);
  const [vendorBuild, packageBuild] = await Promise.all([
    readFile(new URL('../assets/vendor/pmtiles.js', import.meta.url)),
    readFile(join(packageDirectory, 'dist/pmtiles.js'))
  ]);
  assert.ok(vendorBuild.equals(packageBuild), 'vendored PMTiles build must match the pinned package');
});

test('vendored MapLibre module matches its pinned package', () =>
  assertVendoredMapLibreAssetMatches('maplibre-gl.mjs', 'dist/maplibre-gl.mjs'));

test('vendored MapLibre worker matches its pinned package', () =>
  assertVendoredMapLibreAssetMatches('maplibre-gl-worker.mjs', 'dist/maplibre-gl-worker.mjs'));

test('MapLibre Map exposes the missing-image resolver API', async () => {
  const {Map: MapLibreMap} = await import('../assets/vendor/maplibre-gl.mjs');
  assert.equal(typeof MapLibreMap.prototype.setMissingStyleImageResolver, 'function');
});

test('vendored MapLibre stylesheet matches its pinned package', () =>
  assertVendoredMapLibreAssetMatches('maplibre-gl.css', 'dist/maplibre-gl.css'));

test('vendored MapLibre license matches its pinned package', () =>
  assertVendoredMapLibreAssetMatches('LICENSE.txt', 'LICENSE.txt'));

test('MapLibre global module exposes the ESM module exports', async () => {
  const previousMapLibre = globalThis.maplibregl;
  delete globalThis.maplibregl;
  try {
    const globalModuleURL = new URL('../assets/vendor/maplibre-gl-global.mjs', import.meta.url);
    globalModuleURL.searchParams.set('test', String(Date.now()));
    await import(globalModuleURL.href);
    const maplibreModule = await import('../assets/vendor/maplibre-gl.mjs');
    const globalMapLibre = globalThis.maplibregl;
    assert.notEqual(globalMapLibre, maplibreModule);
    assert.equal(Object.getPrototypeOf(globalMapLibre), Object.prototype);
    assert.deepEqual(Object.keys(globalMapLibre).sort(), Object.keys(maplibreModule).sort());
    for (const [exportName, exportValue] of Object.entries(maplibreModule))
      assert.equal(globalMapLibre[exportName], exportValue, exportName);

    const originalMap = globalMapLibre.Map;
    const replacementMap = () => {};
    try {
      globalMapLibre.Map = replacementMap;
      assert.equal(globalMapLibre.Map, replacementMap);
    } finally {
      globalMapLibre.Map = originalMap;
    }
  } finally {
    if (previousMapLibre === undefined) delete globalThis.maplibregl;
    else globalThis.maplibregl = previousMapLibre;
  }
});