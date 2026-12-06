import test from 'node:test';
import assert from 'node:assert/strict';
import {planTransit} from './transit-routing.js';

const retrievedAt = '2026-10-18T19:00:00Z';

test('a direct bus suggestion uses the recorded pattern and excludes its boarding penalty from duration', () => {
  const start = [19.254951, 42.446057];
  const end = [19.26345, 42.443523];
  const network = {
    retrievedAt,
    stops: {
      start: {name: 'Start stop', coordinates: start},
      end: {name: 'End stop', coordinates: end}
    },
    patterns: [{route: '6', name: 'Test bus', headsign: 'End stop', stops: ['start', 'end'], offsets: [0, 600]}]
  };

  const result = planTransit(network, start, end);
  const legKinds = result.legs.map(leg => leg.kind);

  assert.equal(result.mode, 'transit');
  assert.equal(result.retrievedAt, retrievedAt);
  assert.equal(result.duration, 600);
  assert.deepEqual(legKinds, ['walk', 'bus', 'walk']);
  assert.equal(result.legs[1].route, '6');
  assert.equal(result.legs[1].approximate, true);
  assert.deepEqual(result.legs[1].coordinates, [start, end]);
});

test('one transfer adds an approximate walk but keeps bus waiting penalties out of the displayed duration', () => {
  const start = [19.26, 42.44];
  const firstStop = [19.277, 42.44];
  const transferStop = [19.2771, 42.44];
  const finalStop = [19.294, 42.44];
  const end = [19.2941, 42.44];
  const network = {
    retrievedAt,
    stops: {
      start: {name: 'Start', coordinates: start},
      first: {name: 'First', coordinates: firstStop},
      transfer: {name: 'Transfer', coordinates: transferStop},
      final: {name: 'Final', coordinates: finalStop},
      end: {name: 'End', coordinates: end}
    },
    patterns: [
      {route: 'A', stops: ['start', 'first'], offsets: [0, 200]},
      {route: 'B', stops: ['transfer', 'final'], offsets: [0, 300]}
    ]
  };

  const result = planTransit(network, start, end);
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
  const stopEntries = stopIds.map((id, index) => [id, {name: id, coordinates: coordinates[index]}]);
  const stops = Object.fromEntries(stopEntries);
  const network = {
    retrievedAt,
    stops,
    patterns: [
      {route: 'A', stops: ['first', 'second'], offsets: [0, 120]},
      {route: 'B', stops: ['third', 'fourth'], offsets: [0, 120]},
      {route: 'C', stops: ['fifth', 'sixth'], offsets: [0, 120]}
    ]
  };

  assert.throws(() => planTransit(network, coordinates[0], coordinates[5]), {
    message: 'No bus suggestion found within a 1 km walk of these points. Try stops nearer the bus network.'
  });
});

test('transit suggestions reject endpoints outside the access walk', () => {
  const start = [19.26, 42.44];
  const network = {
    retrievedAt,
    stops: {
      distant: {name: 'Distant stop', coordinates: [19.3, 42.44]},
      other: {name: 'Other stop', coordinates: [19.31, 42.44]}
    },
    patterns: [{route: 'A', stops: ['distant', 'other'], offsets: [0, 120]}]
  };

  assert.throws(() => planTransit(network, start, [19.31, 42.44]), /No bus suggestion found/);
});