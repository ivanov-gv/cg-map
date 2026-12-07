// The only Editor build adapter that knows how the pinned map-data package is laid out.
import fileSystem from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {canonicalEditingRules} from '../../src/data-client/editing-rules.js';

const editorBundleDirectory = 'editor-bundle';
const editingRulesFilename = 'editing-rules.json';
const visibilityConfigFilename = 'place-visibility.json';

// Copies reviewed release assets and the pinned source bytes without rerunning Data's Python validation pipeline.
export async function copyEditorMapData({outputDirectory, dataRoot, contractsRoot}) {
  const tileLayersURL = pathToFileURL(path.join(dataRoot, 'tools/canonical-tile-layers.mjs')).href;
  const {CANONICAL_SOURCE_FILES} = await import(tileLayersURL);
  const dataDirectory = path.join(outputDirectory, 'data');
  const sourceDirectory = path.join(dataRoot, 'sources');
  const release = JSON.parse(fileSystem.readFileSync(path.join(dataRoot, 'artifacts/release.json'), 'utf8'));
  const archiveMetadata = release?.archive;
  if (
    !/^montenegro-[a-f0-9]{16}\.pmtiles$/.test(archiveMetadata?.file) ||
    !/^[a-f0-9]{64}$/.test(archiveMetadata.sha256) ||
    !Number.isSafeInteger(archiveMetadata.bytes) ||
    archiveMetadata.bytes <= 0
  ) {
    throw new Error('Invalid canonical map archive metadata');
  }
  const archiveBytes = fileSystem.readFileSync(path.join(dataRoot, 'artifacts', archiveMetadata.file));
  const archiveHash = createHash('sha256').update(archiveBytes).digest('hex');
  if (archiveHash !== archiveMetadata.sha256 || archiveBytes.length !== archiveMetadata.bytes) {
    throw new Error('Canonical map archive integrity check failed');
  }
  const sourceHashes = release.source?.canonicalDocumentHashes;
  if (!sourceHashes || Object.keys(sourceHashes).length !== CANONICAL_SOURCE_FILES.length) {
    throw new Error('Reviewed release is missing canonical source hashes');
  }

  fileSystem.mkdirSync(dataDirectory, {recursive: true});
  fileSystem.writeFileSync(path.join(dataDirectory, release.archive.file), archiveBytes);
  fileSystem.writeFileSync(path.join(dataDirectory, 'map.json'), JSON.stringify({archive: release.archive.file}));
  fileSystem.copyFileSync(path.join(dataRoot, 'artifacts/map-catalog.json'), path.join(dataDirectory, 'map-catalog.json'));
  fileSystem.copyFileSync(
    path.join(contractsRoot, visibilityConfigFilename),
    path.join(dataDirectory, visibilityConfigFilename)
  );
  fileSystem.copyFileSync(
    path.join(sourceDirectory, 'place-visibility-policy.json'),
    path.join(dataDirectory, 'place-visibility-policy.json')
  );
  fileSystem.cpSync(path.join(dataRoot, 'imagery/podgorica'), path.join(dataDirectory, 'satellite'), {
    recursive: true,
    filter: source => !source.endsWith('.md')
  });

  const manifest = writeEditorBundle(sourceDirectory, path.join(dataDirectory, editorBundleDirectory),
    CANONICAL_SOURCE_FILES, sourceHashes);
  const contractRules = JSON.parse(fileSystem.readFileSync(path.join(contractsRoot, 'editor-layers.json'), 'utf8'));
  const editingRules = canonicalEditingRules(manifest, contractRules);
  fileSystem.writeFileSync(
    path.join(dataDirectory, editingRulesFilename),
    `${JSON.stringify(editingRules, null, 2)}\n`
  );
  return release;
}

function writeEditorBundle(sourceDirectory, outputDirectory, filenames, expectedHashes) {
  fileSystem.mkdirSync(outputDirectory, {recursive: true});
  const layers = [];
  for (const filename of filenames) {
    const bytes = fileSystem.readFileSync(path.join(sourceDirectory, filename));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (sha256 !== expectedHashes[filename]) throw new Error(`Reviewed source integrity check failed: ${filename}`);

    let document;
    try {
      document = JSON.parse(bytes.toString('utf8'));
    } catch (error) {
      throw new Error(`${filename}: reviewed source is not valid JSON`, {cause: error});
    }
    const recordCollections = Array.isArray(document.features)
      ? [document.features]
      : Object.values(document).filter(Array.isArray);
    const featureCount = recordCollections.reduce((total, records) => total + records.length, 0);
    fileSystem.writeFileSync(path.join(outputDirectory, filename), bytes);
    layers.push({filename, sha256, bytes: bytes.length, featureCount});
  }
  const manifest = {version: 6, layers};
  fileSystem.writeFileSync(path.join(outputDirectory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}
