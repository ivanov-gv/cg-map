import test from 'node:test';
import assert from 'node:assert/strict';
import {routeGuidance, splitRoute} from './route-guidance.js';

// At the equator every 0.001 degree is about 111 m in both directions.
const metresPerStep = 111;
const destination = {name: 'Museum', coordinates: [0.006, 0]};
const walkingLeg = {
  kind: 'walk',
  coordinates: [[0, 0], [0.001, 0], [0.002, 0]],
  distance: 200,
  duration: 160,
  approximate: false,
  steps: [
    {type: 'depart', street: '', distance: 100},
    {type: 'turn', modifier: 'left', street: 'Main Road', distance: 100},
    {type: 'arrive', street: '', distance: 0}
  ]
};
const busLeg = {
  kind: 'bus',
  name: 'Bus 6 toward Centre',
  from: 'Start stop',
  to: 'End stop',
  coordinates: [[0.002, 0], [0.005, 0]],
  distance: 333,
  duration: 60,
  approximate: false
};

test('a bus trip becomes one path with every action placed along it', () => {
  const guidance = routeGuidance({legs: [walkingLeg, busLeg]}, destination);
  const actions = guidance.steps.map(({instruction, atMetres}) => [instruction, Math.round(atMetres / metresPerStep)]);
  assert.deepEqual(actions, [
    // The provider's 100 m lies halfway along its 200 m leg, which is drawn 222 m long.
    ['Turn left onto Main Road', 1],
    ['Board Bus 6 toward Centre at Start stop', 2],
    ['Get off at End stop', 5],
    ['Arrive at Museum', 5]
  ]);
  assert.deepEqual(guidance.legs.map(leg => Math.round(leg.endMetres / metresPerStep)), [2, 5]);
});

test('a route that ends on the nearest road says how far the destination still is', () => {
  const guidance = routeGuidance({legs: [walkingLeg]}, destination);
  assert.equal(Math.round(guidance.destinationGapMetres / metresPerStep), 4);
});

test('a route is split where the person is: nothing is left of finished legs, later legs are whole', () => {
  const route = {legs: [walkingLeg, busLeg, {...walkingLeg, coordinates: [[0.005, 0], [0.006, 0]]}]};
  const {passedCoordinates, remainingLegCoordinates} = splitRoute(route, 3 * metresPerStep);
  const steps = coordinates => coordinates.map(([longitude]) => Math.round(longitude * 1000));
  assert.deepEqual(steps(passedCoordinates), [0, 1, 2, 3]);
  assert.deepEqual(remainingLegCoordinates.map(steps), [[], [3, 5], [5, 6]]);
});
