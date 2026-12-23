import assert from 'node:assert/strict';
import test from 'node:test';
import {busPathBetweenStops} from './bus-path.js';

// One thousandth of a degree is about 80 m east or 110 m north here.
const west = [19.26, 42.44];
const corner = [19.262, 42.44];
const north = [19.262, 42.442];

test('a ride follows the street around a corner, from its boarding stop to its exit stop', () => {
  const ride = busPathBetweenStops({
    path: [west, corner, north],
    stopCoordinates: [west, [19.261, 42.43998], [19.26202, 42.441], north],
    stopOffsetsSeconds: [0, 30, 60, 90],
    boardingIndex: 1,
    exitIndex: 2
  });
  assert.equal(ride.length, 3);
  assert.deepEqual(ride[1], corner);
  assert.ok(Math.abs(ride[0][0] - 19.261) < 1e-9 && ride[0][1] === 42.44, 'starts on the street beside its stop');
  assert.ok(ride[2][0] === 19.262 && Math.abs(ride[2][1] - 42.441) < 1e-9, 'ends on the street beside its stop');
});

test('on a street driven both ways, a ride boards on the pass that has the stop on its right', () => {
  const eastEnd = [19.27, 42.44];
  const southOfStreet = 42.43995;
  const northOfStreet = 42.44005;
  const outwardStop = [19.264, southOfStreet];
  const returnStop = [19.264, northOfStreet];
  const variant = {path: [west, eastEnd, west], stopOffsetsSeconds: [0, 90, 180]};
  const outwardRide = busPathBetweenStops({
    ...variant,
    stopCoordinates: [west, outwardStop, west],
    boardingIndex: 0,
    exitIndex: 1
  });
  const returnRide = busPathBetweenStops({
    ...variant,
    stopCoordinates: [west, returnStop, west],
    boardingIndex: 0,
    exitIndex: 1
  });
  assert.equal(outwardRide.length, 2, 'the outward pass reaches its stop before the turn');
  assert.deepEqual(returnRide[1], eastEnd, 'the return pass drives to the turn first');
});

test('the timetable decides between two passes when the bus could not have driven the longer way in time', () => {
  // The path drives about 1.2 km past its stop to a village and back, and ends 500 m behind the stop. In 40 s the bus
  // can only have served the stop on its way back, although the stop is then on its left.
  const villageEnd = [19.275, 42.44];
  const stop = [19.26, 42.43998];
  const variant = {
    path: [[19.25, 42.44], villageEnd, [19.255, 42.44], [19.255, 42.439]],
    stopCoordinates: [[19.25, 42.44], stop, [19.255, 42.439]],
    boardingIndex: 1,
    exitIndex: 2
  };
  const rideInTime = busPathBetweenStops({...variant, stopOffsetsSeconds: [0, 300, 340]});
  const rideThroughVillage = busPathBetweenStops({...variant, stopOffsetsSeconds: [0, 300, 900]});
  assert.ok(!rideInTime.some(([longitude]) => longitude > 19.261));
  assert.ok(rideThroughVillage.some(([longitude]) => longitude === villageEnd[0]));
});

test('a ride has no street path when the variant has none or it does not reach the stop', () => {
  const ride = {stopCoordinates: [west, corner], stopOffsetsSeconds: [0, 30], boardingIndex: 0, exitIndex: 1};
  const farAway = [[19.3, 42.5], [19.31, 42.5]];
  assert.equal(busPathBetweenStops({...ride, path: undefined}), null);
  assert.equal(busPathBetweenStops({...ride, path: farAway}), null);
});
