import test from 'node:test';
import assert from 'node:assert/strict';
import {measurePath} from '../shared/path-geometry.js';
import {NavigationSession} from './navigation-session.js';

// At the equator 0.001 degree is about 111 m, so a grid of thousandths reads as a street plan.
const onGrid = (east, north = 0) => [east / 1000, north / 1000];

function guidanceAlong(coordinates, {kind = 'walk', steps = [], isApproximate = false} = {}) {
  const path = measurePath(coordinates);
  const {lengthMetres} = path;
  return {
    path,
    legs: [{kind, startMetres: 0, endMetres: lengthMetres, durationSeconds: 1000, isApproximate}],
    steps: [...steps, {action: 'arrive', atMetres: lengthMetres, instruction: 'Arrive'}],
    destinationGapMetres: 0
  };
}

// Sends one fix a second and returns the status after the last one.
function follow(session, places, {accuracy = 5, state = 'live', heading = null} = {}) {
  for (const coordinates of places) {
    follow.seconds = (follow.seconds ?? 0) + 1;
    session.update({state, fix: {coordinates, accuracy, heading, timestamp: follow.seconds * 1000}});
  }
  return session.status;
}

const straightStreet = [onGrid(0), onGrid(10)];

test('progress names the next action and what is left of the route', () => {
  const turn = {atMetres: 555, instruction: 'Turn left'};
  const session = new NavigationSession(guidanceAlong(straightStreet, {steps: [turn]}));
  const before = follow(session, [onGrid(2), onGrid(3)]);
  assert.equal(before.phase, 'following');
  assert.equal(before.nextStep.instruction, 'Turn left');
  assert.equal(Math.round(before.nextStepMetres), 221);
  assert.equal(Math.round(before.remainingSeconds), 700);
  const after = follow(session, [onGrid(4), onGrid(5.3)]);
  assert.equal(after.nextStep.instruction, 'Arrive');
  // The arrow still glides from the previous fix, so the passed part ends there.
  assert.equal(Math.round(session.passedMetres / 111), 4);
});

test('a street used in both directions counts the pass the person is on', () => {
  // Out along one street, round a block, and back along the same street.
  const outAndBack = [onGrid(0), onGrid(5), onGrid(5, 2), onGrid(6, 2), onGrid(6), onGrid(0)];
  const session = new NavigationSession(guidanceAlong(outAndBack));
  const {alongMetres: outwardMetres} = follow(session, [onGrid(3)]);
  assert.equal(Math.round(outwardMetres / 111), 3);
  const {alongMetres: returnMetres} = follow(session, [
    onGrid(4), onGrid(5), onGrid(5, 1), onGrid(5, 2), onGrid(6, 2), onGrid(6, 1), onGrid(6), onGrid(5), onGrid(4)
  ]);
  assert.equal(Math.round(returnMetres / 111), 12);
  // Coming back to this street after leaving the route continues the way back, not the way out.
  const {phase} = follow(session, [onGrid(4, -3), onGrid(4, -3), onGrid(4, -3)]);
  assert.equal(phase, 'off-route');
  assert.equal(Math.round(follow(session, [onGrid(3)]).alongMetres / 111), 13);
});

test('after a turn back, the direction of travel decides between the two sides of the street', () => {
  // The way back is drawn 11 m north of the way out, and a GPS error keeps every fix on the way out.
  const outAndBack = [onGrid(0), onGrid(5), onGrid(5, 0.1), onGrid(0, 0.1)];
  const session = new NavigationSession(guidanceAlong(outAndBack));
  follow(session, [onGrid(3), onGrid(4), onGrid(4.9)], {heading: 90});
  const {alongMetres} = follow(session, [onGrid(4.6), onGrid(4.2), onGrid(3.4), onGrid(2)], {heading: 270});
  assert.equal(Math.round(alongMetres / 111), 8);
});

test('a route that goes out and back on one straight street does not end where it begins', () => {
  const session = new NavigationSession(guidanceAlong([onGrid(0), onGrid(10), onGrid(0)]));
  const {phase, alongMetres} = follow(session, [onGrid(0.1), onGrid(0.2)]);
  assert.deepEqual([phase, Math.round(alongMetres / 111)], ['following', 0]);
});

test('a wrong fix on a later part of the route does not move the progress there', () => {
  // The way back runs along the next street, so a fix that is too far north lies exactly on it.
  const outAndNextStreetBack = [onGrid(0), onGrid(5), onGrid(5, 2), onGrid(0, 2)];
  const session = new NavigationSession(guidanceAlong(outAndNextStreetBack));
  const {alongMetres} = follow(session, [onGrid(1)]);
  assert.equal(follow(session, [onGrid(1, 2)]).alongMetres, alongMetres);
});

