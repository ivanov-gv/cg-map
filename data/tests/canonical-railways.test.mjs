import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {PMTiles} from 'pmtiles';
import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
const dataRoot = path.join(repositoryRoot, 'data');
const buildScript = path.join(dataRoot, 'tools/build-canonical-archive.mjs');
const pendingBundleDirectory = path.join(dataRoot, 'tests/fixtures/pending-v6');
const contractsDirectory = path.join(dataRoot, 'node_modules/@ivanov-gv/map-contracts');

test('canonical railway bridge tags validate and reach the archive layer', async t => {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-map-railway-contract-'));
  t.after(() => fs.rmSync(temporaryDirectory, {recursive: true, force: true}));
  const bundleDirectory = path.join(temporaryDirectory, 'bundle');
  fs.cpSync(pendingBundleDirectory, bundleDirectory, {recursive: true});
  const archiveDirectory = path.join(temporaryDirectory, 'archive');
  fs.mkdirSync(archiveDirectory);

  const railwaysPath = path.join(bundleDirectory, 'railways.geojson');
  const railwaysDocument = JSON.parse(fs.readFileSync(railwaysPath, 'utf8'));
  railwaysDocument.features.push({
    type: 'Feature',
    geometry: {type: 'LineString', coordinates: [[19.2, 42.4], [19.3, 42.5]]},
    properties: {
      entityId: 'way/744',
      entityVersion: 1,
      sourceMemberships: [{sourceEntityId: 'way/744', sourceEntityVersion: 1}],
      kind: 'rail',
      bridge: 'viaduct',
      tunnel: 'no',
      layer: '1'
    }
  });
  fs.writeFileSync(railwaysPath, `${JSON.stringify(railwaysDocument)}\n`);

  const buildResult = spawnSync(process.execPath, [
    buildScript,
    '--fixture-bundle', bundleDirectory,
    '--output-directory', archiveDirectory,
    '--contracts-directory', contractsDirectory
  ], {cwd: repositoryRoot, encoding: 'utf8'});
  assert.equal(buildResult.status, 0, `${buildResult.stdout}\n${buildResult.stderr}`);
  const release = JSON.parse(fs.readFileSync(path.join(archiveDirectory, 'release.json'), 'utf8'));
  const archiveBytes = fs.readFileSync(path.join(archiveDirectory, release.archive.file));
  const archiveSource = {
    getKey: () => release.archive.file,
    getBytes: async (offset, length) => {
      const start = archiveBytes.byteOffset + offset;
      const end = archiveBytes.byteOffset + Math.min(offset + length, archiveBytes.length);
      return {data: archiveBytes.buffer.slice(start, end)};
    }
  };
  const archive = new PMTiles(archiveSource);
  const zoom = 12;
  const longitude = 19.25;
  const latitude = 42.45;
  const tileCount = 2 ** zoom;
  const tileX = Math.floor((longitude + 180) / 360 * tileCount);
  const latitudeRadians = latitude * Math.PI / 180;
  const tileY = Math.floor(
    (1 - Math.asinh(Math.tan(latitudeRadians)) / Math.PI) / 2 * tileCount
  );
  const tile = await archive.getZxy(zoom, tileX, tileY);
  assert.ok(tile, `railway archive tile ${zoom}/${tileX}/${tileY} must exist`);
  const decodedTile = new VectorTile(new Pbf(tile.data));
  const railwayLayer = decodedTile.layers.railways;
  assert.ok(railwayLayer, 'canonical archive must include the railways layer');
  const railways = Array.from({length: railwayLayer.length}, (_, index) => railwayLayer.feature(index));
  const archivedRailway = railways.find(feature => feature.properties.entityId === 'way/744');
  assert.ok(archivedRailway, 'railway way/744 must survive archive building');

  assert.deepEqual(archivedRailway.properties, {
    entityId: 'way/744',
    kind: 'rail',
    bridge: 'viaduct',
    tunnel: 'no',
    layer: '1'
  });
});