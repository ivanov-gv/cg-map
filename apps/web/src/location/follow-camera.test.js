import test from 'node:test';
import assert from 'node:assert/strict';
import {FollowCamera, thirdPersonOffset} from './follow-camera.js';
import {FOLLOW_MODE} from './follow-mode.js';

const place = [19.26, 42.44];
const eastbound = {coordinates: place, heading: 90};
const northUp = {bearing: 0, pitch: 0};

const pixelsPerDegree = 100_000;

// A map that takes every camera at once, so a test reads the view the person would end up with. It projects without
// turning, which is enough to see where the position lies on the screen.
function createCamera(initialDirection = {}) {
  const view = {center: place, offset: [0, 0], bearing: 0, pitch: 0, zoom: 15, isMoving: false, ...initialDirection};
  const map = {
    getBearing: () => view.bearing,
    getPitch: () => view.pitch,
    getZoom: () => view.zoom,
    getCenter: () => ({
      lng: view.center[0] - view.offset[0] / pixelsPerDegree,
      lat: view.center[1] + view.offset[1] / pixelsPerDegree
    }),
    project(coordinates) {
      const [longitude, latitude] = Array.isArray(coordinates) ? coordinates : [coordinates.lng, coordinates.lat];
      const {lng, lat} = map.getCenter();
      return {x: 200 + (longitude - lng) * pixelsPerDegree, y: 400 - (latitude - lat) * pixelsPerDegree};
    },
    isMoving: () => view.isMoving,
    // A test that flings the map says what it shows when it stops.
    stop() {},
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
  // change is what the hand did to the view; dragPixels moves the map under it, and the position with the map.
  const moveMap = ({dragPixels = [0, 0], isByHand = true, isInView = true, ...change}) => {
    camera.noteForeignMoveStart();
    if ('bearing' in change || 'pitch' in change) camera.noteForeignTurn();
    const [offsetX, offsetY] = view.offset;
    Object.assign(view, {offset: [offsetX + dragPixels[0], offsetY + dragPixels[1]]}, change);
    camera.noteForeignMoveEnd({isByHand, isInView, coordinates: view.center});
  };
  return {camera, map, view, follow, direction, moveMap};
}

function assertOffset(view, [expectedX, expectedY]) {
  const [x, y] = view.offset;
  assert.ok(Math.hypot(x - expectedX, y - expectedY) < 0.01, `the position is at ${x}, ${y}`);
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
  const {camera, follow} = createCamera();
  follow(FOLLOW_MODE.THIRD_PERSON);
  camera.toggleNorthUp(eastbound);
  assert.equal(camera.isNorthUpHeld, true);
  camera.stop(eastbound);
  assert.equal(camera.isNorthUpHeld, false);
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

test('following that ended before the first fix leaves the tilt of the map to the orientation button', () => {
  const {camera, direction} = createCamera({bearing: 0, pitch: 40});
  camera.start(FOLLOW_MODE.CENTRED);
  camera.stop(null);
  camera.toggleNorthUp(null);
  assert.deepEqual(direction(), northUp);
  camera.toggleNorthUp(null);
  assert.deepEqual(direction(), {bearing: 0, pitch: 40});
});

test('following a map that was only tilted leaves the orientation button nothing to give back', () => {
  const {camera, follow} = createCamera({bearing: 0, pitch: 40});
  camera.toggleNorthUp(null);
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
  camera.stop(eastbound);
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

test('a dragged third-person view stays on: the position keeps its new place, and the map still turns with it', () => {
  const {camera, view, follow, moveMap} = createCamera();
  follow(FOLLOW_MODE.THIRD_PERSON);
  const [standardX, standardY] = view.offset;
  const {pitch, zoom} = view;
  moveMap({dragPixels: [-60, 90]});
  assert.equal(camera.isThirdPerson, true);

  camera.showFix({coordinates: [19.27, 42.45], heading: 180});
  assertOffset(view, [standardX - 60, standardY + 90]);
  assert.deepEqual(view.center, [19.27, 42.45]);
  assert.deepEqual([view.bearing, view.pitch, view.zoom], [180, pitch, zoom]);
});

test('a turn, tilt and zoom by hand stay part of the third-person view and turn with the person', () => {
  const {camera, view, follow, moveMap} = createCamera();
  follow(FOLLOW_MODE.THIRD_PERSON);
  moveMap({bearing: 120, pitch: 20, zoom: 15.5});
  camera.showFix({coordinates: place, heading: 180});
  assert.deepEqual([view.bearing, view.pitch, view.zoom], [210, 20, 15.5]);

  // Leaving gives the map the direction it had before the view, not the one the hand made.
  camera.stop(eastbound);
  assert.deepEqual([view.bearing, view.pitch], [0, 0]);
});

test('a hand that only drags does not keep a turn it interrupted, nor the snap to north after a gesture', () => {
  const {camera, view, follow, moveMap} = createCamera();
  follow(FOLLOW_MODE.THIRD_PERSON);
  view.bearing = 45;
  moveMap({dragPixels: [30, 0]});
  camera.showFix(eastbound);
  assert.equal(view.bearing, 90);

  camera.showFix({coordinates: place, heading: 5});
  moveMap({bearing: 0});
  // MapLibre can also make the snap a move of its own, right after the gesture.
  moveMap({bearing: 0, isByHand: false});
  camera.showFix({coordinates: place, heading: 5});
  assert.equal(view.bearing, 5);
});

test('the map does not follow while a hand moves it', () => {
  const {camera, view, follow} = createCamera();
  follow(FOLLOW_MODE.THIRD_PERSON);
  camera.noteForeignMoveStart();
  camera.showFix({coordinates: [19.27, 42.45], heading: 180});
  assert.deepEqual(view.center, place);
});

test('the map rests on another place until the person asks for their position, then shows the standard view', () => {
  const lookingAway = [{isInView: false}, {isByHand: false, dragPixels: [50, 0]}];
  for (const move of lookingAway) {
    const {camera, view, follow, moveMap} = createCamera();
    follow(FOLLOW_MODE.THIRD_PERSON);
    const standard = {...view};
    moveMap({...move, zoom: 12, bearing: 10, pitch: 0});
    assert.equal(camera.isResting, true);
    camera.showFix(eastbound);
    assert.equal(view.zoom, 12);

    camera.returnTo(eastbound);
    assert.equal(camera.isThirdPerson, true);
    assert.deepEqual(
      [view.offset, view.bearing, view.pitch, view.zoom],
      [standard.offset, standard.bearing, standard.pitch, standard.zoom]
    );
  }
});

test('dragging the position back into view continues with the view the person sees', () => {
  const {camera, view, follow, moveMap} = createCamera();
  follow(FOLLOW_MODE.THIRD_PERSON);
  moveMap({isInView: false, zoom: 14, pitch: 0});
  moveMap({dragPixels: [10, 10]});
  camera.showFix({coordinates: place, heading: 180});
  assert.deepEqual([view.bearing, view.pitch, view.zoom], [180, 0, 14]);
});

test('north up held in the third-person view survives a drag and a tilt, and a turn by hand ends it', () => {
  const {camera, view, follow, moveMap} = createCamera();
  follow(FOLLOW_MODE.THIRD_PERSON);
  camera.toggleNorthUp(eastbound);
  moveMap({dragPixels: [40, 0], pitch: 30});
  camera.showFix({coordinates: place, heading: 180});
  assert.equal(camera.isNorthUpHeld, true);
  assert.deepEqual([view.bearing, view.pitch], [0, 30]);

  moveMap({bearing: 25});
  assert.equal(camera.isNorthUpHeld, false);
  camera.showFix({coordinates: place, heading: 190});
  assert.equal(view.bearing, 35);
});

test('the orientation button keeps the zoom for north up and then brings the standard third-person view back', () => {
  const {camera, view, follow, moveMap} = createCamera();
  follow(FOLLOW_MODE.THIRD_PERSON);
  const standard = {...view};
  moveMap({dragPixels: [70, 0], bearing: 130, zoom: 14});
  camera.toggleNorthUp(eastbound);
  assert.deepEqual([view.bearing, view.pitch, view.zoom, view.offset], [0, 0, 14, [0, -100]]);
  camera.toggleNorthUp(eastbound);
  assert.deepEqual(
    [view.bearing, view.pitch, view.zoom, view.offset],
    [90, standard.pitch, standard.zoom, standard.offset]
  );
});

test('a turn by hand of a map held north up leaves it flat', () => {
  const {camera, view, follow, moveMap} = createCamera();
  follow(FOLLOW_MODE.THIRD_PERSON);
  camera.toggleNorthUp(eastbound);
  moveMap({bearing: 25});
  camera.showFix(eastbound);
  assert.deepEqual([view.bearing, view.pitch], [25, 0]);
});

test('while the map rests on another place, the orientation button turns it there and back', () => {
  const {camera, view, follow, direction, moveMap} = createCamera();
  follow(FOLLOW_MODE.THIRD_PERSON);
  moveMap({isInView: false, dragPixels: [900, 0], bearing: 60, pitch: 20});
  const {center, offset} = view;
  camera.toggleNorthUp(eastbound);
  assert.deepEqual(direction(), northUp);
  // Looking around does not change what the button gives back.
  moveMap({isInView: false, dragPixels: [10, 0]});
  camera.toggleNorthUp(eastbound);
  assert.deepEqual(direction(), {bearing: 60, pitch: 20});
  assert.equal(camera.isResting, true);
  assert.deepEqual([view.center, view.offset], [center, [offset[0] + 10, offset[1]]]);
});

test('north up is no longer held when one gesture moves the map away and turns it', () => {
  const {camera, follow, moveMap} = createCamera();
  follow(FOLLOW_MODE.THIRD_PERSON);
  camera.toggleNorthUp(eastbound);
  moveMap({isInView: false, bearing: 60});
  assert.equal(camera.isNorthUpHeld, false);
});

test('after a rest the map turns with the person again, whatever the orientation button did meanwhile', () => {
  const travelling = heading => ({coordinates: place, heading});
  for (const pressCount of [1, 2]) {
    const {camera, view, follow, moveMap} = createCamera();
    follow(FOLLOW_MODE.THIRD_PERSON);
    moveMap({isInView: false, dragPixels: [900, 0]});
    for (let press = 0; press < pressCount; press += 1) camera.toggleNorthUp(eastbound);
    moveMap({dragPixels: [-900, 0]});
    if (camera.isNorthUpHeld) camera.toggleNorthUp(eastbound);
    camera.showFix(travelling(180));
    assert.equal(view.bearing, 180);
    camera.showFix(travelling(270));
    assert.equal(view.bearing, 270);
  }
});

test('the orientation button pressed while the map still glides away turns the place that the person looks at', () => {
  const {camera, map, view, follow, direction} = createCamera();
  follow(FOLLOW_MODE.THIRD_PERSON);
  camera.noteForeignMoveStart();
  view.offset = [900, 0];
  map.stop = () => camera.noteForeignMoveEnd({isByHand: true, isInView: false, coordinates: view.center});
  camera.toggleNorthUp(eastbound);
  assert.deepEqual(direction(), northUp);
  assert.equal(camera.isResting, true);
  assert.deepEqual(view.offset, [900, 0]);
});
