import test from 'node:test';
import assert from 'node:assert/strict';
import {FollowCamera, thirdPersonOffset} from './follow-camera.js';
import {FOLLOW_MODE} from './follow-mode.js';

const place = [19.26, 42.44];
const eastbound = {coordinates: place, heading: 90};
const northUp = {bearing: 0, pitch: 0};

// A map that takes every camera at once, so a test reads the view the person would end up with.
function createCamera(initialDirection = {}) {
  const view = {bearing: 0, pitch: 0, zoom: 15, isMoving: false, ...initialDirection};
  const map = {
    getBearing: () => view.bearing,
    getPitch: () => view.pitch,
    getZoom: () => view.zoom,
    isMoving: () => view.isMoving,
    easeTo: camera => Object.assign(view, camera)
  };
  const camera = new FollowCamera({
    map: () => map,
    mapOffset: () => [0, -100],
    mapArea: () => ({left: 0, right: 400, top: 60, framingBottom: 600}),
    mapSize: () => ({width: 400, height: 800}),
    prefersReducedMotion: false
  });
  const follow = (mode, fix = eastbound) => {
    camera.start(mode);
    camera.showFix(fix);
  };
  const direction = () => ({bearing: view.bearing, pitch: view.pitch});
  return {camera, view, follow, direction};
}

test('the third-person view looks ahead: tilted, turned, and with the person low on the free map', () => {
  const {camera, view, follow} = createCamera();
  follow(FOLLOW_MODE.THIRD_PERSON);
  assert.equal(view.bearing, 90);
  assert.ok(view.pitch > 30);
  assert.ok(view.zoom > 15);
  const [, offsetY] = view.offset;
  const personY = 800 / 2 + offsetY;
  assert.ok(personY > (60 + 600) / 2 && personY < 600);
  assert.deepEqual(view.offset, thirdPersonOffset({left: 0, right: 400, top: 60, framingBottom: 600}, {width: 400, height: 800}));

  // At a traffic light the direction of movement is unknown, and the map must not swing away.
  camera.showFix({coordinates: place, heading: null});
  assert.equal(view.bearing, 90);
});

test('leaving the third-person view gives the map its own direction back, with the person in the middle', () => {
  const {camera, view, follow, direction} = createCamera({bearing: 30});
  follow(FOLLOW_MODE.CENTRED);
  assert.deepEqual(direction(), {bearing: 30, pitch: 0});
  follow(FOLLOW_MODE.THIRD_PERSON);
  camera.stop(eastbound);
  assert.deepEqual(direction(), {bearing: 30, pitch: 0});
  assert.deepEqual(view.offset, [0, -100]);
});

test('following again after looking around is flat, even when a pinch turned the map a little', () => {
  const {camera, view, follow, direction} = createCamera({bearing: 30});
  follow(FOLLOW_MODE.THIRD_PERSON);
  camera.pause();
  camera.noteForeignTurn();
  view.bearing = 97;
  follow(FOLLOW_MODE.CENTRED);
  assert.deepEqual(direction(), {bearing: 30, pitch: 0});
});

test('the orientation button turns north up and then back, and has nothing to do on a map with north up', () => {
  const {camera, view, direction} = createCamera({bearing: 120, pitch: 30});
  camera.toggleNorthUp(null);
  assert.equal(camera.isNorthUpHeld, true);
  assert.deepEqual(direction(), northUp);
  camera.toggleNorthUp(null);
  assert.equal(camera.isNorthUpHeld, false);
  assert.deepEqual(direction(), {bearing: 120, pitch: 30});

  camera.noteForeignTurn();
  Object.assign(view, northUp);
  camera.toggleNorthUp(null);
  assert.equal(camera.isNorthUpHeld, false);
});

test('without following, the orientation button turns the map in place, away from the person', () => {
  const lookedAt = [18.84, 42.28];
  const {camera, view, direction} = createCamera({bearing: 40, center: lookedAt});
  camera.toggleNorthUp(eastbound);
  assert.deepEqual(direction(), northUp);
  camera.toggleNorthUp(eastbound);
  assert.deepEqual(direction(), {bearing: 40, pitch: 0});
  assert.deepEqual(view.center, lookedAt);
});

test('the orientation button is not held on a map that has north up anyway once the third-person view ends', () => {
  for (const end of ['stop', 'pause']) {
    const {camera, follow} = createCamera();
    follow(FOLLOW_MODE.THIRD_PERSON);
    camera.toggleNorthUp(eastbound);
    assert.equal(camera.isNorthUpHeld, true);
    camera[end](eastbound);
    assert.equal(camera.isNorthUpHeld, false);
  }
});

test('a turn by hand is the new direction, so the orientation button does not bring an older one back', () => {
  const {camera, view, direction} = createCamera({bearing: 120});
  camera.toggleNorthUp(null);
  camera.noteForeignTurn();
  assert.equal(camera.isNorthUpHeld, false);
  view.bearing = -40;
  camera.toggleNorthUp(null);
  camera.toggleNorthUp(null);
  assert.deepEqual(direction(), {bearing: -40, pitch: 0});
});

