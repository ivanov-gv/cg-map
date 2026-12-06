import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
import {copyMapData} from '../tools/app-data.mjs';
import {compileCanonicalAppData} from '../tools/canonical-app-data.mjs';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
const dataRoot = path.join(repositoryRoot, 'data');
const contractsDirectory = path.join(dataRoot, 'node_modules/@ivanov-gv/map-contracts');
const canonicalFixtureDirectory = path.join(dataRoot, 'tests/fixtures/pending-v6');
const canonicalArchiveFixtureDirectory = path.join(dataRoot, 'tests/fixtures/canonical-archive');
const canonicalBundleTools = await import('../tools/editor-bundle.mjs');

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'map-data-canonical-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  return directory;
}

function copyCanonicalFixture(directory) {
  fs.cpSync(canonicalFixtureDirectory, directory, {recursive: true});
  return directory;
}

function tileCoordinate(longitude, latitude, zoom) {
  const tilesPerSide = 2 ** zoom;
  const tileX = Math.floor((longitude + 180) / 360 * tilesPerSide);
  const latitudeRadians = latitude * Math.PI / 180;
  const tileY = Math.floor(
    (1 - Math.asinh(Math.tan(latitudeRadians)) / Math.PI) / 2 * tilesPerSide
  );
  return {tileX, tileY};
}

function tileLayerFeatures(directory, zoom, longitude, latitude, layerName) {
  const {tileX, tileY} = tileCoordinate(longitude, latitude, zoom);
  const tiles = JSON.parse(fs.readFileSync(path.join(directory, 'tiles.json'), 'utf8'));
  const tile = tiles.find(candidate =>
    candidate.z === zoom && candidate.x === tileX && candidate.y === tileY
  );
  assert.ok(tile, `tile ${zoom}/${tileX}/${tileY} must exist`);
  const tileBytes = fs.readFileSync(path.join(directory, tile.file));
  const layer = new VectorTile(new Pbf(tileBytes)).layers[layerName];
  assert.ok(layer, `tile ${zoom}/${tileX}/${tileY} must include ${layerName}`);
  return Array.from({length: layer.length}, (_, index) => layer.feature(index));
}

function addGeometrylessRoadRecords(directory) {
  const roadsPath = path.join(directory, 'roads.geojson');
  const roadGraphPath = path.join(dataRoot, 'tests/fixtures/pending-v6-road-graph.geojson');
  fs.copyFileSync(roadGraphPath, roadsPath);

  const placesPath = path.join(directory, 'places.geojson');
  const places = JSON.parse(fs.readFileSync(placesPath, 'utf8'));
  places.features[0].properties['addr:streetEntityId'] = 'derived:fixture-street';
  fs.writeFileSync(placesPath, JSON.stringify(places, null, 2) + '\n');
}

function documentRecordCount(document) {
  if (Array.isArray(document.features)) return document.features.length;
  return Object.values(document)
    .filter(Array.isArray)
    .reduce((recordCount, records) => recordCount + records.length, 0);
}

function directoryContents(directory) {
  return new Map(fs.readdirSync(directory).sort().map(filename => [
    filename,
    fs.readFileSync(path.join(directory, filename))
  ]));
}

function dataRootWithVerifiedArchive(directory, dataRootName = 'release') {
  const dataRootDirectory = path.join(directory, dataRootName);
  const archive = 'montenegro-0123456789abcdef.pmtiles';
  const archiveBytes = Buffer.from('reviewed archive bytes');
  const archiveHash = crypto.createHash('sha256').update(archiveBytes).digest('hex');

  fs.mkdirSync(path.join(dataRootDirectory, 'artifacts'), {recursive: true});
  fs.mkdirSync(path.join(dataRootDirectory, 'imagery/podgorica'), {recursive: true});
  fs.mkdirSync(path.join(dataRootDirectory, 'sources'), {recursive: true});
  fs.writeFileSync(path.join(dataRootDirectory, 'artifacts', archive), archiveBytes);
  fs.writeFileSync(
    path.join(dataRootDirectory, 'artifacts/release.json'),
    JSON.stringify({archive: {file: archive, bytes: archiveBytes.length, sha256: archiveHash}})
  );
  fs.writeFileSync(path.join(dataRootDirectory, 'imagery/podgorica/manifest.json'), '{"local":true}');
  fs.writeFileSync(path.join(dataRootDirectory, 'imagery/podgorica/sample.png'), Buffer.from('local imagery'));
  fs.writeFileSync(path.join(dataRootDirectory, 'sources/place-visibility-policy.json'), '{"policy":true}');
  return {dataRootDirectory, archive, archiveBytes};
}

