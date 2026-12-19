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
const openStreetMapSourcePrefixes = ['node/', 'way/', 'relation/'];
const epodgoricaStopPositions = busStopFeatures
  .filter(({properties}) => properties.sourceMemberships.some(({sourceEntityId}) => sourceEntityId.startsWith('epodgorica:')))
  .map(({geometry}) => geometry.coordinates);
const osmBusStopFeatures = busStopFeatures
  .filter(({properties}) => hasOpenStreetMapSource(properties.sourceMemberships));
const osmLines = transitRoutes.lines
  .filter(({sourceMemberships}) => hasOpenStreetMapSource(sourceMemberships));
const earthRadiusMetres = 6_371_008.8;
const radiansPerDegree = Math.PI / 180;
const maximumDuplicateDistanceMetres = 300;

// OSM bus stops within 300 m of an ePodgorica stop are duplicates; the reviewed stop sets are small.
const duplicateOsmBusStopFeatures = osmBusStopFeatures
  .filter(({geometry}) => isWithinEpodgoricaDuplicateDistance(geometry.coordinates));
const duplicateOsmBusStopIds = new Set(
  duplicateOsmBusStopFeatures.map(({properties}) => properties.entityId)
);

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

function distanceMetres(firstPosition, secondPosition) {
  const firstLatitudeRadians = firstPosition[1] * radiansPerDegree;
  const secondLatitudeRadians = secondPosition[1] * radiansPerDegree;
  const latitudeDifferenceRadians = secondLatitudeRadians - firstLatitudeRadians;
  const longitudeDifferenceRadians = (secondPosition[0] - firstPosition[0]) * radiansPerDegree;
  const haversine = Math.sin(latitudeDifferenceRadians / 2) ** 2
    + Math.cos(firstLatitudeRadians) * Math.cos(secondLatitudeRadians)
      * Math.sin(longitudeDifferenceRadians / 2) ** 2;
  return 2 * earthRadiusMetres * Math.asin(Math.sqrt(haversine));
}

function isWithinEpodgoricaDuplicateDistance(position) {
  for (const epodgoricaStopPosition of epodgoricaStopPositions) {
    const distance = distanceMetres(position, epodgoricaStopPosition);
    if (distance <= maximumDuplicateDistanceMetres) return true;
  }
  return false;
}

function lineServesDuplicateOsmStop(lineEntityId) {
  const directionIds = directionIdsByLineId.get(lineEntityId) ?? [];
  for (const directionId of directionIds) {
    const variants = variantsByDirectionId.get(directionId) ?? [];
    for (const variant of variants) {
      for (const stopId of variant.stops) {
        if (duplicateOsmBusStopIds.has(stopId)) return true;
      }
    }
  }
  return false;
}

test('OSM stops within 300 m of ePodgorica stops are duplicates', () => {
  assert.ok(epodgoricaStopPositions.length > 0, 'ePodgorica bus stops must define the duplicate area');
  assert.ok(osmBusStopFeatures.length > 0, 'OSM-sourced bus stops outside Podgorica must remain');
  assert.ok(osmLines.length > 0, 'OSM-sourced lines outside Podgorica must remain');

  const osmStopsNearEpodgoricaStops = duplicateOsmBusStopFeatures
    .map(({properties}) => `bus stop ${properties.entityId}`);
  const osmLinesServingDuplicateStops = osmLines
    .filter(({entityId}) => lineServesDuplicateOsmStop(entityId))
    .map(({entityId, name}) => `line ${name ?? entityId} (${entityId})`);

  assert.deepEqual(
    [...osmStopsNearEpodgoricaStops, ...osmLinesServingDuplicateStops],
    [],
    'OSM stops within 300 m of ePodgorica stops and lines serving those stops must not be included'
  );
});