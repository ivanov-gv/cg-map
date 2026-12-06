import test from 'node:test';
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {pinnedContractsRoot} from '../tests/pinned-contracts.mjs';
import {pinnedCoreRoot} from '../tests/pinned-core.mjs';
import {pinnedDataRoot, readPinnedSource} from '../tests/pinned-data.mjs';

const applicationRoot = fileURLToPath(new URL('../', import.meta.url));
const repositoryRoot = path.resolve(applicationRoot, '..', '..');
const tools = ['build.mjs', 'contracts-root.mjs', 'core-root.mjs', 'data-root.mjs'];
const helpers = ['pinned-contracts.mjs', 'pinned-core.mjs', 'pinned-data.mjs'];

// A throwaway project beside the app's pins: a local core is distinguishable from the core the pins resolve to.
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
  fileSystem.cpSync(path.join(applicationRoot, 'tests/fixtures'), path.join(app, 'tests/fixtures'), {recursive: true});
  fileSystem.copyFileSync(path.join(applicationRoot, 'package.json'), path.join(app, 'package.json'));
  const localCore = path.join(root, 'packages/map-core');
  fileSystem.cpSync(path.join(repositoryRoot, 'packages/map-core'), localCore, {recursive: true});
  fileSystem.symlinkSync(path.join(applicationRoot, 'node_modules'), path.join(app, 'node_modules'), 'dir');
  fileSystem.symlinkSync(path.join(repositoryRoot, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  const environment = {...process.env, MAP_DATA_ROOT: pinnedDataRoot, MAP_CONTRACTS_ROOT: pinnedContractsRoot};
  delete environment.MAP_CORE_ROOT;
  delete environment.CORE_DEMO_RELEASE;
  delete environment.CORE_DEMO_VERIFY;
  delete environment.CORE_DEMO_PREVIEW;
  delete environment.CANONICAL_ARCHIVE;
  delete environment.CANONICAL_BUNDLE;
  delete environment.OUTPUT;
  return {app, environment, localCore, output: path.join(root, 'dist/core-demo'), root};
}

function runFixtureBuild(fixture, extraEnvironment = {}) {
  return spawnSync(process.execPath, [path.join(fixture.app, 'tools/build.mjs')], {
    cwd: fixture.root,
    encoding: 'utf8',
    env: {...fixture.environment, ...extraEnvironment}
  });
}

test('a default build takes map-core from this commit and carries the data policy', t => {
  const fixture = createFixture(t);
  fileSystem.appendFileSync(path.join(fixture.localCore, 'src/index.js'), '\nexport const localCoreMarker = true;\n');
  const result = runFixtureBuild(fixture);
  assert.equal(result.status, 0, `${result.stdout ?? ''}${result.stderr ?? ''}`);
  const builtCore = fileSystem.readFileSync(path.join(fixture.output, 'map-core/index.js'), 'utf8');
  assert.match(builtCore, /localCoreMarker/);
  assert.deepEqual(
    JSON.parse(fileSystem.readFileSync(path.join(fixture.output, 'data/place-visibility-policy.json'), 'utf8')),
    JSON.parse(readPinnedSource('place-visibility-policy.json'))
  );
  const metadata = JSON.parse(fileSystem.readFileSync(path.join(fixture.output, 'data/map.json'), 'utf8'));
  const archive = fileSystem.readFileSync(path.join(fixture.output, 'data', metadata.archive));
  assert.equal(archive.subarray(0, 7).toString(), 'PMTiles');
  const catalog = JSON.parse(fileSystem.readFileSync(path.join(fixture.output, 'data/map-catalog.json'), 'utf8'));
  assert.ok(catalog.entities.some(entity => entity.entityId === 'way/300' && entity.facts.amenity === 'cafe'));
});

test('a release build refuses core, data and contracts roots outside its pins', t => {
  const fixture = createFixture(t);
  const pinnedEnvironment = {
    CORE_DEMO_RELEASE: '1',
    MAP_CORE_ROOT: pinnedCoreRoot,
    MAP_DATA_ROOT: pinnedDataRoot,
    MAP_CONTRACTS_ROOT: pinnedContractsRoot
  };
  const rejectedRoots = [
    ['MAP_CORE_ROOT', fixture.localCore, /release build must bundle the pinned @ivanov-gv\/map-core/],
    ['MAP_DATA_ROOT', path.join(fixture.root, 'data'), /release build must bundle the pinned @ivanov-gv\/map-data/],
    [
      'MAP_CONTRACTS_ROOT',
      path.join(fixture.root, 'other-contracts'),
      /release build must bundle the pinned @ivanov-gv\/map-contracts/
    ]
  ];
  for (const [name, value, expectedError] of rejectedRoots) {
    const result = runFixtureBuild(fixture, {...pinnedEnvironment, [name]: value});
    assert.notEqual(result.status, 0, `${result.stdout ?? ''}${result.stderr ?? ''}`);
    assert.match(result.stderr, expectedError);
  }
  const release = runFixtureBuild(fixture, pinnedEnvironment);
  assert.notEqual(release.status, 0);
  assert.match(release.stderr, /release build cannot use the canonical test fixture/);
});

test('test targets and the browser suite build from every pin', () => {
  const makefile = fileSystem.readFileSync(path.join(applicationRoot, 'Makefile'), 'utf8');
  assert.match(makefile, /^verify test e2e e2e-built build-release: export MAP_CORE_ROOT = /m);
  assert.match(makefile, /^build-release:\n\tCORE_DEMO_RELEASE=1 npm run build$/m);
  const appPackage = JSON.parse(fileSystem.readFileSync(path.join(applicationRoot, 'package.json'), 'utf8'));
  assert.match(appPackage.scripts['pretest:e2e'], /MAP_CORE_ROOT="\$\(node tests\/pinned-core\.mjs\)"/);
  const browserConfig = fileSystem.readFileSync(path.join(applicationRoot, 'playwright.config.mjs'), 'utf8');
  assert.match(browserConfig, /MAP_CORE_ROOT \?\?= pinnedCoreRoot/);
  const buildSource = fileSystem.readFileSync(path.join(applicationRoot, 'tools/build.mjs'), 'utf8');
  assert.match(buildSource, /importCoreModule\('tools\/assemble\.mjs', coreRoot\)/);
  assert.doesNotMatch(buildSource, /from '@ivanov-gv\/map-core\/tools\/assemble\.mjs'/);
});

test('preview requires both inputs, isolates output, and is refused by release builds', t => {
  const fixture = createFixture(t);
  const preview = {CORE_DEMO_PREVIEW: '1', CANONICAL_ARCHIVE: '/missing/archive', CANONICAL_BUNDLE: '/missing/bundle'};
  for (const missing of ['CANONICAL_ARCHIVE', 'CANONICAL_BUNDLE']) {
    const result = runFixtureBuild(fixture, {...preview, [missing]: ''});
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /preview requires CANONICAL_ARCHIVE and CANONICAL_BUNDLE/);
  }
  const release = runFixtureBuild(fixture, {...preview, CORE_DEMO_RELEASE: '1'});
  assert.notEqual(release.status, 0);
  assert.match(release.stderr, /release build cannot use preview inputs/);
  const unsafeOutput = runFixtureBuild(fixture, {...preview, OUTPUT: fixture.output});
  assert.notEqual(unsafeOutput.status, 0);
  assert.match(unsafeOutput.stderr, /preview output must be separate/);
  const implicit = runFixtureBuild(fixture, {CANONICAL_ARCHIVE: '/missing/archive'});
  assert.notEqual(implicit.status, 0);
  assert.match(implicit.stderr, /preview inputs require an explicit preview build/);
  const verification = runFixtureBuild(fixture, {...preview, CORE_DEMO_VERIFY: '1'});
  assert.notEqual(verification.status, 0);
  assert.match(verification.stderr, /Verification cannot use preview inputs/);
  const makefile = fileSystem.readFileSync(path.join(applicationRoot, 'Makefile'), 'utf8');
  assert.match(makefile, /^preview:\n/m);
  assert.doesNotMatch(makefile, /^verify:.*\bpreview\b/m);
  const target = spawnSync('make', ['preview', 'CANONICAL_ARCHIVE=', 'CANONICAL_BUNDLE=/missing/bundle'], {
    cwd: applicationRoot, encoding: 'utf8', env: fixture.environment
  });
  assert.notEqual(target.status, 0);
  assert.match(target.stderr, /preview requires CANONICAL_ARCHIVE and CANONICAL_BUNDLE/);
});

