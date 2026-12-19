import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const dataDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceDirectory = path.join(dataDirectory, 'sources');
const places = JSON.parse(fs.readFileSync(path.join(sourceDirectory, 'places.geojson'), 'utf8'));
const transitRoutes = JSON.parse(fs.readFileSync(path.join(sourceDirectory, 'transit-routes.json'), 'utf8'));
const busStopFeatures = places.features.filter(({properties}) => properties.highway === 'bus_stop');
const busStopsById = new Map(busStopFeatures.map(feature => [feature.properties.entityId, feature]));
const openStreetMapSourcePrefixes = ['node/', 'way/', 'relation/'];
const epodgoricaStopPositions = busStopFeatures
  .filter(({properties}) => properties.sourceMemberships.some(({sourceEntityId}) => sourceEntityId.startsWith('epodgorica:')))
  .map(({geometry}) => geometry.coordinates);

// For this snapshot, the box contains the 719 ePodgorica stops and exactly the 22 duplicated OSM stops; other OSM networks are outside it.
const epodgoricaStopBounds = {
  minimumLongitude: Math.min(...epodgoricaStopPositions.map(([longitude]) => longitude)),
  maximumLongitude: Math.max(...epodgoricaStopPositions.map(([longitude]) => longitude)),
  minimumLatitude: Math.min(...epodgoricaStopPositions.map(([, latitude]) => latitude)),
  maximumLatitude: Math.max(...epodgoricaStopPositions.map(([, latitude]) => latitude))
};

const directionIdsByLineId = new Map();
for (const direction of transitRoutes.directions) {
  const directionIds = directionIdsByLineId.get(direction.lineEntityId) ?? [];
  directionIds.push(direction.entityId);
  directionIdsByLineId.set(direction.lineEntityId, directionIds);
}

const variantsByDirectionId = new Map();
for (const variant of transitRoutes.variants) {
  const variants = variantsByDirectionId.get(variant.directionEntityId) ?? [];
  variants.push(variant);
  variantsByDirectionId.set(variant.directionEntityId, variants);
}

function hasOpenStreetMapSource(sourceMemberships) {
  return sourceMemberships.some(({sourceEntityId}) =>
    openStreetMapSourcePrefixes.some(prefix => sourceEntityId.startsWith(prefix))
  );
}

function isWithinEpodgoricaStopBounds(position) {
  const [longitude, latitude] = position;
  return longitude >= epodgoricaStopBounds.minimumLongitude
    && longitude <= epodgoricaStopBounds.maximumLongitude
    && latitude >= epodgoricaStopBounds.minimumLatitude
    && latitude <= epodgoricaStopBounds.maximumLatitude;
}

function lineServesEpodgoricaStopBounds(lineEntityId) {
  const directionIds = directionIdsByLineId.get(lineEntityId) ?? [];
  for (const directionId of directionIds) {
    const variants = variantsByDirectionId.get(directionId) ?? [];
    for (const variant of variants) {
      for (const stopId of variant.stops) {
        const stop = busStopsById.get(stopId);
        if (stop && isWithinEpodgoricaStopBounds(stop.geometry.coordinates)) return true;
      }
    }
  }
  return false;
}

test('OSM transit is absent from ePodgorica stop bounds', () => {
  assert.ok(epodgoricaStopPositions.length > 0, 'ePodgorica bus stops must define the network bounds');

  const osmStopsInsideEpodgoricaBounds = busStopFeatures
    .filter(({properties, geometry}) =>
      hasOpenStreetMapSource(properties.sourceMemberships)
      && isWithinEpodgoricaStopBounds(geometry.coordinates)
    )
    .map(({properties}) => `bus stop ${properties.entityId}`);
  const osmLinesInsideEpodgoricaBounds = transitRoutes.lines
    .filter(({sourceMemberships}) => hasOpenStreetMapSource(sourceMemberships))
    .filter(({entityId}) => lineServesEpodgoricaStopBounds(entityId))
    .map(({entityId, name}) => `line ${name ?? entityId} (${entityId})`);

  assert.deepEqual(
    [...osmStopsInsideEpodgoricaBounds, ...osmLinesInsideEpodgoricaBounds],
    [],
    'OSM-sourced bus stops and lines must be used only outside ePodgorica stop bounds'
  );
});