test('in the third-person view the orientation button holds north up through new fixes, then turns back with them', () => {
  const {camera, view, follow, direction} = createCamera();
  follow(FOLLOW_MODE.THIRD_PERSON);
  camera.toggleNorthUp(eastbound);
  camera.showFix({coordinates: place, heading: 180});
  assert.deepEqual(direction(), northUp);
  assert.deepEqual(view.offset, [0, -100]);
  camera.toggleNorthUp({coordinates: place, heading: 180});
  assert.equal(view.bearing, 180);
  assert.ok(view.pitch > 30);
});

test('a map held north up starts the third-person view looking ahead and gets north up back after it', () => {
  const {camera, follow, view, direction} = createCamera({bearing: 120});
  camera.toggleNorthUp(null);
  follow(FOLLOW_MODE.THIRD_PERSON);
  assert.equal(view.bearing, 90);
  assert.equal(camera.isNorthUpHeld, false);
  camera.stop(eastbound);
  assert.deepEqual(direction(), northUp);
});

test('a route supplies the zoom and, without a known direction of movement, the way it runs', () => {
  const {camera, view, direction} = createCamera({bearing: 30});
  camera.startRoute(() => ({bearing: 200, zoom: 16}));
  camera.showFix({coordinates: place, heading: null});
  assert.equal(view.bearing, 200);
  assert.equal(view.zoom, 16);
  // The plan that replaces the view frames the map itself, so ending the route must not move it.
  assert.deepEqual(camera.endRoute(), {bearing: 30, pitch: 0});
  assert.equal(direction().bearing, 200);
  assert.equal(camera.isFollowingRoute, false);
});

test('the orientation button does not replace the direction the map had before the route', () => {
  const {camera, view, direction} = createCamera();
  camera.startRoute(() => ({bearing: 200, zoom: 16}));
  camera.showFix(eastbound);
  camera.pause();
  const lookingAhead = direction();
  camera.toggleNorthUp(eastbound);
  assert.deepEqual(direction(), northUp);
  camera.toggleNorthUp(eastbound);
  assert.deepEqual(direction(), lookingAhead);
  camera.toggleNorthUp(eastbound);
  assert.equal(view.bearing, 0);
  assert.deepEqual(camera.endRoute(), northUp);
});

test('north up held while the person moves the map away gives back the direction before the third-person view', () => {
  const {camera, follow, direction} = createCamera({bearing: 30});
  follow(FOLLOW_MODE.THIRD_PERSON);
  camera.toggleNorthUp(eastbound);
  camera.pause();
  assert.equal(camera.isNorthUpHeld, true);
  camera.toggleNorthUp(eastbound);
  assert.deepEqual(direction(), {bearing: 30, pitch: 0});
});

test('following that ended before the first fix leaves the tilt of the map to the orientation button', () => {
  const {camera, direction} = createCamera({bearing: 0, pitch: 40});
  camera.start(FOLLOW_MODE.CENTRED);
  camera.stop(null);
  camera.toggleNorthUp(null);
  assert.deepEqual(direction(), northUp);
  camera.toggleNorthUp(null);
  assert.deepEqual(direction(), {bearing: 0, pitch: 40});
});

test('following a map with north up again leaves the orientation button nothing to hold', () => {
  const {camera, follow} = createCamera();
  follow(FOLLOW_MODE.THIRD_PERSON);
  camera.pause();
  camera.toggleNorthUp(eastbound);
  assert.equal(camera.isNorthUpHeld, true);
  follow(FOLLOW_MODE.CENTRED);
  assert.equal(camera.isNorthUpHeld, false);
});

test('quick presses of the orientation button do not take a half-turned map for its direction', () => {
  const {camera, view, direction} = createCamera({bearing: 120});
  camera.toggleNorthUp(null);
  camera.toggleNorthUp(null);
  Object.assign(view, {bearing: 60, isMoving: true});
  camera.toggleNorthUp(null);
  camera.toggleNorthUp(null);
  assert.deepEqual(direction(), {bearing: 120, pitch: 0});
});

test('a route gives back the direction the person turned the map to while it was centred', () => {
  const {camera, view, follow} = createCamera({bearing: 120});
  camera.startRoute(() => ({bearing: 200, zoom: 16}));
  camera.pause();
  follow(FOLLOW_MODE.CENTRED);
  camera.noteForeignTurn();
  view.bearing = 40;
  assert.deepEqual(camera.endRoute(), {bearing: 40, pitch: 0});
});

test('a fix that arrives while the map is turning continues the turn', () => {
  const {camera, view, follow} = createCamera({bearing: 120});
  follow(FOLLOW_MODE.CENTRED);
  camera.toggleNorthUp(eastbound);
  view.bearing = 60;
  camera.showFix(eastbound);
  assert.equal(view.bearing, 0);
});