function bindReviewedReleaseToCanonicalSource(dataRootDirectory, sourceDirectory) {
  const releasePath = path.join(dataRootDirectory, 'artifacts/release.json');
  const release = JSON.parse(fs.readFileSync(releasePath, 'utf8'));
  const canonicalFilenames = fs.readdirSync(sourceDirectory).filter(filename =>
    filename.endsWith('.geojson') || filename === 'transit-routes.json'
  );
  release.source = {
    canonicalDocumentHashes: Object.fromEntries(canonicalFilenames.map(filename => [
      filename,
      crypto.createHash('sha256').update(fs.readFileSync(path.join(sourceDirectory, filename))).digest('hex')
    ]))
  };
  fs.writeFileSync(releasePath, JSON.stringify(release));
}

function copyContractsDirectory(directory) {
  const copiedContractsDirectory = path.join(directory, 'contracts');
  fs.cpSync(contractsDirectory, copiedContractsDirectory, {recursive: true});
  return copiedContractsDirectory;
}

function appDataOutputWithPreviousFiles(directory) {
  const outputDirectory = path.join(directory, 'artifact');
  const assembledDataDirectory = path.join(outputDirectory, 'data');
  fs.mkdirSync(assembledDataDirectory, {recursive: true});
  fs.writeFileSync(path.join(assembledDataDirectory, 'preserved.txt'), 'previous artifact');
  fs.writeFileSync(path.join(assembledDataDirectory, 'map.json'), '{"archive":"previous.pmtiles"}');
  return {
    outputDirectory,
    assembledDataDirectory,
    previousFiles: directoryContents(assembledDataDirectory)
  };
}

test('rejects the obsolete candidate archive option', t => {
  const directory = temporaryDirectory(t);
  const candidateDirectory = copyCanonicalFixture(path.join(directory, 'candidate'));
  const outputDirectory = path.join(directory, 'output');
  fs.mkdirSync(outputDirectory);
  const missingContractsDirectory = path.join(directory, 'missing-contracts');

  const result = spawnSync(process.execPath, [
    path.join(dataRoot, 'tools/build-canonical-archive.mjs'),
    '--candidate', candidateDirectory,
    '--output-directory', outputDirectory,
    '--contracts-directory', missingContractsDirectory
  ], {encoding: 'utf8'});

  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Unknown option: --candidate/);
  assert.doesNotMatch(result.stderr, /stage-report/);
});

