import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const dataDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceDirectory = path.join(dataDirectory, 'sources');
const canonicalFilenames = [
  'administrative.geojson', 'bridges.geojson', 'buildings.geojson', 'canyon-rims.geojson',
  'green-areas.geojson', 'places.geojson', 'railways.geojson', 'relief.geojson', 'roads.geojson',
  'settlements.geojson', 'surface.geojson', 'transit-routes.json', 'transport-stops.geojson'
];

test('reviewed sources contain every canonical map document', () => {
  const sourceFilenames = new Set(fs.readdirSync(sourceDirectory));
  for (const filename of canonicalFilenames) {
    assert.ok(sourceFilenames.has(filename), `missing canonical source ${filename}`);
  }
  const release = JSON.parse(fs.readFileSync(path.join(dataDirectory, 'artifacts/release.json')));
  assert.deepEqual(Object.keys(release.source.canonicalDocumentHashes).sort(), [...canonicalFilenames].sort());
});
