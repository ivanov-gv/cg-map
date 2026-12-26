import test from 'node:test';
import assert from 'node:assert/strict';
import {planTransit} from './transit-routing.js';
import {indexStopsByEntityId} from '../shared/transit-data.js';

const retrievedAt = '2026-10-18T19:00:00Z';

function transitData(routeSpecs, stopCoordinates) {
  const stops = {
    type: 'FeatureCollection',
    features: Object.entries(stopCoordinates).map(([entityId, coordinates]) => ({
      type: 'Feature',
      geometry: {type: 'Point', coordinates},
      properties: {entityId, name: entityId}
    }))
  };
  const routes = {
    version: 2,
    retrievedAt,
    lines: routeSpecs.map((route, index) => ({
      entityId: `line/${index}`,
      network: 'bus',
      number: route.number,
      name: route.name ?? route.number
    })),
    directions: routeSpecs.map((route, index) => ({
      entityId: `direction/${index}`,
      lineEntityId: `line/${index}`,
      headsign: route.headsign ?? route.name ?? route.number
    })),
    variants: routeSpecs.map((route, index) => ({
      entityId: `variant/${index}`,
      directionEntityId: `direction/${index}`,
      stops: route.stops,
      path: route.path
    })),
    timingProfiles: routeSpecs.map((route, index) => ({
      entityId: `profile/${index}`,
      variantEntityId: `variant/${index}`,
      offsets: route.offsets
    }))
  };
  return {routes, stopsByEntityId: indexStopsByEntityId(stops)};
}

test('a direct bus suggestion uses canonical timing and excludes its boarding penalty from duration', () => {
  const start = [19.254951, 42.446057];
  const end = [19.26345, 42.443523];
  const data = transitData(
    [{number: '6', name: 'Test bus', headsign: 'End stop', stops: ['start', 'end'], offsets: [0, 600]}],
    {start, end}
  );

  const result = planTransit(data.routes, data.stopsByEntityId, start, end);
  const legKinds = result.legs.map(leg => leg.kind);

  assert.equal(result.mode, 'transit');
  assert.equal(result.retrievedAt, retrievedAt);
  assert.equal(result.duration, 600);
  assert.deepEqual(legKinds, ['walk', 'bus', 'walk']);
  assert.equal(result.legs[1].route, '6');
  assert.equal(result.legs[1].approximate, true);
  assert.deepEqual(result.legs[1].coordinates, [start, end]);
});

test('a suggested ride follows the streets of its line and measures them', () => {
  const start = [19.26, 42.44];
  const corner = [19.27, 42.44];
  const end = [19.27, 42.446];
  const data = transitData(
    [{number: '6', stops: ['start', 'end'], offsets: [0, 600], path: [start, corner, end]}],
    {start, end}
  );

  const [, ride] = planTransit(data.routes, data.stopsByEntityId, start, end).legs;

  assert.deepEqual(ride.coordinates, [start, corner, end]);
  assert.equal(ride.approximate, false);
  assert.ok(ride.distance > 1480 && ride.distance < 1500, `the ride measures its streets: ${ride.distance}`);
});

test('one transfer adds an approximate walk but keeps bus waiting penalties out of the displayed duration', () => {
  const start = [19.26, 42.44];
  const firstStop = [19.277, 42.44];
  const transferStop = [19.2771, 42.44];
  const finalStop = [19.294, 42.44];
  const end = [19.2941, 42.44];
  const data = transitData(
    [
      {number: 'A', stops: ['start', 'first'], offsets: [0, 200]},
      {number: 'B', stops: ['transfer', 'final'], offsets: [0, 300]}
    ],
    {start, first: firstStop, transfer: transferStop, final: finalStop, end}
  );

  const result = planTransit(data.routes, data.stopsByEntityId, start, end);
  const legKinds = result.legs.map(leg => leg.kind);
  const busLegs = result.legs.filter(leg => leg.kind === 'bus');
  const busRoutes = busLegs.map(leg => leg.route);
  const durationExcludesBoardingPenalties = result.duration > 500 && result.duration < 520;

  assert.deepEqual(legKinds, ['walk', 'bus', 'walk', 'bus', 'walk']);
  assert.deepEqual(busRoutes, ['A', 'B']);
  assert.equal(result.legs[1].approximate, true);
  assert.ok(durationExcludesBoardingPenalties);
});

test('transit suggestions reject destinations needing more than two boardings', () => {
  const coordinates = [
    [19.26, 42.44],
    [19.277, 42.44],
    [19.2771, 42.44],
    [19.294, 42.44],
    [19.2941, 42.44],
    [19.311, 42.44]
  ];
  const stopIds = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'];
  const stopCoordinates = Object.fromEntries(stopIds.map((id, index) => [id, coordinates[index]]));
  const data = transitData(
    [
      {number: 'A', stops: ['first', 'second'], offsets: [0, 120]},
      {number: 'B', stops: ['third', 'fourth'], offsets: [0, 120]},
      {number: 'C', stops: ['fifth', 'sixth'], offsets: [0, 120]}
    ],
    stopCoordinates
  );

  assert.throws(() => planTransit(data.routes, data.stopsByEntityId, coordinates[0], coordinates[5]), {
    message: 'No bus suggestion found within a 1 km walk of these points. Try stops nearer the bus network.'
  });
});

test('transit suggestions reject endpoints outside the access walk', () => {
  const start = [19.26, 42.44];
  const data = transitData(
    [{number: 'A', stops: ['distant', 'other'], offsets: [0, 120]}],
    {distant: [19.3, 42.44], other: [19.31, 42.44]}
  );

  assert.throws(
    () => planTransit(data.routes, data.stopsByEntityId, start, [19.31, 42.44]),
    /No bus suggestion found/
  );
});