test('explicit canonical preview verifies candidate bytes and preserves output on failures', t => {
  const directory = temporaryDirectory(t);
  const bundleDirectory = copyCanonicalFixture(path.join(directory, 'bundle'));
  const {dataRootDirectory} = dataRootWithVerifiedArchive(directory);
  const policyDirectory = path.join(dataRootDirectory, 'sources');
  fs.mkdirSync(policyDirectory, {recursive: true});
  fs.writeFileSync(path.join(policyDirectory, 'place-visibility-policy.json'), '{"policy":true}');
  const archiveDirectory = path.join(directory, 'candidate-archive');
  fs.mkdirSync(archiveDirectory);
  const archiveBytes = Buffer.from('canonical candidate archive');
  const archiveHash = crypto.createHash('sha256').update(archiveBytes).digest('hex');
  const archive = `montenegro-${archiveHash.slice(0, 16)}.pmtiles`;
  fs.writeFileSync(path.join(archiveDirectory, archive), archiveBytes);
  const hashes = Object.fromEntries(fs.readdirSync(bundleDirectory).map(filename => [
    filename, crypto.createHash('sha256').update(fs.readFileSync(path.join(bundleDirectory, filename))).digest('hex')
  ]));
  const release = {archive: {file: archive, bytes: archiveBytes.length, sha256: archiveHash},
    source: {canonicalDocumentHashes: {...hashes}}};
  const releasePath = path.join(archiveDirectory, 'release.json');
  fs.writeFileSync(releasePath, JSON.stringify(release));
  const {outputDirectory, assembledDataDirectory} = appDataOutputWithPreviousFiles(directory);
  const options = {
    mode: 'canonical-v6', dataRoot: dataRootDirectory, contractsDirectory,
    canonicalArchiveDirectory: archiveDirectory, canonicalBundleDirectory: bundleDirectory
  };

  copyMapData(outputDirectory, options);
  assert.deepEqual(fs.readFileSync(path.join(assembledDataDirectory, archive)), archiveBytes);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(assembledDataDirectory, 'map.json'))), {archive});
  assert.ok(JSON.parse(fs.readFileSync(path.join(assembledDataDirectory, 'map-catalog.json'))).entities.length);
  assert.equal(fs.readFileSync(path.join(assembledDataDirectory, 'place-visibility-policy.json'), 'utf8'), '{"policy":true}');
  assert.deepEqual(fs.readFileSync(path.join(assembledDataDirectory, 'place-visibility.json')),
    fs.readFileSync(path.join(contractsDirectory, 'place-visibility.json')));
  const previousCatalog = fs.readFileSync(path.join(assembledDataDirectory, 'map-catalog.json'));

  fs.writeFileSync(path.join(archiveDirectory, archive), 'corrupt');
  assert.throws(() => copyMapData(outputDirectory, options), /archive.*integrity/i);
  fs.writeFileSync(path.join(archiveDirectory, archive), archiveBytes);
  release.source.canonicalDocumentHashes['places.geojson'] = '0'.repeat(64);
  fs.writeFileSync(releasePath, JSON.stringify(release));
  assert.throws(() => copyMapData(outputDirectory, options), /document.*places\.geojson/i);
  release.source.canonicalDocumentHashes = {...hashes};
  delete release.source.canonicalDocumentHashes['places.geojson'];
  fs.writeFileSync(releasePath, JSON.stringify(release));
  assert.throws(() => copyMapData(outputDirectory, options), /document.*places\.geojson/i);
  release.source.canonicalDocumentHashes = {...hashes, 'extra.json': '0'.repeat(64)};
  fs.writeFileSync(releasePath, JSON.stringify(release));
  assert.throws(() => copyMapData(outputDirectory, options), /document/i);
  release.source.canonicalDocumentHashes = {...hashes};
  fs.writeFileSync(releasePath, JSON.stringify(release));
  fs.rmSync(path.join(policyDirectory, 'place-visibility-policy.json'));
  assert.throws(() => copyMapData(outputDirectory, options), /place-visibility-policy\.json/);
  assert.deepEqual(fs.readFileSync(path.join(assembledDataDirectory, 'map-catalog.json')), previousCatalog);
  assert.deepEqual(fs.readFileSync(path.join(assembledDataDirectory, archive)), archiveBytes);
  assert.throws(() => copyMapData(outputDirectory, {...options, canonicalBundleDirectory: undefined}), /canonicalBundleDirectory/);
});

test('canonical source assembly rejects a reviewed archive bound to different documents', t => {
  const directory = temporaryDirectory(t);
  const sourceDirectory = copyCanonicalFixture(path.join(directory, 'sources'));
  const {dataRootDirectory} = dataRootWithVerifiedArchive(directory);
  const releasePath = path.join(dataRootDirectory, 'artifacts/release.json');
  const release = JSON.parse(fs.readFileSync(releasePath, 'utf8'));
  release.source = {canonicalDocumentHashes: Object.fromEntries(fs.readdirSync(sourceDirectory).map(filename => [
    filename,
    crypto.createHash('sha256').update(fs.readFileSync(path.join(sourceDirectory, filename))).digest('hex')
  ]))};
  release.source.canonicalDocumentHashes['places.geojson'] = '0'.repeat(64);
  fs.writeFileSync(releasePath, JSON.stringify(release));
  const {outputDirectory, assembledDataDirectory, previousFiles} = appDataOutputWithPreviousFiles(directory);

  assert.throws(
    () => copyMapData(outputDirectory, {
      mode: 'canonical-v6',
      dataRoot: dataRootDirectory,
      canonicalSourceDirectory: sourceDirectory,
      contractsDirectory
    }),
    /reviewed release document hash mismatch: places\.geojson/i
  );
  assert.deepEqual(directoryContents(assembledDataDirectory), previousFiles);
});

