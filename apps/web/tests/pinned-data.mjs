// The one place web tests resolve map data. npm resolves this through the exact pinned devDependency, so a change to
// this repository's data/ folder cannot change a test without an intentional pin bump.
import fileSystem from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';

const require = createRequire(import.meta.url);
export const pinnedDataRoot = path.dirname(require.resolve('@ivanov-gv/map-data/package.json'));

export function readPinnedSource(filename) {
  return fileSystem.readFileSync(path.join(pinnedDataRoot, 'sources', filename), 'utf8');
}

export function readPinnedBusStopView() {
  const places = JSON.parse(readPinnedSource('places.geojson'));
  const features = places.features
    .filter(({properties}) => properties.highway === 'bus_stop')
    .sort((first, second) => first.properties.entityId.localeCompare(second.properties.entityId))
    .map(({geometry, properties}) => {
      const stopProperties = {entityId: properties.entityId};
      if (properties.name !== undefined) stopProperties.name = properties.name;
      if (properties['name:en'] !== undefined) stopProperties['name:en'] = properties['name:en'];
      return {type: 'Feature', geometry, properties: stopProperties};
    });
  return {type: 'FeatureCollection', features};
}

export function readPinnedArtifact(filename) {
  return fileSystem.readFileSync(path.join(pinnedDataRoot, 'artifacts', filename), 'utf8');
}

export function readPinnedFixture(filename) {
  return fileSystem.readFileSync(path.join(pinnedDataRoot, 'tests/fixtures', filename), 'utf8');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(pinnedDataRoot);