test('one wrong fix changes nothing; several accurate ones leave the route, and coming back resumes it', () => {
  const session = new NavigationSession(guidanceAlong(straightStreet));
  follow(session, [onGrid(2), onGrid(2.5)]);
  assert.equal(follow(session, [onGrid(3, 2)]).phase, 'following');
  assert.equal(follow(session, [onGrid(3), onGrid(3, 2), onGrid(3, 2)]).phase, 'following');
  const offRoute = follow(session, [onGrid(3, 2)]);
  assert.equal(offRoute.phase, 'off-route');
  assert.equal(Math.round(offRoute.routeDistanceMetres / 111), 2);
  assert.equal(follow(session, [onGrid(6)]).phase, 'following');
});

test('uncertain fixes never put a person off the route or at its end', () => {
  const session = new NavigationSession(guidanceAlong(straightStreet));
  follow(session, [onGrid(9)]);
  const uncertain = {accuracy: 150, state: 'approximate'};
  assert.equal(follow(session, [onGrid(9, 4), onGrid(9, 4), onGrid(9, 4), onGrid(9, 4)], uncertain).phase, 'following');
  assert.equal(follow(session, [onGrid(10), onGrid(10), onGrid(10)], uncertain).phase, 'following');
});

test('someone who starts away from the route is told so at once', () => {
  const session = new NavigationSession(guidanceAlong(straightStreet));
  const {phase, hasJoinedRoute} = follow(session, [onGrid(0, 3)]);
  assert.deepEqual({phase, hasJoinedRoute}, {phase: 'off-route', hasJoinedRoute: false});
});

test('losing the position suspends progress until the next usable fix', () => {
  const session = new NavigationSession(guidanceAlong(straightStreet));
  const {alongMetres} = follow(session, [onGrid(4)]);
  const lost = follow(session, [onGrid(4)], {state: 'stale'});
  assert.deepEqual([lost.phase, lost.alongMetres], ['lost', alongMetres]);
  assert.equal(follow(session, [onGrid(5)]).phase, 'following');
});

test('arrival needs two fixes at the end and then stays', () => {
  const session = new NavigationSession(guidanceAlong(straightStreet));
  follow(session, [onGrid(8), onGrid(9)]);
  assert.equal(follow(session, [onGrid(9.9)]).phase, 'following');
  assert.equal(follow(session, [onGrid(10)]).phase, 'arrived');
  assert.equal(follow(session, [onGrid(10, 5), onGrid(10, 5), onGrid(10, 5)]).phase, 'arrived');
});

test('beside the end of an approximate walk the person has not arrived', () => {
  // Only a straight link is known, so the person may well be on the next street, 222 m to the side.
  const session = new NavigationSession(guidanceAlong(straightStreet, {isApproximate: true}));
  const beside = follow(session, [onGrid(9, 2), onGrid(10, 2), onGrid(10, 2), onGrid(10, 2)]);
  assert.equal(beside.phase, 'following');
  assert.equal(follow(session, [onGrid(10, 0.2), onGrid(10, 0.1)]).phase, 'arrived');
});

test('a link of a few metres is no reason to tolerate a person two streets away', () => {
  const session = new NavigationSession(guidanceAlong([onGrid(0), onGrid(0.05)], {isApproximate: true}));
  assert.equal(follow(session, [onGrid(0, 2)]).phase, 'off-route');
});

test('a last turn close to the end is still announced, and the arrival then replaces it', () => {
  const lastTurn = {atMetres: 1095, instruction: 'Turn left onto Side street'};
  const session = new NavigationSession(guidanceAlong(straightStreet, {steps: [lastTurn]}));
  const beforeTurn = follow(session, [onGrid(9), onGrid(9.8), onGrid(9.8)]);
  assert.deepEqual([beforeTurn.phase, beforeTurn.nextStep.instruction], ['following', lastTurn.instruction]);
  const atEnd = follow(session, [onGrid(9.9), onGrid(9.9)]);
  assert.deepEqual([atEnd.phase, atEnd.nextStep.instruction], ['arrived', 'Arrive']);
});

test('a bus is still to be boarded while it waits at the stop', () => {
  const board = {action: 'board', atMetres: 0, instruction: 'Board Bus 6'};
  const session = new NavigationSession(guidanceAlong(straightStreet, {kind: 'bus', steps: [board]}));
  assert.equal(follow(session, [onGrid(0), onGrid(0.2)]).nextStep.instruction, 'Board Bus 6');
  assert.equal(follow(session, [onGrid(1)]).nextStep.instruction, 'Arrive');
});