test('canonical v6 bundle pins exact bytes and counts normalized transit records', async t => {
  const directory = temporaryDirectory(t);
  const sourceDirectory = copyCanonicalFixture(path.join(directory, 'sources'));
  addGeometrylessRoadRecords(sourceDirectory);
  const transitPath = path.join(sourceDirectory, 'transit-routes.json');
  const transitBytes = Buffer.concat([Buffer.from('\n '), fs.readFileSync(transitPath)]);
  fs.writeFileSync(transitPath, transitBytes);

  const outputDirectory = path.join(directory, 'bundle');
  fs.mkdirSync(outputDirectory);
  fs.writeFileSync(path.join(outputDirectory, 'stale.txt'), 'old bundle');
  assert.equal(typeof canonicalBundleTools.writeCanonicalBundle, 'function');
  const manifest = await canonicalBundleTools.writeCanonicalBundle(
    sourceDirectory,
    outputDirectory,
    contractsDirectory
  );

  const editorBundleSchema = JSON.parse(
    fs.readFileSync(path.join(contractsDirectory, 'editor-bundle.schema.json'), 'utf8')
  );
  const versionSix = editorBundleSchema.oneOf.find(branch => branch.properties.version.const === 6);
  const canonicalFilenames = versionSix.properties.layers.items.properties.filename.enum;
  assert.equal(manifest.version, 6);
  assert.deepEqual(manifest.layers.map(layer => layer.filename), canonicalFilenames);
  assert.equal(manifest.layers.length, 13);
  for (const layer of manifest.layers) {
    const sourceBytes = fs.readFileSync(path.join(sourceDirectory, layer.filename));
    const bundledBytes = fs.readFileSync(path.join(outputDirectory, layer.filename));
    const document = JSON.parse(bundledBytes);
    assert.deepEqual(bundledBytes, sourceBytes, `${layer.filename} keeps its source bytes`);
    assert.equal(layer.bytes, bundledBytes.length, `${layer.filename} byte count`);
    assert.equal(layer.sha256, crypto.createHash('sha256').update(bundledBytes).digest('hex'));
    assert.equal(layer.featureCount, documentRecordCount(document), `${layer.filename} record count`);
  }

  const transitLayer = manifest.layers.find(layer => layer.filename === 'transit-routes.json');
  assert.equal(transitLayer.featureCount, 6, 'all normalized transit collections contribute records');
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(outputDirectory, 'roads.geojson'), 'utf8')).features
      .filter(feature => feature.geometry === null)
      .map(feature => feature.properties.kind),
    ['street', 'restriction']
  );
  assert.deepEqual(
    fs.readdirSync(outputDirectory).sort(),
    [...canonicalFilenames, 'manifest.json'].sort()
  );
  assert.equal(fs.existsSync(path.join(outputDirectory, 'stale.txt')), false);
});

test('canonical copy emits the versioned owner catalog without legacy geometry copies', async t => {
  const directory = temporaryDirectory(t);
  const sourceDirectory = copyCanonicalFixture(path.join(directory, 'sources'));
  addGeometrylessRoadRecords(sourceDirectory);
  const bundleDirectory = path.join(directory, 'bundle');
  assert.equal(typeof canonicalBundleTools.writeCanonicalBundle, 'function');
  await canonicalBundleTools.writeCanonicalBundle(sourceDirectory, bundleDirectory, contractsDirectory);

  const {dataRootDirectory, archive, archiveBytes} = dataRootWithVerifiedArchive(directory);
  bindReviewedReleaseToCanonicalSource(dataRootDirectory, bundleDirectory);
  const outputDirectory = path.join(directory, 'artifact');
  const assembledDataDirectory = path.join(outputDirectory, 'data');
  fs.mkdirSync(assembledDataDirectory, {recursive: true});
  fs.writeFileSync(path.join(assembledDataDirectory, 'stale.txt'), 'old artifact');
  copyMapData(outputDirectory, {
    mode: 'canonical-v6',
    dataRoot: dataRootDirectory,
    canonicalSourceDirectory: bundleDirectory,
    contractsDirectory
  });

  const catalog = JSON.parse(fs.readFileSync(path.join(assembledDataDirectory, 'map-catalog.json'), 'utf8'));
  const street = catalog.entities.find(entity => entity.entityId === 'derived:fixture-street');
  assert.deepEqual(Object.keys(catalog), ['version', 'entities', 'transitRoutes']);
  assert.equal(catalog.version, 1);
  assert.equal(street.owner, 'roads.geojson');
  assert.deepEqual(street.facts, {name: 'Fixture Street'});
  assert.equal(Object.hasOwn(street, 'geometry'), false);
  assert.equal(catalog.transitRoutes.version, 2);
  assert.equal(Object.hasOwn(catalog.transitRoutes, 'source'), false);
  assert.equal(fs.existsSync(path.join(assembledDataDirectory, 'stale.txt')), false);
  assert.deepEqual(fs.readFileSync(path.join(assembledDataDirectory, archive)), archiveBytes);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(assembledDataDirectory, 'map.json'), 'utf8')), {archive});
  assert.equal(fs.readFileSync(path.join(assembledDataDirectory, 'satellite/sample.png')).toString(), 'local imagery');
  assert.equal(fs.readFileSync(path.join(assembledDataDirectory, 'place-visibility-policy.json'), 'utf8'), '{"policy":true}');
  for (const legacyFilename of ['places.geojson', 'building-labels.geojson', 'place-visibility.json']) {
    assert.equal(fs.existsSync(path.join(assembledDataDirectory, legacyFilename)), false, legacyFilename);
  }
});