test('preview passes an explicit archive and candidate documents to Data without using the fixture', t => {
  const fixture = createFixture(t);
  const dataRoot = path.join(fixture.root, 'data');
  const archive = path.join(fixture.root, 'archive');
  const bundle = path.join(fixture.root, 'candidate');
  fileSystem.mkdirSync(path.join(dataRoot, 'tools'), {recursive: true});
  fileSystem.mkdirSync(archive);
  fileSystem.mkdirSync(bundle);
  fileSystem.writeFileSync(path.join(bundle, 'stage-report.json'), '{}');
  fileSystem.writeFileSync(path.join(bundle, 'places.geojson'), 'candidate bytes');
  fileSystem.writeFileSync(path.join(dataRoot, 'tools/app-data.mjs'), `
    import fs from 'node:fs';
    import path from 'node:path';
    export function copyMapData(output, options) {
      fs.writeFileSync(path.join(output, 'preview-options.json'), JSON.stringify({
        ...options, source: fs.readFileSync(path.join(options.canonicalBundleDirectory, 'places.geojson'), 'utf8'),
        files: fs.readdirSync(options.canonicalBundleDirectory)
      }));
    }
  `);
  const result = runFixtureBuild(fixture, {
    CORE_DEMO_PREVIEW: '1', CANONICAL_ARCHIVE: archive, CANONICAL_BUNDLE: bundle, MAP_DATA_ROOT: dataRoot
  });
  assert.equal(result.status, 0, `${result.stdout ?? ''}${result.stderr ?? ''}`);
  const output = path.join(fixture.root, '.build/core-demo-previews/current');
  const options = JSON.parse(fileSystem.readFileSync(path.join(output, 'preview-options.json'), 'utf8'));
  assert.equal(options.mode, 'canonical-v6');
  assert.equal(options.canonicalArchiveDirectory, archive);
  assert.equal(options.contractsDirectory, pinnedContractsRoot);
  assert.equal(options.source, 'candidate bytes');
  assert.deepEqual(options.files, ['places.geojson']);
  assert.equal(fileSystem.existsSync(options.canonicalBundleDirectory), false);
  assert.equal(fileSystem.existsSync(fixture.output), false);
  assert.equal(fileSystem.existsSync(path.join(bundle, 'stage-report.json')), true);
});
