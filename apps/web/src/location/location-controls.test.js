import test from 'node:test';
import assert from 'node:assert/strict';
import {LocationControls} from './location-controls.js';
import {FOLLOW_MODE} from './follow-mode.js';

const FIRST_COORDINATES = [19.2627, 42.4411];
const SECOND_COORDINATES = [19.2727, 42.4511];
const STALE_FIX_AGE_MILLISECONDS = 31_000;

const liveFix = coordinates => ({state: 'live', fix: {coordinates, accuracy: 18}, age: 0});

function createHarness({hasExploredMap = true, prefersReducedMotion = true} = {}) {
  const elements = new Map();
  globalThis.document = {
    getElementById(id) {
      if (!elements.has(id)) {
        elements.set(id, {dataset: {}, attributes: new Map(), textContent: '', setAttribute(name, value) {
          this.attributes.set(name, value);
        }});
      }
      return elements.get(id);
    }
  };

  const moves = [];
  const closed = [];
  const notifications = [];
  let followingChangeCount = 0;
  const view = {center: FIRST_COORDINATES, zoom: 16, bearing: 0, pitch: 0, isMoving: false};
  const map = {
    getSource: () => ({setData() {}}),
    getZoom: () => view.zoom,
    getBearing: () => view.bearing,
    getPitch: () => view.pitch,
    getCenter: () => ({lng: view.center[0], lat: view.center[1]}),
    isMoving: () => view.isMoving,
    project(coordinates) {
      const [longitude, latitude] = Array.isArray(coordinates) ? coordinates : [coordinates.lng, coordinates.lat];
      const pixelsPerDegree = 90_000;
      return {
        x: 200 + (longitude - view.center[0]) * pixelsPerDegree,
        y: 400 - (latitude - view.center[1]) * pixelsPerDegree
      };
    },
    easeTo(options, metadata) {
      const {center = view.center, zoom = view.zoom, bearing = view.bearing, pitch = view.pitch} = options;
      Object.assign(view, {center, zoom, bearing, pitch});
      moves.push({options, metadata});
    }
  };
  const interfaceStub = {
    mapOffset: () => [0, 0],
    mapArea: () => ({left: 0, right: 400, top: 0, framingBottom: 800}),
    isPointOnFreeMap: ({x, y}) => x >= 0 && x <= 400 && y >= 0 && y <= 800,
    close() {
      closed.push('interface');
    }
  };
  const context = {
    map: () => map,
    mapSize: () => ({width: 400, height: 800}),
    interface: () => interfaceStub,
    hasExploredMap: () => hasExploredMap,
    onAutomaticCameraMove() {},
    closeSelection() {
      closed.push('selection');
    },
    notify(message) {
      notifications.push(message);
    },
    onFollowingChanged() {
      followingChangeCount += 1;
    },
    prefersReducedMotion
  };
  const controls = new LocationControls(context);
  // A drag that ends with center in the middle of the map. The microtask is where centred following ends.
  const dragMapTo = async center => {
    const byHand = {originalEvent: {}};
    controls.noteCameraMoveStart(byHand);
    await Promise.resolve();
    view.center = center;
    controls.noteCameraMoveEnd(byHand);
  };
  return {
    controls,
    view,
    dragMapTo,
    badge: globalThis.document.getElementById('position-badge'),
    action: globalThis.document.getElementById('position-action'),
    icon: globalThis.document.getElementById('position-icon'),
    status: globalThis.document.getElementById('position-status'),
    followingChanges: () => followingChangeCount,
    moves,
    closed,
    notifications
  };
}

// The button has to show the same mode as the camera uses.
function assertFollowMode(harness, mode) {
  assert.equal(harness.controls.isFollowing, mode !== FOLLOW_MODE.NONE);
  assert.equal(harness.controls.isThirdPerson, mode === FOLLOW_MODE.THIRD_PERSON);
  assert.equal(harness.badge.dataset.following, mode);
}

test('starting with a usable fix follows that fix and closes the open panels', () => {
  const harness = createHarness();
  harness.controls.render(liveFix(FIRST_COORDINATES));

  harness.controls.pressLocationButton();

  assertFollowMode(harness, FOLLOW_MODE.CENTRED);
  assert.deepEqual(harness.closed, ['interface', 'selection']);
  assert.equal(harness.moves.length, 1);
  assert.deepEqual(harness.moves[0].options.center, FIRST_COORDINATES);
  assert.deepEqual(harness.moves[0].metadata, {isLocationFollowMove: true});
});

