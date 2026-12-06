// The only Editor build adapter that knows how the pinned map-data package is laid out.
import fileSystem from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {canonicalEditingRules} from '../../src/data-client/editing-rules.js';

const canonicalSourceDirectory = 'sources';
const editorBundleDirectory = 'editor-bundle';
const editingRulesFilename = 'editing-rules.json';
const visibilityConfigFilename = 'place-visibility.json';

// Copies the checked application view and canonical source bundle from the exact pinned packages.
export async function copyEditorMapData({outputDirectory, dataRoot, contractsRoot}) {
  const appDataURL = pathToFileURL(path.join(dataRoot, 'tools/app-data.mjs')).href;
  const editorBundleURL = pathToFileURL(path.join(dataRoot, 'tools/editor-bundle.mjs')).href;
  const tileLayersURL = pathToFileURL(path.join(dataRoot, 'tools/canonical-tile-layers.mjs')).href;
  const {copyMapData, readVerifiedRelease} = await import(appDataURL);
  const {writeCanonicalBundle} = await import(editorBundleURL);
  const {CANONICAL_SOURCE_FILES} = await import(tileLayersURL);
  const sourceDirectory = path.join(dataRoot, canonicalSourceDirectory);
  const canonicalSources = path.join(outputDirectory, '.canonical-source');
  const dataDirectory = path.join(outputDirectory, 'data');

  fileSystem.mkdirSync(canonicalSources);
  for (const filename of CANONICAL_SOURCE_FILES) {
    fileSystem.copyFileSync(path.join(sourceDirectory, filename), path.join(canonicalSources, filename));
  }
  try {
    copyMapData(outputDirectory, {
      dataRoot,
      canonicalSourceDirectory: canonicalSources,
      contractsDirectory: contractsRoot
    });
    fileSystem.copyFileSync(
      path.join(contractsRoot, visibilityConfigFilename),
      path.join(dataDirectory, visibilityConfigFilename)
    );
    writeCanonicalBundle(canonicalSources, path.join(dataDirectory, editorBundleDirectory), contractsRoot);
    const manifestPath = path.join(dataDirectory, editorBundleDirectory, 'manifest.json');
    const manifestText = fileSystem.readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(manifestText);
    const contractRulesPath = path.join(contractsRoot, 'editor-layers.json');
    const contractRulesText = fileSystem.readFileSync(contractRulesPath, 'utf8');
    const contractRules = JSON.parse(contractRulesText);
    const editingRules = canonicalEditingRules(manifest, contractRules);
    fileSystem.writeFileSync(
      path.join(dataDirectory, editingRulesFilename),
      `${JSON.stringify(editingRules, null, 2)}\n`
    );
  } finally {
    fileSystem.rmSync(canonicalSources, {recursive: true, force: true});
  }
  return readVerifiedRelease(dataRoot).release;
}
