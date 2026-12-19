import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {compileCanonicalAppData} from '../tools/canonical-app-data.mjs';
import {canonicalDocuments} from './fixtures/canonical-documents.mjs';

const dataDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceDirectory = path.join(dataDirectory, 'sources');
const transitRoutes = JSON.parse(fs.readFileSync(path.join(sourceDirectory, 'transit-routes.json'), 'utf8'));
const places = JSON.parse(fs.readFileSync(path.join(sourceDirectory, 'places.geojson'), 'utf8'));
const canonicalProvenance = JSON.parse(fs.readFileSync(path.join(sourceDirectory, 'provenance.json'), 'utf8'));
const transitPathProvenance = JSON.parse(fs.readFileSync(
  path.join(sourceDirectory, 'transit-paths.provenance.json'),
  'utf8'
));
const podgoricaLineIds = new Set(transitRoutes.lines.filter(line =>
  line.sourceMemberships.some(({sourceEntityId}) => sourceEntityId.startsWith('epodgorica:'))
).map(line => line.entityId));
const podgoricaDirectionIds = new Set(transitRoutes.directions.filter(direction =>
  podgoricaLineIds.has(direction.lineEntityId)
).map(direction => direction.entityId));
const podgoricaVariants = transitRoutes.variants.filter(variant =>
  podgoricaDirectionIds.has(variant.directionEntityId)
);
const osmVariants = transitRoutes.variants.filter(variant =>
  variant.sourceMemberships.some(({sourceEntityId}) =>
    ['node/', 'way/', 'relation/'].some(prefix => sourceEntityId.startsWith(prefix))
  )
);
const busStopCoordinatesById = new Map();
for (const feature of places.features) {
  if (feature.properties.highway !== 'bus_stop') continue;
  busStopCoordinatesById.set(feature.properties.entityId, feature.geometry.coordinates);
}

const earthRadiusMetres = 6_371_008.8;
const radiansPerDegree = Math.PI / 180;
const expectedPodgoricaVariantCount = 60;
const maximumEndpointDistanceMetres = 30;
const maximumStopDistanceMetres = 50;
const expectedRoutingParameters = {
  overview: 'full',
  geometries: 'geojson',
  continue_straight: true,
  waypoints: 'ordered bus-stop place positions from places.geojson',
  user_agent: 'cg-map-data-import',
  minimum_request_interval_seconds: 1.5
};

// Returns the great-circle distance between two longitude/latitude pairs.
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

// Returns the local projected distance from a stop to one route segment.
function distanceToSegmentMetres(position, startPosition, endPosition) {
  const latitudeRadians = position[1] * radiansPerDegree;
  const longitudeScale = Math.cos(latitudeRadians) * earthRadiusMetres * radiansPerDegree;
  const latitudeScale = earthRadiusMetres * radiansPerDegree;
  const startX = (startPosition[0] - position[0]) * longitudeScale;
  const startY = (startPosition[1] - position[1]) * latitudeScale;
  const endX = (endPosition[0] - position[0]) * longitudeScale;
  const endY = (endPosition[1] - position[1]) * latitudeScale;
  const segmentX = endX - startX;
  const segmentY = endY - startY;
  const segmentLengthSquared = segmentX ** 2 + segmentY ** 2;
  const projectionFraction = segmentLengthSquared === 0
    ? 0
    : Math.max(0, Math.min(1, -(startX * segmentX + startY * segmentY) / segmentLengthSquared));
  const nearestX = startX + projectionFraction * segmentX;
  const nearestY = startY + projectionFraction * segmentY;
  return Math.hypot(nearestX, nearestY);
}

// Returns the nearest distance from a stop to a stored route path.
function distanceToPathMetres(position, routePath) {
  let nearestDistanceMetres = Infinity;
  for (let index = 1; index < routePath.length; index += 1) {
    const distance = distanceToSegmentMetres(position, routePath[index - 1], routePath[index]);
    nearestDistanceMetres = Math.min(nearestDistanceMetres, distance);
  }
  return nearestDistanceMetres;
}

test('Podgorica variants follow their stops and OSM variants have no stored path', () => {
  assert.equal(podgoricaVariants.length, expectedPodgoricaVariantCount,
    'every Podgorica line direction must have its expected variant');

  for (const variant of podgoricaVariants) {
    const routePath = variant.path;
    assert.ok(Array.isArray(routePath), `variant ${variant.entityId} must store its routed path`);
    assert.ok(routePath.length >= 2, `variant ${variant.entityId} path must contain at least two points`);
    const variantStops = variant.stops.map(stopId => busStopCoordinatesById.get(stopId));
    assert.ok(variantStops.every(Boolean), `variant ${variant.entityId} must resolve every stop`);

    assert.ok(distanceMetres(routePath[0], variantStops[0]) <= maximumEndpointDistanceMetres,
      `variant ${variant.entityId} path start must be within ${maximumEndpointDistanceMetres} m of its first stop`);
    assert.ok(distanceMetres(routePath.at(-1), variantStops.at(-1)) <= maximumEndpointDistanceMetres,
      `variant ${variant.entityId} path end must be within ${maximumEndpointDistanceMetres} m of its last stop`);

    for (const stopPosition of variantStops) {
      assert.ok(distanceToPathMetres(stopPosition, routePath) <= maximumStopDistanceMetres,
        `variant ${variant.entityId} path must pass within ${maximumStopDistanceMetres} m of every stop`);
    }
  }

  for (const variant of osmVariants) {
    assert.equal(Object.hasOwn(variant, 'path'), false,
      `OSM variant ${variant.entityId} must not receive an imported street path`);
  }
});

test('stored Podgorica variant paths reach compiled app data', () => {
  const documents = canonicalDocuments();
  documents.set('transit-routes.json', transitRoutes);
  const appData = compileCanonicalAppData(documents);
  const appVariantsById = new Map(appData.transitRoutes.variants.map(variant => [variant.entityId, variant]));

  for (const variant of podgoricaVariants) {
    assert.deepEqual(appVariantsById.get(variant.entityId)?.path, variant.path,
      `app data must retain the stored path for variant ${variant.entityId}`);
  }
});

test('transit path provenance records the routing service and OSM licence', () => {
  assert.ok(podgoricaVariants.every(variant => Array.isArray(variant.path)),
    'every Podgorica variant must store a path before validating path provenance');
  const totalPoints = podgoricaVariants.reduce((sum, variant) => sum + variant.path.length, 0);

  assert.ok(canonicalProvenance.retainedFeedProvenance.includes('transit-paths.provenance.json'));
  assert.equal(transitPathProvenance.source,
    'https://routing.openstreetmap.de/routed-car/route/v1/driving');
  assert.equal(transitPathProvenance.profile, 'routed-car/driving');
  assert.deepEqual(transitPathProvenance.parameters, expectedRoutingParameters);
  assert.equal(transitPathProvenance.license, 'Open Database License 1.0 (ODbL)');
  assert.equal(transitPathProvenance.attribution, '© OpenStreetMap contributors');
  assert.equal(transitPathProvenance.variant_count, expectedPodgoricaVariantCount);
  assert.equal(transitPathProvenance.total_points, totalPoints);
  assert.ok(Number.isFinite(Date.parse(transitPathProvenance.retrieved_at)),
    'routing provenance must have a valid retrieval timestamp');
});
