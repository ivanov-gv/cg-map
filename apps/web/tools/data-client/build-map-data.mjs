import fileSystem from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {buildLocateView, locateSourceFilenames} from './locate-view.mjs';

const sourceDirectoryName = 'sources';
const artifactsDirectoryName = 'artifacts';
const dataDirectoryName = 'data';
const imageryDirectoryName = 'imagery/podgorica';
const releaseFilename = 'release.json';
const mapCatalogFilename = 'map-catalog.json';
const archiveFilenamePattern = /^montenegro-[a-f0-9]{16}\.pmtiles$/;
const visibilityConfigFilename = 'place-visibility.json';
const mapMetadataFilename = 'map.json';
const transitRoutesFilename = 'transit-routes.json';
const placesFilename = 'places.geojson';
const busStopsViewFilename = 'bus-stops.geojson';
const provenanceFilename = 'provenance.json';
const locateViewFilename = 'locate-view.json';

// Returns a sorted GeoJSON view of bus-stop places, or throws when none exist.
function buildBusStopsView(places) {
  const busStopPlaces = places.features.filter(({properties}) => properties.highway === 'bus_stop');
  if (busStopPlaces.length === 0) throw new Error(`No bus-stop places found in ${placesFilename}`);

  const features = busStopPlaces
    .sort((first, second) => first.properties.entityId.localeCompare(second.properties.entityId))
    .map(({geometry, properties}) => {
      const stopProperties = {entityId: properties.entityId};
      if (properties.name !== undefined) stopProperties.name = properties.name;
      if (properties['name:en'] !== undefined) stopProperties['name:en'] = properties['name:en'];
      return {type: 'Feature', geometry, properties: stopProperties};
    });
  return {type: 'FeatureCollection', features};
}

// Data validates before publishing; consumers copy this reviewed release instead of rerunning its producer validation.
export function copyWebMapData({outputDirectory, dataRoot, contractsRoot}) {
  const sourceDirectory = path.join(dataRoot, sourceDirectoryName);
  const dataDirectory = path.join(outputDirectory, dataDirectoryName);
  const artifactsDirectory = path.join(dataRoot, artifactsDirectoryName);
  const release = JSON.parse(fileSystem.readFileSync(path.join(artifactsDirectory, releaseFilename), 'utf8'));
  const archiveMetadata = release?.archive;
  if (
    !archiveFilenamePattern.test(archiveMetadata?.file) ||
    !/^[a-f0-9]{64}$/.test(archiveMetadata.sha256) ||
    !Number.isSafeInteger(archiveMetadata.bytes) ||
    archiveMetadata.bytes <= 0
  ) {
    throw new Error('Invalid canonical map archive metadata');
  }

  const archiveBytes = fileSystem.readFileSync(path.join(artifactsDirectory, archiveMetadata.file));
  const digest = createHash('sha256').update(archiveBytes).digest('hex');
  if (digest !== archiveMetadata.sha256 || archiveBytes.length !== archiveMetadata.bytes) {
    throw new Error('Canonical map archive integrity check failed');
  }
  const places = JSON.parse(fileSystem.readFileSync(path.join(sourceDirectory, placesFilename), 'utf8'));
  const busStopsView = buildBusStopsView(places);

  fileSystem.mkdirSync(dataDirectory, {recursive: true});
  fileSystem.writeFileSync(path.join(dataDirectory, archiveMetadata.file), archiveBytes);
  fileSystem.writeFileSync(path.join(dataDirectory, mapMetadataFilename), JSON.stringify({archive: archiveMetadata}));
  fileSystem.copyFileSync(
    path.join(artifactsDirectory, mapCatalogFilename),
    path.join(dataDirectory, mapCatalogFilename)
  );
  fileSystem.copyFileSync(
    path.join(contractsRoot, visibilityConfigFilename),
    path.join(dataDirectory, visibilityConfigFilename)
  );
  fileSystem.copyFileSync(
    path.join(sourceDirectory, 'place-visibility-policy.json'),
    path.join(dataDirectory, 'place-visibility-policy.json')
  );
  fileSystem.cpSync(path.join(dataRoot, imageryDirectoryName), path.join(dataDirectory, 'satellite'), {
    recursive: true,
    filter: source => !source.endsWith('.md')
  });

  const locateSources = new Map(
    locateSourceFilenames.map(filename => [
      filename,
      JSON.parse(fileSystem.readFileSync(path.join(sourceDirectory, filename), 'utf8'))
    ])
  );
  locateSources.set(
    mapCatalogFilename,
    JSON.parse(fileSystem.readFileSync(path.join(dataDirectory, mapCatalogFilename), 'utf8'))
  );
  const locateView = buildLocateView(locateSources);
  fileSystem.writeFileSync(path.join(dataDirectory, locateViewFilename), JSON.stringify(locateView));
  fileSystem.copyFileSync(
    path.join(sourceDirectory, transitRoutesFilename),
    path.join(dataDirectory, transitRoutesFilename)
  );
  fileSystem.writeFileSync(path.join(dataDirectory, busStopsViewFilename), JSON.stringify(busStopsView));
}

// Reads only the release provenance used by the Web offline manifest.
export function readWebProvenance(dataRoot) {
  const provenancePath = path.join(dataRoot, sourceDirectoryName, provenanceFilename);
  return JSON.parse(fileSystem.readFileSync(provenancePath, 'utf8'));
}