test('only a new fix moves the camera while following', () => {
  const harness = createHarness();
  harness.controls.render(liveFix(FIRST_COORDINATES));
  harness.controls.pressLocationButton();

  harness.controls.render(liveFix(SECOND_COORDINATES));
  harness.controls.render(liveFix(SECOND_COORDINATES));

  assert.deepEqual(
    harness.moves.map(move => move.options.center),
    [FIRST_COORDINATES, SECOND_COORDINATES]
  );
});

test('presses go from off to centred, to the third-person view and back to off', () => {
  const harness = createHarness();
  const {controls, action, icon} = harness;
  const label = () => action.attributes.get('aria-label');
  controls.render(liveFix(FIRST_COORDINATES));
  assert.equal(label(), 'Follow your location. You are here · ±18 m');

  controls.pressLocationButton();
  assertFollowMode(harness, FOLLOW_MODE.CENTRED);
  assert.equal(label(), 'Turn the map with me. The map follows you. You are here · ±18 m');
  assert.equal(icon.attributes.get('href'), '#i-locate');

  controls.pressLocationButton();
  assertFollowMode(harness, FOLLOW_MODE.THIRD_PERSON);
  assert.equal(label(), 'Stop following. The map turns with you. You are here · ±18 m');
  assert.equal(icon.attributes.get('href'), '#i-third-person');

  controls.pressLocationButton();
  assertFollowMode(harness, FOLLOW_MODE.NONE);
  assert.deepEqual(harness.moves.map(({options}) => options.pitch), [0, 55, 0]);
  assert.equal(harness.followingChanges(), 3);

  controls.render(liveFix(SECOND_COORDINATES));
  assert.equal(harness.moves.length, 3);
});

test('a foreign camera move stops following, but a follow move does not', async () => {
  const harness = createHarness();
  harness.controls.render(liveFix(FIRST_COORDINATES));
  harness.controls.pressLocationButton();

  harness.controls.noteCameraMoveStart({isLocationFollowMove: true});
  await Promise.resolve();
  assertFollowMode(harness, FOLLOW_MODE.CENTRED);

  harness.controls.noteCameraMoveStart({});
  await Promise.resolve();
  assertFollowMode(harness, FOLLOW_MODE.NONE);
});

test('a resize cancels a pending foreign camera move', async () => {
  const harness = createHarness();
  harness.controls.render(liveFix(FIRST_COORDINATES));
  harness.controls.pressLocationButton();

  harness.controls.noteCameraMoveStart({});
  harness.controls.noteMapResize();
  await Promise.resolve();

  assertFollowMode(harness, FOLLOW_MODE.CENTRED);
});

test('following can start before the first fix and centres on that fix when it arrives', () => {
  const harness = createHarness({hasExploredMap: false});
  harness.controls.render({state: 'acquiring', fix: null, age: null});

  harness.controls.pressLocationButton();

  assertFollowMode(harness, FOLLOW_MODE.CENTRED);
  assert.deepEqual(harness.closed, ['interface', 'selection']);
  assert.equal(harness.moves.length, 0);

  harness.controls.render(liveFix(FIRST_COORDINATES));

  assertFollowMode(harness, FOLLOW_MODE.CENTRED);
  assert.deepEqual(harness.moves.map(move => move.options.center), [FIRST_COORDINATES]);
});