test('canonical app data copies stored and Point-owner POI positions', t => {
  const directory = temporaryDirectory(t);
  const sourceDirectory = copyCanonicalFixture(path.join(directory, 'sources'));
  addGeometrylessRoadRecords(sourceDirectory);
  const buildingsPath = path.join(sourceDirectory, 'buildings.geojson');
  const buildings = JSON.parse(fs.readFileSync(buildingsPath, 'utf8'));
  const building = buildings.features.find(feature => feature.properties.kind === 'building');
  const storedAreaPosition = [19.26, 42.44];
  building.properties.iconPoint = storedAreaPosition;
  building.properties.amenity = 'cafe';
  fs.writeFileSync(buildingsPath, `${JSON.stringify(buildings)}\n`);

  const placesPath = path.join(sourceDirectory, 'places.geojson');
  const places = JSON.parse(fs.readFileSync(placesPath, 'utf8'));
  const explicitPointPosition = [19.251, 42.431];
  const explicitPointPlace = places.features[0];
  explicitPointPlace.properties.iconPoint = explicitPointPosition;

  const geometryOnlyPlace = structuredClone(explicitPointPlace);
  const geometryOnlyPosition = [19.255, 42.435];
  geometryOnlyPlace.properties.entityId = 'node/101';
  geometryOnlyPlace.properties.sourceMemberships = [
    {sourceEntityId: 'node/101', sourceEntityVersion: explicitPointPlace.properties.entityVersion}
  ];
  geometryOnlyPlace.properties.name = 'Geometry-only place';
  delete geometryOnlyPlace.properties.iconPoint;
  geometryOnlyPlace.geometry.coordinates = geometryOnlyPosition;
  places.features.push(geometryOnlyPlace);
  fs.writeFileSync(placesPath, `${JSON.stringify(places)}\n`);

  const {dataRootDirectory} = dataRootWithVerifiedArchive(directory);
  bindReviewedReleaseToCanonicalSource(dataRootDirectory, sourceDirectory);
  const outputDirectory = path.join(directory, 'artifact');
  copyMapData(outputDirectory, {
    mode: 'canonical-v6',
    dataRoot: dataRootDirectory,
    canonicalSourceDirectory: sourceDirectory,
    contractsDirectory
  });

  const catalogPath = path.join(outputDirectory, 'data/map-catalog.json');
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  const catalogById = new Map(catalog.entities.map(entity => [entity.entityId, entity]));
  assert.deepEqual(catalogById.get(building.properties.entityId).iconPoint, storedAreaPosition);
  assert.deepEqual(catalogById.get(explicitPointPlace.properties.entityId).iconPoint, explicitPointPosition);
  assert.deepEqual(catalogById.get(geometryOnlyPlace.properties.entityId).iconPoint, geometryOnlyPosition);
  assert.equal(Object.hasOwn(catalogById.get('way/501'), 'iconPoint'), false);
});

