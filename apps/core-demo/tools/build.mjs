// Assembles the concept app with a synthetic archive until a reviewed canonical release is available.
import {copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {importCoreModule, resolveCoreRoot} from './core-root.mjs';
import {resolveContractsRoot} from './contracts-root.mjs';
import {resolveDataRoot} from './data-root.mjs';

const repositoryRoot = fileURLToPath(new URL('../../..', import.meta.url));
const applicationRoot = fileURLToPath(new URL('..', import.meta.url));
const outputDirectory = path.join(repositoryRoot, 'dist/core-demo');
const releaseBuild = process.env.CORE_DEMO_RELEASE === '1';
const coreRoot = resolveCoreRoot({release: releaseBuild});
const dataRoot = resolveDataRoot(path.join(repositoryRoot, 'data'), {release: releaseBuild});
const contractsRoot = resolveContractsRoot();
if (releaseBuild) throw new Error('A release build cannot use the canonical test fixture.');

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
