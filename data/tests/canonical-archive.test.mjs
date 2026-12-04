import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
const dataRoot = path.join(repositoryRoot, 'data');
const buildScript = path.join(dataRoot, 'tools/build-canonical-archive.mjs');
const canonicalFixtureDirectory = path.join(dataRoot, 'tests/fixtures/pending-v6');

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'map-data-canonical-archive-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  return directory;
}

function addAddressProperties(directory, filename, addressProperties) {
  const documentPath = path.join(directory, filename);
  const document = JSON.parse(fs.readFileSync(documentPath, 'utf8'));
  const firstFeature = document.features[0];
  assert.ok(firstFeature, `${filename} fixture needs a feature`);
  Object.assign(firstFeature.properties, addressProperties);
  fs.writeFileSync(documentPath, `${JSON.stringify(document)}\n`);
}

function documentCount(filename, document) {
  if (filename.endsWith('.geojson')) return document.features.length;
  const counts = {};
  for (const [key, value] of Object.entries(document)) {
    if (Array.isArray(value)) counts[key] = value.length;
  }
  return counts;
}

function createCandidate(directory, {omitPbfHash = false, reusedStages = []} = {}) {
  fs.mkdirSync(directory);
  const canonicalFilenames = fs.readdirSync(canonicalFixtureDirectory);
  for (const filename of canonicalFilenames) {
    fs.copyFileSync(
      path.join(canonicalFixtureDirectory, filename),
      path.join(directory, filename)
    );
  }
  addAddressProperties(directory, 'buildings.geojson', {
    'addr:housenumber': '10',
    'addr:city': 'Podgorica',
    'addr:postcode': '81000',
    'addr:flats': '1',
    'addr:floor': '2'
  });
  addAddressProperties(directory, 'places.geojson', {
    'addr:housenumber': '10',
    'addr:city': 'Podgorica',
    'addr:postcode': '81000'
  });

  const provenancePath = path.join(dataRoot, 'sources/provenance.json');
  const provenance = JSON.parse(fs.readFileSync(provenancePath, 'utf8'));
  const pbfInput = {
    verified: true,
    expectedSha256: provenance.input_pbf_sha256,
    actualSha256: provenance.input_pbf_sha256,
    readBy: ['fixture']
  };
  if (omitPbfHash) delete pbfInput.actualSha256;

  const documentCounts = {};
  const documentHashes = {};
  for (const filename of canonicalFilenames) {
    const filePath = path.join(directory, filename);
    const bytes = fs.readFileSync(filePath);
    const document = JSON.parse(bytes.toString('utf8'));
    documentCounts[filename] = documentCount(filename, document);
    documentHashes[filename] = crypto.createHash('sha256').update(bytes).digest('hex');
  }

  const stageReport = {
    format: 'cg-map canonical full-stage report v1',
    isComplete: true,
    blockers: [],
    pbfInput,
    reviewedSourceHashes: {'fixture-source.geojson': 'a'.repeat(64)},
    documentCounts,
    documentHashes,
    reusedStages
  };
  fs.writeFileSync(
    path.join(directory, 'stage-report.json'),
    `${JSON.stringify(stageReport, null, 2)}\n`
  );
}

function runCanonicalArchive(candidateDirectory, outputDirectory) {
  return spawnSync(process.execPath, [
    buildScript,
    '--candidate', candidateDirectory,
    '--output-directory', outputDirectory,
    '--contracts-directory', path.join(repositoryRoot, 'packages/contracts')
  ], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024
  });
}

function archiveOutput(directory) {
  const release = JSON.parse(fs.readFileSync(path.join(directory, 'release.json'), 'utf8'));
  const archivePath = path.join(directory, release.archive.file);
  return {release, archiveBytes: fs.readFileSync(archivePath)};
}

