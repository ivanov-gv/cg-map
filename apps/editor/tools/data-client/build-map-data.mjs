// The only Editor build adapter that knows how the pinned map-data package is laid out.
import fileSystem from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const canonicalSourceDirectory = 'sources';
const editorBundleDirectory = 'editor-bundle';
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
  } finally {
    fileSystem.rmSync(canonicalSources, {recursive: true, force: true});
  }
  return readVerifiedRelease(dataRoot).release;
}