test('retrying a stale fix renews the watch and follows a fresh fix at the same coordinates', async t => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalSecureContext = Object.getOwnPropertyDescriptor(globalThis, 'isSecureContext');
  const originalSetInterval = globalThis.setInterval;
  t.after(() => {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else delete globalThis.navigator;
    if (originalSecureContext) Object.defineProperty(globalThis, 'isSecureContext', originalSecureContext);
    else delete globalThis.isSecureContext;
    globalThis.setInterval = originalSetInterval;
  });

  const watchers = new Map();
  const createdWatchIds = [];
  const clearedWatchIds = [];
  let nextWatchId = 0;
  const geolocation = {
    watchPosition(onSuccess) {
      nextWatchId += 1;
      watchers.set(nextWatchId, onSuccess);
      createdWatchIds.push(nextWatchId);
      return nextWatchId;
    },
    clearWatch(watchId) {
      watchers.delete(watchId);
      clearedWatchIds.push(watchId);
    }
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      geolocation,
      permissions: {
        async query() {
          return {state: 'granted', addEventListener() {}};
        }
      }
    }
  });
  Object.defineProperty(globalThis, 'isSecureContext', {configurable: true, value: true});
  globalThis.setInterval = () => 0;

  const harness = createHarness();
  harness.controls.start();
  await Promise.resolve();

  assert.deepEqual(createdWatchIds, [1]);
  watchers.get(1)({
    coords: {longitude: FIRST_COORDINATES[0], latitude: FIRST_COORDINATES[1], accuracy: 18},
    timestamp: Date.now()
  });
  assert.equal(harness.controls.state, 'live');

  harness.controls.pressLocationButton();

  assertFollowMode(harness, FOLLOW_MODE.CENTRED);
  assert.deepEqual(harness.moves.map(move => move.options.center), [FIRST_COORDINATES]);

  harness.controls.noteCameraMoveStart({});
  await Promise.resolve();
  assertFollowMode(harness, FOLLOW_MODE.NONE);

  watchers.get(1)({
    coords: {longitude: FIRST_COORDINATES[0], latitude: FIRST_COORDINATES[1], accuracy: 18},
    timestamp: Date.now() - STALE_FIX_AGE_MILLISECONDS
  });
  assert.equal(harness.controls.state, 'stale');

  harness.controls.pressLocationButton();

  assertFollowMode(harness, FOLLOW_MODE.CENTRED);
  assert.deepEqual(createdWatchIds, [1, 2]);
  assert.deepEqual(clearedWatchIds, [1]);
  assert.deepEqual([...watchers.keys()], [2]);

  watchers.get(2)({
    coords: {longitude: FIRST_COORDINATES[0], latitude: FIRST_COORDINATES[1], accuracy: 18},
    timestamp: Date.now()
  });

  assert.equal(harness.controls.state, 'live');
  assert.deepEqual(harness.moves.map(move => move.options.center), [FIRST_COORDINATES, FIRST_COORDINATES]);
});

test('a failed fix stops following and explains why', () => {
  const harness = createHarness();
  harness.controls.render(liveFix(FIRST_COORDINATES));
  harness.controls.pressLocationButton();

  harness.controls.render({state: 'denied', fix: null, age: null});

  assertFollowMode(harness, FOLLOW_MODE.NONE);
  assert.deepEqual(harness.notifications, ['Location blocked in browser settings']);
});

test('location status explains the fallback until a fix arrives', () => {
  const harness = createHarness({hasExploredMap: false});

  harness.controls.render({state: 'acquiring', fix: null, age: null});

  assert.equal(harness.status.textContent, 'Finding your location… · default view: Podgorica');
  assert.equal(
    harness.action.attributes.get('aria-label'),
    'Locate me. Finding your location… · default view: Podgorica'
  );

  harness.controls.render(liveFix(FIRST_COORDINATES));

  assert.equal(harness.status.textContent, 'You are here · ±18 m');
  assert.equal(harness.action.attributes.get('aria-label'), 'Follow your location. You are here · ±18 m');
});

test('following stops after a foreign move and refresh does not recenter on the old fix', async () => {
  const harness = createHarness();
  harness.controls.render({state: 'acquiring', fix: null, age: null});

  harness.controls.pressLocationButton();
  harness.controls.render(liveFix(FIRST_COORDINATES));
  harness.controls.noteCameraMoveStart({});
  await Promise.resolve();
  harness.controls.refresh();

  assertFollowMode(harness, FOLLOW_MODE.NONE);
  assert.deepEqual(harness.moves.map(move => move.options.center), [FIRST_COORDINATES]);
});

