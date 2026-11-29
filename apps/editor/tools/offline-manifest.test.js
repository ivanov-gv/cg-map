import test from 'node:test';
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import path from 'node:path';
import {offlineManifest, writeOfflineManifest} from './offline-manifest.mjs';

const archivePath = 'data/map.pmtiles';

function artifactDirectory(testContext) {
  const directory = fileSystem.mkdtempSync(path.join(operatingSystem.tmpdir(), 'cg-map-editor-offline-'));
  testContext.after(() => fileSystem.rmSync(directory, {recursive: true, force: true}));
  fileSystem.mkdirSync(path.join(directory, 'data'));
  fileSystem.writeFileSync(path.join(directory, 'index.html'), 'page');
  fileSystem.writeFileSync(path.join(directory, 'sw.js'), 'worker');
  fileSystem.writeFileSync(path.join(directory, archivePath), 'tiles');
  return directory;
}

test('the manifest lists the archive apart, and leaves out what the browser fetches itself', testContext => {
  const directory = artifactDirectory(testContext);
  const {archive, files} = offlineManifest(directory, archivePath);
  assert.equal(archive.path, archivePath);
  assert.match(archive.sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(
    files.map(file => file.path),
    ['index.html']
  );
});

test('any changed file makes a new release, and building twice makes the same one', testContext => {
  const directory = artifactDirectory(testContext);
  const first = offlineManifest(directory, archivePath).release;
  assert.equal(offlineManifest(directory, archivePath).release, first);
  fileSystem.writeFileSync(path.join(directory, 'index.html'), 'changed page');
  assert.notEqual(offlineManifest(directory, archivePath).release, first);
});

test('the worker carries the release, because browsers detect an update from its own bytes', testContext => {
  const directory = artifactDirectory(testContext);
  const release = writeOfflineManifest(directory, archivePath);
  assert.match(
    fileSystem.readFileSync(path.join(directory, 'sw.js'), 'utf8'),
    new RegExp(`^// Release ${release}\\.\\nworker`)
  );
  const moduleText = fileSystem.readFileSync(path.join(directory, 'offline-manifest.js'), 'utf8');
  assert.match(moduleText, new RegExp(`export const release = "${release}";`));
  assert.ok(!moduleText.includes('"sw.js"'));
});