test('canonical app data prefers one stored position across owner parts', t => {
  const directory = temporaryDirectory(t);
  const sourceDirectory = copyCanonicalFixture(path.join(directory, 'sources'));
  const {documents} = canonicalBundleTools.readCanonicalBundle(sourceDirectory, contractsDirectory);
  const places = documents.get('places.geojson');
  const explicitPosition = [19.25, 42.43];
  const firstPlace = places.features[0];
  firstPlace.properties.entityPart = 0;
  firstPlace.properties.iconPoint = explicitPosition;

  const secondPlace = structuredClone(firstPlace);
  secondPlace.properties.entityPart = 1;
  delete secondPlace.properties.iconPoint;
  secondPlace.geometry.coordinates = [19.255, 42.435];
  places.features.push(secondPlace);

  const compiledCatalog = compileCanonicalAppData(documents);
  const owner = compiledCatalog.entities.find(entity => entity.entityId === firstPlace.properties.entityId);
  assert.deepEqual(owner.iconPoint, explicitPosition);
  assert.deepEqual(Object.keys(owner.parts['0']), ['facts', 'links']);
  assert.deepEqual(Object.keys(owner.parts['1']), ['facts', 'links']);

  delete firstPlace.properties.iconPoint;
  delete secondPlace.properties.iconPoint;
  assert.throws(() => compileCanonicalAppData(documents), /conflicting Point geometries/);
});

test('canonical assembly rejects a missing map-catalog output schema before replacing output', t => {
  const directory = temporaryDirectory(t);
  const sourceDirectory = copyCanonicalFixture(path.join(directory, 'sources'));
  const {dataRootDirectory} = dataRootWithVerifiedArchive(directory);
  bindReviewedReleaseToCanonicalSource(dataRootDirectory, sourceDirectory);
  const {outputDirectory, assembledDataDirectory, previousFiles} = appDataOutputWithPreviousFiles(directory);
  const ownContractsDirectory = copyContractsDirectory(directory);
  fs.rmSync(path.join(ownContractsDirectory, 'map-catalog.schema.json'));

  assert.throws(
    () => copyMapData(outputDirectory, {
      mode: 'canonical-v6',
      dataRoot: dataRootDirectory,
      canonicalSourceDirectory: sourceDirectory,
      contractsDirectory: ownContractsDirectory
    }),
    /map-catalog\.schema\.json is required/
  );
  assert.deepEqual(directoryContents(assembledDataDirectory), previousFiles);
});

test('canonical assembly rejects an incompatible map-catalog output schema before replacing output', t => {
  const directory = temporaryDirectory(t);
  const sourceDirectory = copyCanonicalFixture(path.join(directory, 'sources'));
  const {dataRootDirectory} = dataRootWithVerifiedArchive(directory);
  bindReviewedReleaseToCanonicalSource(dataRootDirectory, sourceDirectory);
  const {outputDirectory, assembledDataDirectory, previousFiles} = appDataOutputWithPreviousFiles(directory);
  const ownContractsDirectory = copyContractsDirectory(directory);
  const catalogSchemaPath = path.join(ownContractsDirectory, 'map-catalog.schema.json');
  const catalogSchema = JSON.parse(fs.readFileSync(catalogSchemaPath, 'utf8'));
  catalogSchema.properties.version.const = 2;
  fs.writeFileSync(catalogSchemaPath, JSON.stringify(catalogSchema, null, 2) + '\n');

  assert.throws(
    () => copyMapData(outputDirectory, {
      mode: 'canonical-v6',
      dataRoot: dataRootDirectory,
      canonicalSourceDirectory: sourceDirectory,
      contractsDirectory: ownContractsDirectory
    }),
    /map-catalog\.json:.*version.*must be equal to constant/i
  );
  assert.deepEqual(directoryContents(assembledDataDirectory), previousFiles);
});