test('a followed route turns with every fix and stays on while the person looks around', async () => {
  const harness = createHarness();
  const fixAt = (coordinates, heading, timestamp) => {
    const snapshot = liveFix(coordinates);
    return {...snapshot, fix: {...snapshot.fix, heading, timestamp}};
  };
  harness.controls.render(fixAt(FIRST_COORDINATES, 90, 1000));
  harness.controls.startRouteFollowing(() => ({bearing: 45, zoom: 18}));
  harness.controls.render(fixAt(SECOND_COORDINATES, 180, 2000));
  const framing = harness.moves.map(({options: {center, bearing, zoom}}) => ({center, bearing, zoom}));
  assert.deepEqual(framing, [
    {center: FIRST_COORDINATES, bearing: 90, zoom: 18},
    {center: SECOND_COORDINATES, bearing: 180, zoom: 18}
  ]);

  // With the position still on the map, the map goes on moving with it.
  await harness.dragMapTo([SECOND_COORDINATES[0] + 0.001, SECOND_COORDINATES[1]]);
  assertFollowMode(harness, FOLLOW_MODE.THIRD_PERSON);
  harness.controls.render(fixAt(FIRST_COORDINATES, 0, 3000));
  assert.deepEqual(harness.moves.at(-1).options.center, FIRST_COORDINATES);
  assert.equal(Math.round(harness.moves.at(-1).options.offset[0]), -90);

  const moveCount = harness.moves.length;
  assert.deepEqual(harness.controls.stopRouteFollowing(), {bearing: 0, pitch: 0});
  assertFollowMode(harness, FOLLOW_MODE.NONE);
  assert.equal(harness.moves.length, moveCount);
});

test('away from the position a press only brings the map back, and the next one changes the state', async () => {
  const harness = createHarness();
  const label = () => harness.action.attributes.get('aria-label');
  harness.controls.render(liveFix(FIRST_COORDINATES));
  await harness.dragMapTo(SECOND_COORDINATES);
  assert.equal(label(), 'Back to your location. You are here · ±18 m');

  // The next press may come before the map has arrived.
  harness.view.isMoving = true;
  harness.controls.pressLocationButton();
  assertFollowMode(harness, FOLLOW_MODE.NONE);
  assert.deepEqual(harness.moves.map(move => move.options.center), [FIRST_COORDINATES]);
  assert.deepEqual(harness.closed, ['interface', 'selection']);
  harness.view.center = SECOND_COORDINATES;
  harness.controls.pressLocationButton();
  assertFollowMode(harness, FOLLOW_MODE.CENTRED);
});

test('away from an old position a press goes to it and asks for a new one, without changing the state', async () => {
  const harness = createHarness();
  harness.controls.render({...liveFix(FIRST_COORDINATES), state: 'stale'});
  await harness.dragMapTo(SECOND_COORDINATES);
  harness.controls.pressLocationButton();
  assertFollowMode(harness, FOLLOW_MODE.NONE);
  assert.deepEqual(harness.view.center, FIRST_COORDINATES);
  // The answer moves the map once more, still without following.
  harness.controls.render(liveFix(SECOND_COORDINATES));
  assert.deepEqual(harness.view.center, SECOND_COORDINATES);
  assertFollowMode(harness, FOLLOW_MODE.NONE);
});

test('a position asked for on the way back does not pull the map from where the person looks by then', async () => {
  const harness = createHarness();
  harness.controls.render({...liveFix(FIRST_COORDINATES), state: 'stale'});
  await harness.dragMapTo(SECOND_COORDINATES);
  harness.controls.pressLocationButton();
  await harness.dragMapTo(SECOND_COORDINATES);
  harness.controls.render(liveFix(FIRST_COORDINATES));
  assert.deepEqual(harness.view.center, SECOND_COORDINATES);
});

test('an old position is still a place to go back to while the browser looks for a new one', async () => {
  for (const mode of [FOLLOW_MODE.NONE, FOLLOW_MODE.THIRD_PERSON]) {
    const harness = createHarness();
    const {controls} = harness;
    controls.render(liveFix(FIRST_COORDINATES));
    if (mode === FOLLOW_MODE.THIRD_PERSON) {
      controls.pressLocationButton();
      controls.pressLocationButton();
    }
    controls.render({...liveFix(FIRST_COORDINATES), state: 'acquiring'});
    await harness.dragMapTo(SECOND_COORDINATES);
    controls.pressLocationButton();
    assertFollowMode(harness, mode);
    assert.deepEqual(harness.view.center, FIRST_COORDINATES);
  }
});

