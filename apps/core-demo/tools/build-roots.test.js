import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {pinnedContractsRoot} from '../tests/pinned-contracts.mjs';
import {pinnedCoreRoot} from '../tests/pinned-core.mjs';
import {resolveDataRoot} from './data-root.mjs';

const applicationRoot = fileURLToPath(new URL('../', import.meta.url));
const repositoryRoot = path.resolve(applicationRoot, '..', '..');
const tools = ['build.mjs', 'contracts-root.mjs', 'core-root.mjs', 'data-root.mjs'];
const helpers = ['pinned-contracts.mjs', 'pinned-core.mjs', 'pinned-data.mjs'];

// Builds a throwaway app so an explicit candidate package root is distinguishable from its declared pins.
function createFixture(t) {
  const root = fileSystem.mkdtempSync(path.join(operatingSystem.tmpdir(), 'core-demo-roots-'));
  t.after(() => fileSystem.rmSync(root, {recursive: true, force: true}));
  const app = path.join(root, 'apps/core-demo');
  fileSystem.mkdirSync(path.join(app, 'tools'), {recursive: true});
  fileSystem.mkdirSync(path.join(app, 'tests'), {recursive: true});
  for (const directory of ['public', 'src']) {
    fileSystem.cpSync(path.join(applicationRoot, directory), path.join(app, directory), {recursive: true});
  }
  for (const name of tools) {
    fileSystem.copyFileSync(path.join(applicationRoot, 'tools', name), path.join(app, 'tools', name));
  }
  for (const name of helpers) {
    fileSystem.copyFileSync(path.join(applicationRoot, 'tests', name), path.join(app, 'tests', name));
  }
  fileSystem.copyFileSync(path.join(applicationRoot, 'package.json'), path.join(app, 'package.json'));
  fileSystem.symlinkSync(path.join(applicationRoot, 'node_modules'), path.join(app, 'node_modules'), 'dir');
  fileSystem.symlinkSync(path.join(repositoryRoot, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  return {app, root, output: path.join(root, 'dist/core-demo')};
}

function runBuild(fixture, environment = {}) {
  return spawnSync(process.execPath, [path.join(fixture.app, 'tools/build.mjs')], {
    cwd: fixture.root,
    encoding: 'utf8',
    env: {...process.env, ...environment}
  });
}

test('a build copies the reviewed canonical artifact from its data package', t => {
  const fixture = createFixture(t);
  const result = runBuild(fixture);
  assert.equal(result.status, 0, `${result.stdout ?? ''}${result.stderr ?? ''}`);
  const dataRoot = resolveDataRoot();
  const release = JSON.parse(fileSystem.readFileSync(path.join(dataRoot, 'artifacts/release.json')));
  const map = JSON.parse(fileSystem.readFileSync(path.join(fixture.output, 'data/map.json')));
  assert.equal(map.archive, release.archive.file);
  assert.equal(
    fileSystem.readFileSync(path.join(fixture.output, 'data', map.archive)).toString('hex'),
    fileSystem.readFileSync(path.join(dataRoot, 'artifacts', release.archive.file)).toString('hex')
  );
  assert.deepEqual(
    JSON.parse(fileSystem.readFileSync(path.join(fixture.output, 'data/map-catalog.json'))),
    JSON.parse(fileSystem.readFileSync(path.join(dataRoot, 'artifacts/map-catalog.json')))
  );
});

test('a build rejects invalid archive metadata, checksums and byte counts', t => {
  const fixture = createFixture(t);
  const dataRoot = fileSystem.mkdtempSync(path.join(operatingSystem.tmpdir(), 'core-demo-invalid-data-'));
  t.after(() => fileSystem.rmSync(dataRoot, {recursive: true, force: true}));
  const artifactDirectory = path.join(dataRoot, 'artifacts');
  fileSystem.mkdirSync(artifactDirectory, {recursive: true});
  const archive = Buffer.from('canonical archive');
  const archiveFile = 'montenegro-0123456789abcdef.pmtiles';
  fileSystem.writeFileSync(path.join(artifactDirectory, archiveFile), archive);
  const checksum = createHash('sha256').update(archive).digest('hex');
  const invalidReleaseMetadata = [
    ['archive path', '../outside.pmtiles', checksum, archive.length, /Invalid canonical map archive metadata/],
    ['checksum', archiveFile, '0'.repeat(64), archive.length, /Canonical map archive integrity check failed/],
    ['byte count', archiveFile, checksum, archive.length + 1, /Canonical map archive integrity check failed/]
  ];

  for (const [field, file, sha256, bytes, expectedError] of invalidReleaseMetadata) {
    fileSystem.writeFileSync(
      path.join(artifactDirectory, 'release.json'),
      JSON.stringify({archive: {file, sha256, bytes}})
    );
    const result = runBuild(fixture, {MAP_DATA_ROOT: dataRoot});
    assert.notEqual(result.status, 0, `invalid ${field} must fail the build`);
    assert.match(result.stderr, expectedError, field);
  }
});

test('a build accepts explicit package roots for package review', t => {
  const fixture = createFixture(t);
  const dataRoot = process.env.MAP_DATA_ROOT || resolveDataRoot();
  const result = runBuild(fixture, {
    MAP_CORE_ROOT: pinnedCoreRoot,
    MAP_CONTRACTS_ROOT: pinnedContractsRoot,
    MAP_DATA_ROOT: dataRoot
  });
  assert.equal(result.status, 0, `${result.stdout ?? ''}${result.stderr ?? ''}`);
  assert.ok(fileSystem.existsSync(path.join(fixture.output, 'data/map-catalog.json')));
});

test('all build and browser targets use the package resolvers', () => {
  const makefile = fileSystem.readFileSync(path.join(applicationRoot, 'Makefile'), 'utf8');
  assert.doesNotMatch(makefile, /MAP_(?:CORE|DATA|CONTRACTS)_ROOT/);
  assert.doesNotMatch(makefile, /^(?:preview|build-release):/m);
  const appPackage = JSON.parse(fileSystem.readFileSync(path.join(applicationRoot, 'package.json'), 'utf8'));
  assert.equal(appPackage.scripts.build, 'node tools/build.mjs');
  assert.equal(appPackage.scripts['pretest:e2e'], 'npm run build');
  const buildSource = fileSystem.readFileSync(path.join(applicationRoot, 'tools/build.mjs'), 'utf8');
  assert.match(buildSource, /const coreRoot = resolveCoreRoot\(\)/);
  assert.match(buildSource, /const dataRoot = resolveDataRoot\(\)/);
  assert.match(buildSource, /const contractsRoot = resolveContractsRoot\(\)/);
  assert.doesNotMatch(buildSource, /tests\/fixtures\/canonical/);
});
