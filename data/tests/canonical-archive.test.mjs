import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {copyMapData, readVerifiedRelease} from '../tools/app-data.mjs';
import {checkCanonicalSources} from '../tools/check-canonical-sources.mjs';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
const dataRoot = path.join(repositoryRoot, 'data');
const buildScript = path.join(dataRoot, 'tools/build-canonical-archive.mjs');
const contractsDirectory = path.join(dataRoot, 'node_modules/@ivanov-gv/map-contracts');
const archiveFixtureDirectory = path.join(dataRoot, 'tests/fixtures/canonical-archive');

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'map-data-canonical-archive-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  return directory;
}

function writeFixtureRelease(releaseDirectory, sourceDirectory) {
  const archiveBytes = Buffer.from('fixture archive');
  const sha256 = crypto.createHash('sha256').update(archiveBytes).digest('hex');
  const archiveFilename = `montenegro-${sha256.slice(0, 16)}.pmtiles`;
  const canonicalDocumentHashes = {};
  for (const filename of fs.readdirSync(sourceDirectory).sort()) {
    const documentBytes = fs.readFileSync(path.join(sourceDirectory, filename));
    canonicalDocumentHashes[filename] = crypto.createHash('sha256').update(documentBytes).digest('hex');
  }
  fs.mkdirSync(releaseDirectory, {recursive: true});
  fs.writeFileSync(path.join(releaseDirectory, archiveFilename), archiveBytes);
  const release = {
    version: 1,
    fixture: true,
    archive: {file: archiveFilename, sha256, bytes: archiveBytes.length},
    source: {canonicalDocumentHashes}
  };
  fs.writeFileSync(path.join(releaseDirectory, 'release.json'), JSON.stringify(release));
  return release;
}

function archiveSnapshot(directory) {
  const release = JSON.parse(fs.readFileSync(path.join(directory, 'release.json'), 'utf8'));
  return {
    release,
    archiveBytes: fs.readFileSync(path.join(directory, release.archive.file)),
    catalogBytes: fs.readFileSync(path.join(directory, 'map-catalog.json'))
  };
}

function buildFixtureArchive(outputDirectory) {
  const result = spawnSync(process.execPath, [
    buildScript,
    '--fixture-bundle', archiveFixtureDirectory,
    '--output-directory', outputDirectory,
    '--contracts-directory', contractsDirectory
  ], {cwd: repositoryRoot, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024});
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
}

test('canonical archive defaults to the package source directory', t => {
  const directory = temporaryDirectory(t);
  const outputDirectory = path.join(directory, 'output');
  fs.mkdirSync(outputDirectory);
  const missingContractsDirectory = path.join(directory, 'missing-contracts');

  const result = spawnSync(process.execPath, [
    buildScript,
    '--output-directory', outputDirectory,
    '--contracts-directory', missingContractsDirectory
  ], {cwd: repositoryRoot, encoding: 'utf8'});

  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /stat .*missing-contracts/);
  assert.doesNotMatch(result.stderr, /Usage:/);
  assert.deepEqual(fs.readdirSync(outputDirectory), []);
});

test('fixture archives are deterministic across two builds', t => {
  const directory = temporaryDirectory(t);
  const outputDirectories = ['first', 'second'].map(name => {
    const outputDirectory = path.join(directory, name);
    fs.mkdirSync(outputDirectory);
    buildFixtureArchive(outputDirectory);
    return outputDirectory;
  });

  const first = archiveSnapshot(outputDirectories[0]);
  const second = archiveSnapshot(outputDirectories[1]);
  assert.equal(first.release.fixture, true);
  assert.equal(first.release.archive.sha256, second.release.archive.sha256);
  assert.deepEqual(first, second);
  assert.equal(Object.keys(first.release.source.canonicalDocumentHashes).length, 13);
});

test('reviewed-release consumers refuse fixture archives', t => {
  const directory = temporaryDirectory(t);
  const sourceDirectory = path.join(directory, 'sources');
  fs.cpSync(archiveFixtureDirectory, sourceDirectory, {recursive: true});
  const dataDirectory = path.join(directory, 'data');
  const artifactDirectory = path.join(dataDirectory, 'artifacts');
  const fixtureRelease = writeFixtureRelease(artifactDirectory, sourceDirectory);

  assert.throws(() => readVerifiedRelease(dataDirectory), /Fixture archive is not a reviewed release/);
  assert.throws(() => copyMapData(path.join(directory, 'legacy-output'), {
    dataRoot: dataDirectory,
    contractPath: 'unused'
  }), /Fixture archive is not a reviewed release/);
  assert.throws(() => copyMapData(path.join(directory, 'canonical-output'), {
    mode: 'canonical-v6',
    dataRoot: dataDirectory,
    canonicalSourceDirectory: sourceDirectory,
    contractsDirectory
  }), /Fixture archive is not a reviewed release/);
  assert.ok(fixtureRelease.source.canonicalDocumentHashes['roads.geojson']);
});

test('canonical preview refuses a fixture archive', t => {
  const directory = temporaryDirectory(t);
  const archiveDirectory = path.join(directory, 'archive');
  writeFixtureRelease(archiveDirectory, archiveFixtureDirectory);

  assert.throws(() => copyMapData(path.join(directory, 'preview-output'), {
    mode: 'canonical-v6',
    canonicalArchiveDirectory: archiveDirectory,
    canonicalBundleDirectory: archiveFixtureDirectory,
    contractsDirectory
  }), /Canonical preview refuses fixture archives/);
});

test('canonical source validation refuses a fixture release', t => {
  const directory = temporaryDirectory(t);
  const dataDirectory = path.join(directory, 'data');
  const sourceDirectory = path.join(dataDirectory, 'sources');
  fs.cpSync(archiveFixtureDirectory, sourceDirectory, {recursive: true});
  const artifactDirectory = path.join(dataDirectory, 'artifacts');
  writeFixtureRelease(artifactDirectory, sourceDirectory);

  assert.throws(() => checkCanonicalSources({dataDirectory, contractsDirectory}),
    /Fixture archive is not a reviewed release/);
});