test('a dismissed permission prompt is explained after a press that only brings the map back', async () => {
  const harness = createHarness();
  harness.controls.render({...liveFix(FIRST_COORDINATES), state: 'stale'});
  await harness.dragMapTo(SECOND_COORDINATES);
  harness.controls.pressLocationButton();
  harness.controls.render({state: 'prompt', fix: null, age: null, isPromptDismissed: true});
  assert.deepEqual(harness.notifications, ['Allow location to see where you are']);
});

test('turning the third-person view off on the way back to an old position still ends at that position', async () => {
  const harness = createHarness();
  const {controls, view} = harness;
  controls.render(liveFix(FIRST_COORDINATES));
  controls.pressLocationButton();
  controls.pressLocationButton();
  controls.render({...liveFix(FIRST_COORDINATES), state: 'stale'});
  await harness.dragMapTo(SECOND_COORDINATES);
  view.isMoving = true;
  controls.pressLocationButton();
  view.center = SECOND_COORDINATES;
  controls.pressLocationButton();
  assertFollowMode(harness, FOLLOW_MODE.NONE);
  assert.deepEqual(view.center, FIRST_COORDINATES);
});

test('a way back that something else cut short leaves the map away from the position', async () => {
  const harness = createHarness();
  const {controls, view, action} = harness;
  controls.render(liveFix(FIRST_COORDINATES));
  await harness.dragMapTo(SECOND_COORDINATES);
  view.isMoving = true;
  controls.pressLocationButton();
  Object.assign(view, {center: SECOND_COORDINATES, isMoving: false});
  controls.noteCameraMoveEnd({isLocationFollowMove: true});
  await Promise.resolve();
  assert.match(action.attributes.get('aria-label'), /^Back to your location/);
});

test('a fix that arrives while the map is on its way back does not make the next press bring it back again', async () => {
  const harness = createHarness();
  const {controls, view} = harness;
  controls.render(liveFix(FIRST_COORDINATES));
  controls.pressLocationButton();
  controls.pressLocationButton();
  await harness.dragMapTo(SECOND_COORDINATES);
  assert.equal(harness.icon.attributes.get('href'), '#i-third-person-away');
  view.isMoving = true;
  controls.pressLocationButton();
  view.center = SECOND_COORDINATES;
  controls.noteCameraMoveEnd({isLocationFollowMove: true});
  assert.equal(harness.icon.attributes.get('href'), '#i-third-person');
  controls.pressLocationButton();
  assertFollowMode(harness, FOLLOW_MODE.NONE);
});

test('the third-person view ends by the location button alone, once the map is back at the position', async () => {
  const harness = createHarness();
  const {controls} = harness;
  controls.render(liveFix(FIRST_COORDINATES));
  controls.pressLocationButton();
  controls.pressLocationButton();
  await harness.dragMapTo(SECOND_COORDINATES);
  assertFollowMode(harness, FOLLOW_MODE.THIRD_PERSON);
  const moveCount = harness.moves.length;
  controls.render({...liveFix(FIRST_COORDINATES), fix: {coordinates: FIRST_COORDINATES, accuracy: 9, timestamp: 1}});
  assert.equal(harness.moves.length, moveCount);

  controls.pressLocationButton();
  assertFollowMode(harness, FOLLOW_MODE.THIRD_PERSON);
  assert.deepEqual(harness.view.center, FIRST_COORDINATES);
  controls.pressLocationButton();
  assertFollowMode(harness, FOLLOW_MODE.NONE);
});

test('a map resize does not count as moving the third-person view', async () => {
  const harness = createHarness();
  harness.controls.render(liveFix(FIRST_COORDINATES));
  harness.controls.pressLocationButton();
  harness.controls.pressLocationButton();
  harness.controls.noteCameraMoveStart({});
  harness.controls.noteMapResize();
  harness.controls.noteCameraMoveEnd({});
  harness.controls.render(liveFix(SECOND_COORDINATES));
  assert.deepEqual(harness.view.center, SECOND_COORDINATES);
});

