import test from 'node:test';
import assert from 'node:assert/strict';
import {navigationText} from './navigation-text.js';

const status = {
  phase: 'following',
  nextStep: {instruction: 'Turn left'},
  nextStepMetres: 124,
  remainingMetres: 1500,
  remainingSeconds: 1200,
  hasBusAhead: false,
  hasJoinedRoute: true,
  routeDistanceMetres: 240,
  destinationGapMetres: 0
};
const live = {state: 'live', fix: {accuracy: 5}};

test('following counts down to the action in rounded steps and adds the wait for a bus', () => {
  assert.deepEqual(navigationText(status, live), {
    approach: 'In 120 m',
    instruction: 'Turn left',
    progress: '~20 min · 1.5 km left'
  });
  const atStop = navigationText({...status, nextStepMetres: 4, hasBusAhead: true}, live);
  assert.equal(atStop.approach, 'Now');
  assert.equal(atStop.progress, '~20 min + waiting · 1.5 km left');
});

test('an uncertain or lost position is named instead of hidden', () => {
  const approximate = navigationText(status, {state: 'approximate', fix: {accuracy: 150}});
  assert.match(approximate.progress, /approximate location/);
  const lost = navigationText({...status, phase: 'lost'}, {state: 'stale', fix: {accuracy: 5}, age: 40000});
  assert.equal(lost.approach, 'Location lost');
  assert.match(lost.progress, /not updating/);
});

test('someone who never reached the route is not told that they left it', () => {
  const offRoute = {...status, phase: 'off-route'};
  assert.equal(navigationText(offRoute, live).instruction, 'You are off the route');
  assert.equal(navigationText({...offRoute, hasJoinedRoute: false}, live).instruction, 'Go to the route');
});

test('the end of the route admits a destination that is still away', () => {
  const arrived = {...status, phase: 'arrived'};
  assert.equal(navigationText(arrived, live).progress, 'Press Finish to close the route.');
  const {progress} = navigationText({...arrived, destinationGapMetres: 230}, live);
  assert.equal(progress, 'The destination is 230 m from here. Press Finish to close the route.');
});
