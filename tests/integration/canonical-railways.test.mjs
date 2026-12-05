import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {PMTiles} from 'pmtiles';
import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
import {dataRoot, dataToolURL} from '../data-root.mjs';
import {contractsDirectory} from '../contracts-root.mjs';

const {buildCanonicalArchive} = await import(dataToolURL('build-canonical-archive.mjs'));

test('canonical railway bridge tags validate and reach the archive layer', async t => {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-map-railway-contract-'));
  t.after(() => fs.rmSync(temporaryDirectory, {recursive: true, force: true}));
  const bundleDirectory = path.join(temporaryDirectory, 'bundle');
  fs.cpSync(path.join(dataRoot, 'tests/fixtures/pending-v6'), bundleDirectory, {recursive: true});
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

  const release = buildCanonicalArchive({
    fixtureBundleDirectory: bundleDirectory,
    outputDirectory: archiveDirectory,
    contractsDirectory
  });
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