test('turning the map north up keeps following, also while the position is out of date', () => {
  const harness = createHarness();
  const headingEast = {...liveFix(FIRST_COORDINATES), fix: {coordinates: FIRST_COORDINATES, accuracy: 18, heading: 90}};
  harness.controls.render(headingEast);
  harness.controls.pressLocationButton();
  harness.controls.pressLocationButton();
  harness.controls.toggleNorthUp();
  assert.equal(harness.controls.isNorthUpHeld, true);
  const {center, bearing, pitch} = harness.moves.at(-1).options;
  assert.deepEqual({center, bearing, pitch}, {center: FIRST_COORDINATES, bearing: 0, pitch: 0});

  // In a tunnel the position is old. Turning the map back must not end following there either.
  harness.controls.render({...headingEast, state: 'stale'});
  harness.controls.toggleNorthUp();
  assert.equal(harness.moves.at(-1).options.bearing, 90);
  assert.deepEqual(harness.moves.at(-1).metadata, {isLocationFollowMove: true});
  assertFollowMode(harness, FOLLOW_MODE.THIRD_PERSON);
});

test('the third-person view says once that the position is lost, stays on, and goes on with the next fix', () => {
  const harness = createHarness();
  harness.controls.render(liveFix(FIRST_COORDINATES));
  harness.controls.pressLocationButton();
  harness.controls.pressLocationButton();
  harness.controls.render({state: 'unavailable', fix: null, age: null});
  harness.controls.render({state: 'unavailable', fix: null, age: null});
  assertFollowMode(harness, FOLLOW_MODE.THIRD_PERSON);
  assert.equal(harness.notifications.length, 1);
  harness.controls.render(liveFix(SECOND_COORDINATES));
  assert.deepEqual(harness.view.center, SECOND_COORDINATES);
});

test('navigation still follows the first fix when it comes after a timeout', () => {
  const harness = createHarness();
  harness.controls.startRouteFollowing(() => ({bearing: 0, zoom: 18}));
  harness.controls.render({state: 'timeout', fix: null, age: null});
  harness.controls.render(liveFix(FIRST_COORDINATES));
  assertFollowMode(harness, FOLLOW_MODE.THIRD_PERSON);
  assert.equal(harness.moves.at(-1).options.zoom, 18);

  harness.controls.render({state: 'denied', fix: null, age: null});
  assertFollowMode(harness, FOLLOW_MODE.NONE);
});

test('a followed fix moves the camera for as long as fixes are apart', testContext => {
  const harness = createHarness({prefersReducedMotion: false});
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  testContext.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  const fixAt = timestamp => ({state: 'live', fix: {coordinates: FIRST_COORDINATES, accuracy: 18, timestamp}, age: 0});
  harness.controls.render(fixAt(1000));
  harness.controls.startRouteFollowing(() => ({bearing: 0, zoom: 18}));
  harness.controls.render(fixAt(1900));
  // The tracker repeats a fix to update its age; that must not restart the movement.
  harness.controls.render(fixAt(1900));
  assert.deepEqual(harness.moves.slice(1).map(move => move.options.duration), [900]);
});

test('an orientation press during an app flight waits until the map arrives, then turns there', async () => {
  const {controls, view, moves} = createHarness();
  Object.assign(view, {zoom: 12, bearing: 45});

  controls.noteCameraMoveStart({});
  controls.toggleNorthUp();
  assert.deepEqual(moves, []);
  assert.equal(controls.isNorthUpHeld, false);

  Object.assign(view, {center: SECOND_COORDINATES, zoom: 15});
  controls.noteCameraMoveEnd({});
  await Promise.resolve();

  assert.equal(moves.length, 1);
  assert.equal(controls.isNorthUpHeld, true);
  assert.deepEqual(
    {center: view.center, zoom: view.zoom, bearing: view.bearing, pitch: view.pitch},
    {center: SECOND_COORDINATES, zoom: 15, bearing: 0, pitch: 0}
  );
});

test('a second orientation press during the same app flight cancels the first one', async () => {
  const {controls, view, moves} = createHarness();
  view.bearing = 45;

  controls.noteCameraMoveStart({});
  controls.toggleNorthUp();
  controls.toggleNorthUp();
  Object.assign(view, {center: SECOND_COORDINATES, zoom: 15});
  controls.noteCameraMoveEnd({});
  await Promise.resolve();

  assert.deepEqual(moves, []);
  assert.equal(controls.isNorthUpHeld, false);
  assert.equal(view.bearing, 45);
});

