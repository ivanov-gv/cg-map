import test from 'node:test';
import assert from 'node:assert/strict';

const vehicle = {
  id: 'bus-1',
  line: '5',
  positions: [
    {longitude: 19.125, latitude: 42.25, directionDegrees: 90},
    {longitude: 19.375, latitude: 42.75, directionDegrees: 180},
    {longitude: 19.625, latitude: 43.25}
  ]
};

test('vehicle positions interpolate and clamp to the first and last samples', async () => {
  const {vehiclePositionAt} = await import('./live-vehicles.js');

  assert.deepEqual(vehiclePositionAt(vehicle, -1), {coordinates: [19.125, 42.25], bearing: 90});
  assert.deepEqual(vehiclePositionAt(vehicle, 0.5), {coordinates: [19.25, 42.5], bearing: 90});
  assert.deepEqual(vehiclePositionAt(vehicle, 1.5), {coordinates: [19.5, 43], bearing: 180});
  assert.deepEqual(vehiclePositionAt(vehicle, 5), {coordinates: [19.625, 43.25], bearing: undefined});
});

test('vehicle features apply the server clock offset and expire at trustedUntil', async () => {
  const {vehicleFeatures} = await import('./live-vehicles.js');
  const state = {
    serverClockOffsetMilliseconds: 100,
    vehicles: {
      startsAtMilliseconds: 1000,
      trustedUntilMilliseconds: 5000,
      list: [vehicle]
    }
  };

  assert.deepEqual(vehicleFeatures(state, 1400), [
    {
      type: 'Feature',
      properties: {id: 'bus-1', line: '5', bearing: 90},
      geometry: {type: 'Point', coordinates: [19.25, 42.5]}
    }
  ]);
  assert.deepEqual(vehicleFeatures(state, 4900), [], 'trustedUntil is exclusive');
  assert.deepEqual(vehicleFeatures({...state, vehicles: null}, 1400), []);
});

test('car park numbers include zero and expire independently of vehicle data', async () => {
  const {carParkNumbers} = await import('./live-vehicles.js');
  const state = {
    serverClockOffsetMilliseconds: 500,
    vehicles: null,
    carParks: {
      trustedUntilMilliseconds: 5000,
      list: [{id: '1', freeSpots: 0}, {id: '2', freeSpots: 12}]
    }
  };

  assert.deepEqual(carParkNumbers(state, 4499), new Map([['1', 0], ['2', 12]]));
  assert.deepEqual(carParkNumbers(state, 4500), new Map(), 'car-park trust expires at its deadline');
  assert.deepEqual(carParkNumbers({...state, carParks: null}, 1000), new Map());
});

test('car park badge features label available spots, full parks, and omit missing counts', async () => {
  const {carParkBadgeFeatures} = await import('./live-vehicles.js');
  const carParks = [
    {entityId: 'way/50001', ref: '5', coordinates: [19.26, 42.44]},
    {entityId: 'way/50002', ref: '6', coordinates: [19.27, 42.45]},
    {entityId: 'way/50003', ref: '7', coordinates: [19.28, 42.46]}
  ];
  const numbers = new Map([
    ['5', 118],
    ['6', 0]
  ]);

  assert.deepEqual(carParkBadgeFeatures(carParks, numbers), [
    {
      type: 'Feature',
      properties: {entityId: 'way/50001', label: '118', isFull: false},
      geometry: {type: 'Point', coordinates: [19.26, 42.44]}
    },
    {
      type: 'Feature',
      properties: {entityId: 'way/50002', label: 'Full', isFull: true},
      geometry: {type: 'Point', coordinates: [19.27, 42.45]}
    }
  ]);
});