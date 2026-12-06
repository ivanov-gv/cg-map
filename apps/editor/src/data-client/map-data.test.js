import test from 'node:test';
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import {fileURLToPath, pathToFileURL} from 'node:url';
import path from 'node:path';
import {createMapDataClient} from './map-data.js';

const artifactDirectory = fileURLToPath(new URL('../../../../dist/editor/', import.meta.url));
const artifactURL = pathToFileURL(`${artifactDirectory}${path.sep}`).href;

// Reads the artifact made from the exact pinned packages, without a browser or network server.
function artifactRequest(url) {
  const pathname = fileURLToPath(url);
  if (!fileSystem.existsSync(pathname)) return {ok: false, status: 404};
  return {
    ok: true,
    status: 200,
    json: async () => JSON.parse(fileSystem.readFileSync(pathname, 'utf8')),
    arrayBuffer: async () => fileSystem.readFileSync(pathname)
  };
}

test('the data client resolves the pinned canonical catalog and its map assets', async () => {
  const client = createMapDataClient({baseURL: artifactURL, request: artifactRequest});
  const catalog = await client.loadCatalog();
  const entity = catalog.entities.find(candidate => candidate.facts?.name || candidate.parts?.['0']?.facts?.name);
  assert.ok(entity, 'the pinned catalog must have a named entity');

  const resolved = await client.resolveEntity(entity.entityId);
  const assets = await client.mapAssets();
  const config = await client.visibilityConfig();

  assert.equal(resolved.entityId, entity.entityId);
  assert.match(assets.archiveURL, /data\/montenegro-[a-f0-9]{16}\.pmtiles$/);
  assert.equal(assets.catalogURL, new URL('data/map-catalog.json', artifactURL).href);
  assert.ok(config.levels.length > 0);
});

test('the data client reads the pinned 13-file canonical editor bundle', async () => {
  const client = createMapDataClient({baseURL: artifactURL, request: artifactRequest});
  const manifest = await client.bundleManifest();
  const bundle = await client.loadEditorBundle();

  assert.equal(manifest.version, 6);
  assert.equal(manifest.layers.length, 13);
  assert.equal(bundle.manifest, manifest);
  assert.equal(bundle.collections.size, 13);
  assert.equal(bundle.collections.get('transit-routes.json').features.length, 256);
  assert.equal(bundle.rules.layers['transit-routes.json'].stableIdField, 'entityId');
});

test('the data client refuses a canonical source whose verified bytes changed', async () => {
  const request = async url => {
    const response = artifactRequest(url);
    if (!url.pathname.endsWith('/buildings.geojson')) return response;
    return {...response, arrayBuffer: async () => new TextEncoder().encode('tampered')};
  };
  const client = createMapDataClient({baseURL: artifactURL, request});

  await assert.rejects(client.loadEditorBundle(), /integrity mismatch: buildings\.geojson/);
});
