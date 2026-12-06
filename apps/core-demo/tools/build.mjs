// Assembles the approved canonical map from the packages this app pins.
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
const coreRoot = resolveCoreRoot();
const dataRoot = resolveDataRoot();
const contractsRoot = resolveContractsRoot();
await buildCanonicalMap();

// Copies the reviewed artifact and companion inputs from the app's pinned packages.
async function buildCanonicalMap() {
  const release = JSON.parse(readFileSync(path.join(dataRoot, 'artifacts/release.json')));
  const archiveMetadata = release?.archive;
  if (
    !/^montenegro-[a-f0-9]{16}\.pmtiles$/.test(archiveMetadata?.file) ||
    !/^[a-f0-9]{64}$/.test(archiveMetadata.sha256) ||
    !Number.isSafeInteger(archiveMetadata.bytes) ||
    archiveMetadata.bytes <= 0
  ) {
    throw new Error('Invalid canonical map archive metadata');
  }
  const archive = readFileSync(path.join(dataRoot, 'artifacts', archiveMetadata.file));
  const digest = createHash('sha256').update(archive).digest('hex');
  if (digest !== archiveMetadata.sha256 || archive.length !== archiveMetadata.bytes) {
    throw new Error('Canonical map archive integrity check failed');
  }
  const {assembleStaticApplication} = await importCoreModule('tools/assemble.mjs', coreRoot);
  assembleStaticApplication(applicationRoot, outputDirectory);
  const dataDirectory = path.join(outputDirectory, 'data');
  mkdirSync(dataDirectory, {recursive: true});
  writeFileSync(path.join(dataDirectory, archiveMetadata.file), archive);
  writeFileSync(path.join(dataDirectory, 'map.json'), JSON.stringify({archive: archiveMetadata.file}));
  copyFileSync(path.join(dataRoot, 'artifacts/map-catalog.json'), path.join(dataDirectory, 'map-catalog.json'));
  copyFileSync(path.join(contractsRoot, 'place-visibility.json'), path.join(dataDirectory, 'place-visibility.json'));
  copyFileSync(path.join(dataRoot, 'sources/place-visibility-policy.json'), path.join(dataDirectory, 'place-visibility-policy.json'));
  cpSync(path.join(dataRoot, 'imagery/podgorica'), path.join(dataDirectory, 'satellite'), {
    recursive: true, filter: source => !source.endsWith('.md')
  });
  console.log(`Built dist/core-demo/ from pinned packages (core from ${coreRoot})`);
}