test('canonical archive build is repeatable and compares against the committed archive', t => {
  const directory = temporaryDirectory(t);
  const candidateDirectory = path.join(directory, 'candidate');
  const firstOutputDirectory = path.join(directory, 'first-output');
  const secondOutputDirectory = path.join(directory, 'second-output');
  createCandidate(candidateDirectory, {reusedStages: ['surfaces']});
  fs.mkdirSync(firstOutputDirectory);
  fs.mkdirSync(secondOutputDirectory);

  const firstRun = runCanonicalArchive(candidateDirectory, firstOutputDirectory);
  assert.equal(firstRun.status, 0, `${firstRun.stdout}\n${firstRun.stderr}`);
  const secondRun = runCanonicalArchive(candidateDirectory, secondOutputDirectory);
  assert.equal(secondRun.status, 0, `${secondRun.stdout}\n${secondRun.stderr}`);

  const firstArchive = archiveOutput(firstOutputDirectory);
  const secondArchive = archiveOutput(secondOutputDirectory);
  assert.equal(firstArchive.release.archive.sha256, secondArchive.release.archive.sha256);
  assert.deepEqual(firstArchive.archiveBytes, secondArchive.archiveBytes);
  const provenance = JSON.parse(fs.readFileSync(path.join(dataRoot, 'sources/provenance.json'), 'utf8'));
  assert.equal(firstArchive.release.sourceTimestamp, provenance.upstream_snapshot);
  assert.equal(firstArchive.release.coverage, provenance.coverage);
  assert.equal(firstArchive.release.source.pbfSha256, provenance.input_pbf_sha256);
  assert.deepEqual(firstArchive.release.source.pbfReadBy, ['fixture']);
  assert.deepEqual(firstArchive.release.source.reviewedSourceHashes, {
    'fixture-source.geojson': 'a'.repeat(64)
  });
  assert.equal(Object.keys(firstArchive.release.source.canonicalDocumentHashes).length, 13);
  assert.ok(firstArchive.release.attribution.includes('OpenStreetMap'));
  assert.doesNotMatch(firstArchive.release.attribution, /Natural Earth|ePodgorica|COPERNICUS/);
  assert.deepEqual(firstArchive.release.source.reusedStages, ['surfaces']);

  const comparisonPath = path.join(firstOutputDirectory, 'archive-comparison.json');
  const comparison = JSON.parse(fs.readFileSync(comparisonPath, 'utf8'));
  assert.equal(comparison.archives.canonical.bytes, firstArchive.archiveBytes.length);
  assert.ok(comparison.archives.canonical.metadata.description.includes(provenance.upstream_snapshot.slice(0, 10)));
  assert.ok(comparison.archives.canonical.metadata.description.includes(provenance.coverage));
  assert.equal(comparison.archives.canonical.metadata.attribution, firstArchive.release.attribution);
  assert.ok(comparison.archives.canonical.layers.buildings);
  assert.ok(Object.keys(comparison.archives.canonical.layers.buildings.featuresByZoom).length > 0);
  assert.ok(comparison.archives.canonical.layers.places);
  assert.ok(comparison.differences.featureCounts.length > 0);
  assert.ok(fs.existsSync(path.join(firstOutputDirectory, 'archive-comparison.md')));
  assert.deepEqual(
    fs.readFileSync(comparisonPath),
    fs.readFileSync(path.join(secondOutputDirectory, 'archive-comparison.json'))
  );
});

test('canonical archive rejects a document edited after staging', t => {
  const directory = temporaryDirectory(t);
  const candidateDirectory = path.join(directory, 'candidate');
  const outputDirectory = path.join(directory, 'output');
  createCandidate(candidateDirectory);
  const buildingsPath = path.join(candidateDirectory, 'buildings.geojson');
  const buildings = JSON.parse(fs.readFileSync(buildingsPath, 'utf8'));
  buildings.features[0].properties.name = 'Edited after staging';
  fs.writeFileSync(buildingsPath, `${JSON.stringify(buildings)}\n`);
  fs.mkdirSync(outputDirectory);

  const result = runCanonicalArchive(candidateDirectory, outputDirectory);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /stage-report\.json.*documentHashes/);
  assert.deepEqual(fs.readdirSync(outputDirectory), []);
});

test('canonical archive rejects document counts that differ from the stage report', t => {
  const directory = temporaryDirectory(t);
  const candidateDirectory = path.join(directory, 'candidate');
  const outputDirectory = path.join(directory, 'output');
  createCandidate(candidateDirectory);
  const stageReportPath = path.join(candidateDirectory, 'stage-report.json');
  const stageReport = JSON.parse(fs.readFileSync(stageReportPath, 'utf8'));
  stageReport.documentCounts['buildings.geojson'] += 1;
  fs.writeFileSync(stageReportPath, `${JSON.stringify(stageReport, null, 2)}\n`);
  fs.mkdirSync(outputDirectory);

  const result = runCanonicalArchive(candidateDirectory, outputDirectory);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /stage-report\.json.*documentCounts/);
  assert.deepEqual(fs.readdirSync(outputDirectory), []);
});

test('canonical archive rejects missing pinned PBF metadata before writing output', t => {
  const directory = temporaryDirectory(t);
  const candidateDirectory = path.join(directory, 'candidate');
  const outputDirectory = path.join(directory, 'output');
  createCandidate(candidateDirectory, {omitPbfHash: true});
  fs.mkdirSync(outputDirectory);

  const result = runCanonicalArchive(candidateDirectory, outputDirectory);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /stage-report\.json.*actualSha256/);
  assert.deepEqual(fs.readdirSync(outputDirectory), []);
});
