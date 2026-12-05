// Assembles the fixture or an explicit canonical archive preview; neither is a reviewed release.
import {copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {importCoreModule, resolveCoreRoot} from './core-root.mjs';
import {resolveContractsRoot} from './contracts-root.mjs';
import {resolveDataRoot} from './data-root.mjs';

const repositoryRoot = fileURLToPath(new URL('../../..', import.meta.url));
const applicationRoot = fileURLToPath(new URL('..', import.meta.url));
const releaseBuild = process.env.CORE_DEMO_RELEASE === '1';
const previewBuild = process.env.CORE_DEMO_PREVIEW === '1';
const {CANONICAL_ARCHIVE: archiveDirectory, CANONICAL_BUNDLE: bundleDirectory} = process.env;
if (releaseBuild && (previewBuild || archiveDirectory || bundleDirectory)) {
  throw new Error('A release build cannot use preview inputs.');
}
if (process.env.CORE_DEMO_VERIFY === '1' && (previewBuild || archiveDirectory || bundleDirectory)) {
  throw new Error('Verification cannot use preview inputs.');
}
if (!previewBuild && (archiveDirectory || bundleDirectory)) {
  throw new Error('Canonical preview inputs require an explicit preview build.');
}
if (previewBuild && (!archiveDirectory || !bundleDirectory)) {
  throw new Error('A preview requires CANONICAL_ARCHIVE and CANONICAL_BUNDLE.');
}
const outputDirectory = previewBuild ? previewOutput() : path.join(repositoryRoot, 'dist/core-demo');
const coreRoot = resolveCoreRoot({release: releaseBuild});
const dataRoot = resolveDataRoot(path.join(repositoryRoot, 'data'), {release: releaseBuild});
const contractsRoot = resolveContractsRoot();
if (releaseBuild) throw new Error('A release build cannot use the canonical test fixture.');

if (previewBuild) {
  await buildPreview();
} else {
  await buildFixture();
}

// Restrict destructive assembly to a dedicated worktree directory, including when a parent is a symlink.
function previewOutput() {
  const previewRoot = path.join(repositoryRoot, '.build/core-demo-previews');
  const output = path.resolve(applicationRoot, process.env.OUTPUT || path.join(previewRoot, 'current'));
  const relative = path.relative(previewRoot, output);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('The preview output must be separate, under .build/core-demo-previews/.');
  }
  let existing = output;
  while (!existsSync(existing)) existing = path.dirname(existing);
  if (realpathSync(existing) !== existing) throw new Error('The preview output must not traverse symlinks.');
  for (const input of [archiveDirectory, bundleDirectory]) {
    const resolvedInput = realpathSync(input);
    if (resolvedInput === output || resolvedInput.startsWith(`${output}${path.sep}`) ||
        output.startsWith(`${resolvedInput}${path.sep}`)) {
      throw new Error('The preview output must be separate from its inputs.');
    }
  }
  return output;
}

// Data validates and binds the archive to the bundle; a candidate stage additionally carries its report.
async function buildPreview() {
  const {copyMapData} = await import(pathToFileURL(path.join(dataRoot, 'tools/app-data.mjs')));
  const {assembleStaticApplication} = await importCoreModule('tools/assemble.mjs', coreRoot);
  const stageReport = path.join(bundleDirectory, 'stage-report.json');
  let temporaryDirectory;
  let sourceDirectory = bundleDirectory;
  try {
    if (existsSync(stageReport)) {
      mkdirSync(path.join(repositoryRoot, '.build'), {recursive: true});
      temporaryDirectory = mkdtempSync(path.join(repositoryRoot, '.build/core-demo-bundle-'));
      const sourceFiles = readdirSync(bundleDirectory).filter(filename => filename !== 'stage-report.json');
      for (const filename of sourceFiles) {
        copyFileSync(path.join(bundleDirectory, filename), path.join(temporaryDirectory, filename));
      }
      sourceDirectory = temporaryDirectory;
    }
    assembleStaticApplication(applicationRoot, outputDirectory);
    copyMapData(outputDirectory, {
      mode: 'canonical-v6', dataRoot, contractsDirectory: contractsRoot,
      canonicalArchiveDirectory: archiveDirectory, canonicalBundleDirectory: sourceDirectory
    });
  } finally {
    if (temporaryDirectory) rmSync(temporaryDirectory, {recursive: true, force: true});
  }
  console.log(`Built canonical preview at ${outputDirectory}`);
  console.log(`Serve with: cd "${outputDirectory}" && PYTHONPATH="${path.join(repositoryRoot, 'platform/tools')}" python3 -c 'from http.server import ThreadingHTTPServer; from serve import Handler; ThreadingHTTPServer(("127.0.0.1", 8000), Handler).serve_forever()'`);
}

async function buildFixture() {
  const fixtureDirectory = path.join(applicationRoot, 'tests/fixtures/canonical');
  const release = JSON.parse(readFileSync(path.join(fixtureDirectory, 'release.json')));
  if (release.fixture !== true || !/^montenegro-[a-f0-9]{16}\.pmtiles$/.test(release.archive.file)) {
    throw new Error('Invalid canonical fixture release metadata');
  }
  const archive = readFileSync(path.join(fixtureDirectory, release.archive.file));
  const digest = createHash('sha256').update(archive).digest('hex');
  if (digest !== release.archive.sha256 || archive.length !== release.archive.bytes) {
    throw new Error('Canonical fixture archive integrity check failed');
  }
  const {assembleStaticApplication} = await importCoreModule('tools/assemble.mjs', coreRoot);
  assembleStaticApplication(applicationRoot, outputDirectory);
  const dataDirectory = path.join(outputDirectory, 'data');
  mkdirSync(dataDirectory, {recursive: true});
  writeFileSync(path.join(dataDirectory, release.archive.file), archive);
  writeFileSync(path.join(dataDirectory, 'map.json'), JSON.stringify({archive: release.archive.file}));
  copyFileSync(path.join(fixtureDirectory, 'map-catalog.json'), path.join(dataDirectory, 'map-catalog.json'));
  copyFileSync(path.join(contractsRoot, 'place-visibility.json'), path.join(dataDirectory, 'place-visibility.json'));
  copyFileSync(path.join(dataRoot, 'sources/place-visibility-policy.json'), path.join(dataDirectory, 'place-visibility-policy.json'));
  cpSync(path.join(dataRoot, 'imagery/podgorica'), path.join(dataDirectory, 'satellite'), {
    recursive: true, filter: source => !source.endsWith('.md')
  });
  console.log(`Built dist/core-demo/ with canonical fixture (core from ${coreRoot})`);
}