test('canonical tile build writes owner projections and their matching metadata only', async t => {
  const directory = temporaryDirectory(t);
  const sourceDirectory = copyCanonicalFixture(path.join(directory, 'sources'));
  addGeometrylessRoadRecords(sourceDirectory);
  const tileBuilder = await import('../tools/build-tiles.mjs');
  assert.equal(typeof tileBuilder.buildCanonicalTiles, 'function');

  const outputDirectory = path.join(directory, 'tiles');
  fs.mkdirSync(outputDirectory);
  fs.writeFileSync(path.join(outputDirectory, 'stale.txt'), 'old tiles');
  tileBuilder.buildCanonicalTiles(sourceDirectory, outputDirectory, {
    contractsDirectory,
    tileBounds: [19.24, 42.42, 19.27, 42.45],
    maxGeneratedZoom: 13
  });

  const metadata = JSON.parse(fs.readFileSync(path.join(outputDirectory, 'layer-metadata.json'), 'utf8'));
  const layerIds = metadata.vector_layers.map(layer => layer.id);
  assert.ok(layerIds.includes('label_lines'), 'stored label-line placements are published');
  assert.equal(layerIds.includes('green_area_labels'), false);
  const roadsLayer = metadata.vector_layers.find(layer => layer.id === 'roads');
  assert.equal(Object.hasOwn(roadsLayer.fields, 'inGreenArea'), false);
  assert.deepEqual(roadsLayer.fields.entityPart, '');
  const stats = JSON.parse(fs.readFileSync(path.join(outputDirectory, 'layer-stats.json'), 'utf8'));
  assert.ok(stats.layers.roads.bytes > 0, 'canonical road geometry reaches tiles at its detail zoom');
  const tiles = JSON.parse(fs.readFileSync(path.join(outputDirectory, 'tiles.json'), 'utf8'));
  assert.ok(tiles.length > 0);
  assert.ok(tiles.every(tile => fs.existsSync(path.join(outputDirectory, tile.file))));
  assert.equal(fs.existsSync(path.join(outputDirectory, 'stale.txt')), false);
});

test('canonical zoom-9 label tiles include lakes but exclude building labels', async t => {
  const directory = temporaryDirectory(t);
  const sourceDirectory = path.join(directory, 'sources');
  fs.cpSync(canonicalArchiveFixtureDirectory, sourceDirectory, {recursive: true});
  const tileBuilder = await import('../tools/build-tiles.mjs');
  const outputDirectory = path.join(directory, 'tiles');

  tileBuilder.buildCanonicalTiles(sourceDirectory, outputDirectory, {
    contractsDirectory,
    tileBounds: [19.24, 42.42, 19.27, 42.45],
    maxGeneratedZoom: 9
  });

  const labelPoints = tileLayerFeatures(outputDirectory, 9, 19.265, 42.44, 'label_points');
  assert.ok(labelPoints.some(feature => feature.properties.entityId === 'way/202'));
  assert.equal(labelPoints.some(feature => feature.properties.entityId === 'way/300'), false);
});

test('invalid canonical data preserves existing app-data output', t => {
  const directory = temporaryDirectory(t);
  const invalidSourceDirectory = copyCanonicalFixture(path.join(directory, 'invalid-sources'));
  const placesPath = path.join(invalidSourceDirectory, 'places.geojson');
  const places = JSON.parse(fs.readFileSync(placesPath, 'utf8'));
  places.features[0].properties.cachedName = 'not a canonical fact';
  fs.writeFileSync(placesPath, JSON.stringify(places, null, 2) + '\n');

  const {dataRootDirectory} = dataRootWithVerifiedArchive(directory);
  const outputDirectory = path.join(directory, 'artifact');
  const assembledDataDirectory = path.join(outputDirectory, 'data');
  fs.mkdirSync(assembledDataDirectory, {recursive: true});
  fs.writeFileSync(path.join(assembledDataDirectory, 'preserved.txt'), 'previous artifact');
  fs.writeFileSync(path.join(assembledDataDirectory, 'map.json'), '{"archive":"previous.pmtiles"}');
  const previousFiles = directoryContents(assembledDataDirectory);

  assert.throws(
    () => copyMapData(outputDirectory, {
      mode: 'canonical-v6',
      dataRoot: dataRootDirectory,
      canonicalSourceDirectory: invalidSourceDirectory,
      contractsDirectory
    }),
    /additional propert|unevaluated/i
  );
  assert.deepEqual(directoryContents(assembledDataDirectory), previousFiles);
});

