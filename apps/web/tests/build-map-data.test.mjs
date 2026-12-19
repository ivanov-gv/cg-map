import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {buildLocateView, locateSourceFilenames} from '../tools/data-client/locate-view.mjs';
import {copyWebMapData} from '../tools/data-client/build-map-data.mjs';
import {pinnedContractsRoot} from './pinned-contracts.mjs';
import {pinnedDataRoot} from './pinned-data.mjs';

function filesIn(directory) {
  return fs.readdirSync(directory, {recursive: true})
    .map(filename => filename.split(path.sep).join('/'))
    .filter(filename => fs.statSync(path.join(directory, filename)).isFile())
    .sort();
}

test('copies reviewed data and builds Web views without producer validation', async testContext => {
  const outputDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-map-web-map-data-'));
  testContext.after(() => fs.rmSync(outputDirectory, {recursive: true, force: true}));

  const originalPath = process.env.PATH;
  process.env.PATH = '';
  try {
    await copyWebMapData({outputDirectory, dataRoot: pinnedDataRoot, contractsRoot: pinnedContractsRoot});
  } finally {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  }

  const dataDirectory = path.join(outputDirectory, 'data');
  const readDataFile = filename => fs.readFileSync(path.join(dataDirectory, filename));
  const release = JSON.parse(fs.readFileSync(path.join(pinnedDataRoot, 'artifacts/release.json'), 'utf8'));
  const archiveBytes = fs.readFileSync(path.join(pinnedDataRoot, 'artifacts', release.archive.file));
  assert.equal(createHash('sha256').update(archiveBytes).digest('hex'), release.archive.sha256);
  assert.equal(archiveBytes.length, release.archive.bytes);
  assert.deepEqual(readDataFile(release.archive.file), archiveBytes);
  assert.equal(readDataFile('map.json').toString(), JSON.stringify({archive: release.archive}));

  const catalogBytes = fs.readFileSync(path.join(pinnedDataRoot, 'artifacts/map-catalog.json'));
  assert.deepEqual(readDataFile('map-catalog.json'), catalogBytes);
  assert.deepEqual(
    readDataFile('place-visibility.json'),
    fs.readFileSync(path.join(pinnedContractsRoot, 'place-visibility.json'))
  );
  assert.deepEqual(
    readDataFile('place-visibility-policy.json'),
    fs.readFileSync(path.join(pinnedDataRoot, 'sources/place-visibility-policy.json'))
  );
  assert.deepEqual(
    readDataFile('transit-routes.json'),
    fs.readFileSync(path.join(pinnedDataRoot, 'sources/transit-routes.json'))
  );

  const places = JSON.parse(fs.readFileSync(path.join(pinnedDataRoot, 'sources/places.geojson'), 'utf8'));
  const busStopPlaces = places.features.filter(({properties}) => properties.highway === 'bus_stop');
  const expectedStops = busStopPlaces
    .sort((first, second) => first.properties.entityId.localeCompare(second.properties.entityId))
    .map(({geometry, properties}) => {
      const stopProperties = {entityId: properties.entityId};
      if (properties.name !== undefined) stopProperties.name = properties.name;
      if (properties['name:en'] !== undefined) stopProperties['name:en'] = properties['name:en'];
      return {type: 'Feature', geometry, properties: stopProperties};
    });
  const busStopsView = JSON.parse(readDataFile('bus-stops.geojson'));
  assert.deepEqual(busStopsView, {type: 'FeatureCollection', features: expectedStops});
  const ordinaryPlace = places.features.find(({properties}) => properties.highway !== 'bus_stop');
  assert.ok(ordinaryPlace, 'pinned places must include a non-bus-stop place');
  assert.ok(
    !busStopsView.features.some(({properties}) => properties.entityId === ordinaryPlace.properties.entityId),
    'ordinary places must not appear in the Transport stops view'
  );

  const locateSources = new Map(
    locateSourceFilenames.map(filename => [
      filename,
      JSON.parse(fs.readFileSync(path.join(pinnedDataRoot, 'sources', filename), 'utf8'))
    ])
  );
  locateSources.set('map-catalog.json', JSON.parse(catalogBytes));
  assert.deepEqual(JSON.parse(readDataFile('locate-view.json')), buildLocateView(locateSources));

  const sourceImagery = path.join(pinnedDataRoot, 'imagery/podgorica');
  const copiedImagery = path.join(dataDirectory, 'satellite');
  const imageryFilenames = filesIn(sourceImagery).filter(filename => !filename.endsWith('.md'));
  assert.deepEqual(filesIn(copiedImagery), imageryFilenames);
  for (const filename of imageryFilenames) {
    assert.deepEqual(
      fs.readFileSync(path.join(copiedImagery, filename)),
      fs.readFileSync(path.join(sourceImagery, filename))
    );
  }
  assert.ok(!fs.existsSync(path.join(outputDirectory, '.canonical-source')));
});

test('rejects a places source with no bus-stop features', async testContext => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-map-web-no-bus-stops-'));
  testContext.after(() => fs.rmSync(dataRoot, {recursive: true, force: true}));

  const artifactsDirectory = path.join(dataRoot, 'artifacts');
  const sourceDirectory = path.join(dataRoot, 'sources');
  fs.mkdirSync(artifactsDirectory);
  fs.mkdirSync(sourceDirectory);
  const filename = 'montenegro-0123456789abcdef.pmtiles';
  const archiveBytes = Buffer.from('reviewed archive fixture');
  fs.writeFileSync(path.join(artifactsDirectory, filename), archiveBytes);
  fs.writeFileSync(
    path.join(artifactsDirectory, 'release.json'),
    JSON.stringify({
      archive: {
        file: filename,
        sha256: createHash('sha256').update(archiveBytes).digest('hex'),
        bytes: archiveBytes.length
      }
    })
  );
  fs.writeFileSync(path.join(sourceDirectory, 'places.geojson'), JSON.stringify({type: 'FeatureCollection', features: []}));

  assert.throws(
    () => copyWebMapData({
      outputDirectory: path.join(dataRoot, 'output'),
      dataRoot,
      contractsRoot: pinnedContractsRoot
    }),
    /No bus-stop places found in places\.geojson/
  );
});

test('rejects a reviewed archive that fails its integrity metadata', async testContext => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-map-web-invalid-release-'));
  testContext.after(() => fs.rmSync(dataRoot, {recursive: true, force: true}));

  const artifactsDirectory = path.join(dataRoot, 'artifacts');
  fs.mkdirSync(artifactsDirectory);
  const filename = 'montenegro-0123456789abcdef.pmtiles';
  const archiveBytes = Buffer.from('reviewed archive fixture');
  const digest = createHash('sha256').update(archiveBytes).digest('hex');
  fs.writeFileSync(path.join(artifactsDirectory, filename), archiveBytes);

  for (const archive of [
    {file: filename, sha256: '0'.repeat(64), bytes: archiveBytes.length},
    {file: filename, sha256: digest, bytes: archiveBytes.length + 1}
  ]) {
    fs.writeFileSync(path.join(artifactsDirectory, 'release.json'), JSON.stringify({archive}));
    const buildOptions = {
      outputDirectory: path.join(dataRoot, 'output'),
      dataRoot,
      contractsRoot: pinnedContractsRoot
    };
    await assert.rejects(
      Promise.resolve().then(() => copyWebMapData(buildOptions)),
      /Canonical map archive integrity check failed/
    );
  }
});