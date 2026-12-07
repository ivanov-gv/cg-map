import fileSystem from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildLocateView, locateSourceFilenames} from './locate-view.mjs';

const sourceDirectoryName = 'sources';
const canonicalSourceDirectoryName = '.canonical-source';
const dataDirectoryName = 'data';
const appDataToolFilename = 'tools/app-data.mjs';
const canonicalLayersToolFilename = 'tools/canonical-tile-layers.mjs';
const visibilityConfigFilename = 'place-visibility.json';
const mapMetadataFilename = 'map.json';
const transitRoutesFilename = 'transit-routes.json';
const transportStopsFilename = 'transport-stops.geojson';
const provenanceFilename = 'provenance.json';
const locateViewFilename = 'locate-view.json';
// Copies Web's runtime data views from the exact pinned Data and Contracts packages.
export async function copyWebMapData({outputDirectory, dataRoot, contractsRoot}) {
  const appDataURL = pathToFileURL(path.join(dataRoot, appDataToolFilename)).href;
  const canonicalLayersURL = pathToFileURL(path.join(dataRoot, canonicalLayersToolFilename)).href;
  const {copyMapData, readVerifiedRelease} = await import(appDataURL);
  const {CANONICAL_SOURCE_FILES} = await import(canonicalLayersURL);
  const sourceDirectory = path.join(dataRoot, sourceDirectoryName);
  const canonicalSourceDirectory = path.join(outputDirectory, canonicalSourceDirectoryName);
  const dataDirectory = path.join(outputDirectory, dataDirectoryName);
  const {release} = readVerifiedRelease(dataRoot);

  fileSystem.mkdirSync(canonicalSourceDirectory);
  try {
    for (const filename of CANONICAL_SOURCE_FILES) {
      fileSystem.copyFileSync(path.join(sourceDirectory, filename), path.join(canonicalSourceDirectory, filename));
    }
    copyMapData(outputDirectory, {
      dataRoot,
      canonicalSourceDirectory,
      contractsDirectory: contractsRoot
    });
    const locateSources = new Map(
      locateSourceFilenames.map(filename => [
        filename,
        JSON.parse(fileSystem.readFileSync(path.join(canonicalSourceDirectory, filename), 'utf8'))
      ])
    );
    locateSources.set(
      'map-catalog.json',
      JSON.parse(fileSystem.readFileSync(path.join(dataDirectory, 'map-catalog.json'), 'utf8'))
    );
    const locateView = buildLocateView(locateSources);
    fileSystem.writeFileSync(path.join(dataDirectory, locateViewFilename), JSON.stringify(locateView));
    fileSystem.writeFileSync(path.join(dataDirectory, mapMetadataFilename), JSON.stringify({archive: release.archive}));
    fileSystem.copyFileSync(
      path.join(contractsRoot, visibilityConfigFilename),
      path.join(dataDirectory, visibilityConfigFilename)
    );
    for (const filename of [transitRoutesFilename, transportStopsFilename]) {
      fileSystem.copyFileSync(path.join(sourceDirectory, filename), path.join(dataDirectory, filename));
    }
  } finally {
    fileSystem.rmSync(canonicalSourceDirectory, {recursive: true, force: true});
  }
}

// Reads only the release provenance used by the Web offline manifest.
export function readWebProvenance(dataRoot) {
  const provenancePath = path.join(dataRoot, sourceDirectoryName, provenanceFilename);
  return JSON.parse(fileSystem.readFileSync(provenancePath, 'utf8'));
}