test('a staged imagery failure preserves existing app-data output', t => {
  const directory = temporaryDirectory(t);
  const sourceDirectory = copyCanonicalFixture(path.join(directory, 'sources'));
  const {dataRootDirectory} = dataRootWithVerifiedArchive(directory);
  bindReviewedReleaseToCanonicalSource(dataRootDirectory, sourceDirectory);
  fs.rmSync(path.join(dataRootDirectory, 'imagery'), {recursive: true});

  const outputDirectory = path.join(directory, 'artifact');
  const assembledDataDirectory = path.join(outputDirectory, 'data');
  fs.mkdirSync(assembledDataDirectory, {recursive: true});
  fs.writeFileSync(path.join(assembledDataDirectory, 'preserved.txt'), 'previous artifact');
  const previousFiles = directoryContents(assembledDataDirectory);

  assert.throws(
    () => copyMapData(outputDirectory, {
      mode: 'canonical-v6',
      dataRoot: dataRootDirectory,
      canonicalSourceDirectory: sourceDirectory,
      contractsDirectory
    }),
    /ENOENT|no such file/
  );
  assert.deepEqual(directoryContents(assembledDataDirectory), previousFiles);
});

test('canonical app-data refuses output paths overlapping source and release roots', t => {
  const directory = temporaryDirectory(t);
  const sourceOutputDirectory = path.join(directory, 'source-artifact');
  fs.mkdirSync(sourceOutputDirectory);
  const overlappingSourceDirectory = copyCanonicalFixture(path.join(sourceOutputDirectory, 'data'));
  const separateSourceDirectory = copyCanonicalFixture(path.join(directory, 'sources'));
  const {dataRootDirectory} = dataRootWithVerifiedArchive(directory, 'data');
  const previousReleaseFiles = directoryContents(path.join(dataRootDirectory, 'artifacts'));
  const previousSourceFiles = directoryContents(overlappingSourceDirectory);
  const previousSeparateSourceFiles = directoryContents(separateSourceDirectory);

  assert.throws(
    () => copyMapData(sourceOutputDirectory, {
      mode: 'canonical-v6',
      dataRoot: dataRootDirectory,
      canonicalSourceDirectory: overlappingSourceDirectory,
      contractsDirectory
    }),
    /Canonical app data: input and output directories must not overlap/
  );
  assert.deepEqual(directoryContents(overlappingSourceDirectory), previousSourceFiles);

  assert.throws(
    () => copyMapData(directory, {
      mode: 'canonical-v6',
      dataRoot: dataRootDirectory,
      canonicalSourceDirectory: separateSourceDirectory,
      contractsDirectory
    }),
    /Canonical app data: input and output directories must not overlap/
  );
  assert.deepEqual(directoryContents(path.join(dataRootDirectory, 'artifacts')), previousReleaseFiles);
  assert.deepEqual(directoryContents(separateSourceDirectory), previousSeparateSourceFiles);
});

test('a mismatched canonical registry preserves an existing bundle', t => {
  const directory = temporaryDirectory(t);
  const validSourceDirectory = copyCanonicalFixture(path.join(directory, 'valid-sources'));
  const bundleOutputDirectory = path.join(directory, 'existing-bundle');
  fs.mkdirSync(bundleOutputDirectory);
  fs.writeFileSync(path.join(bundleOutputDirectory, 'preserved.txt'), 'previous bundle');
  const previousBundleFiles = directoryContents(bundleOutputDirectory);
  const mismatchedContractsDirectory = path.join(directory, 'contracts');
  fs.cpSync(contractsDirectory, mismatchedContractsDirectory, {recursive: true});
  const editorLayersPath = path.join(mismatchedContractsDirectory, 'editor-layers.json');
  const editorLayers = JSON.parse(fs.readFileSync(editorLayersPath, 'utf8'));
  delete editorLayers.bundleRules['6'].layers['bridges.geojson'];
  fs.writeFileSync(editorLayersPath, JSON.stringify(editorLayers, null, 2) + '\n');

  assert.equal(typeof canonicalBundleTools.writeCanonicalBundle, 'function');
  assert.throws(
    () => canonicalBundleTools.writeCanonicalBundle(
      validSourceDirectory,
      bundleOutputDirectory,
      mismatchedContractsDirectory
    ),
    /editor-layers\.json bundleRules\["6"\]: canonical v6 filename mismatch/
  );
  assert.deepEqual(directoryContents(bundleOutputDirectory), previousBundleFiles);
});