test('an orientation press waits when another app flight replaces the first one', async () => {
  const {controls, view, moves} = createHarness();
  Object.assign(view, {zoom: 12, bearing: 45});

  controls.noteCameraMoveStart({});
  controls.toggleNorthUp();

  // MapLibre ends the interrupted flight synchronously before starting the replacement flight.
  view.zoom = 13;
  controls.noteCameraMoveEnd({});
  controls.noteCameraMoveStart({});
  await Promise.resolve();
  assert.deepEqual(moves, []);
  assert.equal(view.bearing, 45);

  Object.assign(view, {center: SECOND_COORDINATES, zoom: 15});
  controls.noteCameraMoveEnd({});
  await Promise.resolve();

  assert.equal(moves.length, 1);
  assert.equal(controls.isNorthUpHeld, true);
  assert.deepEqual(
    {center: view.center, zoom: view.zoom, bearing: view.bearing},
    {center: SECOND_COORDINATES, zoom: 15, bearing: 0}
  );
});

test('a hand taking over the map during an app flight drops a waiting orientation press', async () => {
  const harness = createHarness();
  const {controls, view, moves} = harness;
  view.bearing = 45;

  controls.noteCameraMoveStart({});
  controls.toggleNorthUp();
  controls.noteHandOnMap();
  controls.noteCameraMoveEnd({});
  await Promise.resolve();
  await harness.dragMapTo(SECOND_COORDINATES);

  assert.deepEqual(moves, []);
  assert.equal(controls.isNorthUpHeld, false);
  assert.deepEqual({center: view.center, bearing: view.bearing}, {center: SECOND_COORDINATES, bearing: 45});
});

test('an orientation press during an unfollowed return waits until the return ends, even if cut short', async () => {
  const harness = createHarness();
  const {controls, view, moves} = harness;
  controls.render(liveFix(FIRST_COORDINATES));
  await harness.dragMapTo(SECOND_COORDINATES);
  Object.assign(view, {zoom: 15, bearing: 45, isMoving: true});

  controls.pressLocationButton();
  assert.equal(moves.length, 1);
  // The return is still partway to zoom 16 when the orientation button is pressed.
  Object.assign(view, {center: SECOND_COORDINATES, zoom: 15.5});
  controls.toggleNorthUp();
  assert.equal(moves.length, 1);
  assert.equal(controls.isNorthUpHeld, false);

  Object.assign(view, {center: FIRST_COORDINATES, zoom: 16, isMoving: false});
  controls.noteCameraMoveEnd({isLocationFollowMove: true});
  await Promise.resolve();

  assert.equal(moves.length, 2);
  assert.equal(controls.isNorthUpHeld, true);
  assert.deepEqual(
    {center: view.center, zoom: view.zoom, bearing: view.bearing},
    {center: FIRST_COORDINATES, zoom: 16, bearing: 0}
  );

  // If a return stops short with the position still out of view, the waiting press still runs once the map stands still.
  await harness.dragMapTo(SECOND_COORDINATES);
  view.isMoving = true;
  controls.pressLocationButton();
  Object.assign(view, {center: SECOND_COORDINATES, zoom: 15.5});
  controls.toggleNorthUp();
  assert.equal(moves.length, 3);

  view.isMoving = false;
  controls.noteCameraMoveEnd({isLocationFollowMove: true});
  await Promise.resolve();

  assert.equal(moves.length, 4);
  assert.equal(controls.isNorthUpHeld, false);
  assert.deepEqual(
    {center: view.center, zoom: view.zoom, bearing: view.bearing},
    {center: SECOND_COORDINATES, zoom: 15.5, bearing: 45}
  );
});

test('starting following or navigation drops a waiting orientation press', async () => {
  const harness = createHarness();
  const {controls, view} = harness;
  const headingEast = {...liveFix(FIRST_COORDINATES), fix: {coordinates: FIRST_COORDINATES, accuracy: 18, heading: 90}};
  controls.render(headingEast);
  view.bearing = 45;

  controls.noteCameraMoveStart({});
  controls.toggleNorthUp();
  controls.startRouteFollowing(() => ({bearing: 90, zoom: 18}));
  controls.noteCameraMoveEnd({});
  controls.noteCameraMoveStart({isLocationFollowMove: true});
  await Promise.resolve();

  assert.equal(controls.isNorthUpHeld, false);
  assert.deepEqual({bearing: view.bearing, pitch: view.pitch}, {bearing: 90, pitch: 55});
});
