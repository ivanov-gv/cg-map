import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {bundleVersion, decodeSource, sourceFiles, validateBundleManifest} from './source-bundle.js';

const collection = {type: 'FeatureCollection', features: []};
const bytes = new TextEncoder().encode(JSON.stringify(collection));
const sha256 = createHash('sha256').update(bytes).digest('hex');
const metadata = filename => ({filename, sha256, bytes: bytes.length, featureCount: 0});
const manifest = (filenames = sourceFiles, version = bundleVersion) => ({version, layers: filenames.map(metadata)});

test('the bundle has one file for each canonical source', () => {
  assert.equal(bundleVersion, 6);
  assert.deepEqual(sourceFiles, [
    'administrative.geojson',
    'bridges.geojson',
    'buildings.geojson',
    'canyon-rims.geojson',
    'green-areas.geojson',
    'places.geojson',
    'railways.geojson',
    'relief.geojson',
    'roads.geojson',
    'settlements.geojson',
    'surface.geojson',
    'transit-routes.json'
  ]);
  assert.equal(validateBundleManifest(manifest()).layers.length, 12);
});

test('a manifest with a missing, repeated or retired file is refused', () => {
  const [first, ...others] = sourceFiles;
  for (const missing of ['surface.geojson', 'settlements.geojson']) {
    const rest = sourceFiles.filter(filename => filename !== missing);
    assert.throws(() => validateBundleManifest(manifest(rest)), /exactly the 12/);
  }
  assert.throws(() => validateBundleManifest(manifest([first, first, ...others.slice(1)])), /exactly the 12/);
  for (const retired of ['building-entrances.geojson', 'transport-stops.geojson']) {
    assert.throws(() => validateBundleManifest(manifest([...sourceFiles, retired])), /exactly the 12/);
  }
});

test('a manifest of another version or with broken metadata is refused', () => {
  for (const version of [1, 2, 3, 4, 5, 7]) {
    assert.throws(() => validateBundleManifest(manifest(sourceFiles, version)), /Unsupported source bundle/);
  }
  const withInvalidHash = manifest();
  withInvalidHash.layers[0].sha256 = 'bad';
  assert.throws(() => validateBundleManifest(withInvalidHash), /Invalid source metadata/);
});

test('source decoding binds bytes, digest, feature count and collection type', async () => {
  assert.deepEqual(await decodeSource(bytes, metadata('places.geojson')), collection);
  await assert.rejects(
    decodeSource(new TextEncoder().encode('changed'), metadata('places.geojson')),
    /integrity mismatch/
  );
  await assert.rejects(
    decodeSource(bytes, {...metadata('places.geojson'), featureCount: 1}),
    /Invalid source collection/
  );
  await assert.rejects(
    decodeSource(bytes, {...metadata('places.geojson'), bytes: bytes.length + 1}),
    /integrity mismatch/
  );
});

test('source decoding explains that hashing needs a secure context', async testContext => {
  const secureCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  testContext.after(() => Object.defineProperty(globalThis, 'crypto', secureCrypto));
  Object.defineProperty(globalThis, 'crypto', {value: {}, configurable: true});
  await assert.rejects(decodeSource(bytes, metadata('places.geojson')), /needs HTTPS or localhost/);
});

test('decoding preserves unknown properties and original upstream identities', async () => {
  const feature = {
    type: 'Feature',
    id: 'upstream:42',
    properties: {name: 'Source', custom: {license: 'preserved'}},
    geometry: {type: 'Point', coordinates: [19.2, 42.4]}
  };
  const original = {type: 'FeatureCollection', features: [feature]};
  const sourceBytes = new TextEncoder().encode(JSON.stringify(original));
  const sourceMetadata = {
    filename: 'places.geojson',
    bytes: sourceBytes.length,
    featureCount: 1,
    sha256: createHash('sha256').update(sourceBytes).digest('hex')
  };
  assert.deepEqual(await decodeSource(sourceBytes, sourceMetadata), original);
});
