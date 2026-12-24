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
  const map = {
    getSource: () => ({setData() {}}),
    getZoom: () => 16,
    getBearing: () => 0,
    getPitch: () => 0,
    isMoving: () => false,
    easeTo(options, metadata) {
      moves.push({options, metadata});
    }
  };
  const interfaceStub = {
    mapOffset: () => [0, 0],
    mapArea: () => ({left: 0, right: 400, top: 0, framingBottom: 800}),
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
  return {
    controls: new LocationControls(context),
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

  harness.controls.cycleFollowing();

  assertFollowMode(harness, FOLLOW_MODE.CENTRED);
  assert.deepEqual(harness.closed, ['interface', 'selection']);
  assert.equal(harness.moves.length, 1);
  assert.deepEqual(harness.moves[0].options.center, FIRST_COORDINATES);
  assert.deepEqual(harness.moves[0].metadata, {isLocationFollowMove: true});
});

test('only a new fix moves the camera while following', () => {
  const harness = createHarness();
  harness.controls.render(liveFix(FIRST_COORDINATES));
  harness.controls.cycleFollowing();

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

  controls.cycleFollowing();
  assertFollowMode(harness, FOLLOW_MODE.CENTRED);
  assert.equal(label(), 'Turn the map with me. The map follows you. You are here · ±18 m');
  assert.equal(icon.attributes.get('href'), '#i-locate');

  controls.cycleFollowing();
  assertFollowMode(harness, FOLLOW_MODE.THIRD_PERSON);
  assert.equal(label(), 'Stop following. The map turns with you. You are here · ±18 m');
  assert.equal(icon.attributes.get('href'), '#i-third-person');

  controls.cycleFollowing();
  assertFollowMode(harness, FOLLOW_MODE.NONE);
  assert.deepEqual(harness.moves.map(({options}) => options.pitch), [0, 55, 0]);
  assert.equal(harness.followingChanges(), 3);

  controls.render(liveFix(SECOND_COORDINATES));
  assert.equal(harness.moves.length, 3);
});

test('a foreign camera move stops following, but a follow move does not', async () => {
  const harness = createHarness();
  harness.controls.render(liveFix(FIRST_COORDINATES));
  harness.controls.cycleFollowing();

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
  harness.controls.cycleFollowing();

  harness.controls.noteCameraMoveStart({});
  harness.controls.noteMapResize();
  await Promise.resolve();

  assertFollowMode(harness, FOLLOW_MODE.CENTRED);
});

test('following can start before the first fix and centres on that fix when it arrives', () => {
  const harness = createHarness({hasExploredMap: false});
  harness.controls.render({state: 'acquiring', fix: null, age: null});

  harness.controls.cycleFollowing();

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

  harness.controls.cycleFollowing();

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

  harness.controls.cycleFollowing();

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
  harness.controls.cycleFollowing();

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

  harness.controls.cycleFollowing();
  harness.controls.render(liveFix(FIRST_COORDINATES));
  harness.controls.noteCameraMoveStart({});
  await Promise.resolve();
  harness.controls.refresh();

  assertFollowMode(harness, FOLLOW_MODE.NONE);
  assert.deepEqual(harness.moves.map(move => move.options.center), [FIRST_COORDINATES]);
});

test('a followed route turns with every fix, and pauses when the person looks around', async () => {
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

  harness.controls.noteCameraMoveStart({});
  await Promise.resolve();
  assertFollowMode(harness, FOLLOW_MODE.NONE);
  harness.controls.render(fixAt(FIRST_COORDINATES, 0, 3000));
  assert.equal(harness.moves.length, 2);

  // The button starts its round again, and the way ahead is the direction of the last fix.
  harness.controls.cycleFollowing();
  harness.controls.cycleFollowing();
  assertFollowMode(harness, FOLLOW_MODE.THIRD_PERSON);
  assert.equal(harness.moves.at(-1).options.bearing, 0);

  const moveCount = harness.moves.length;
  assert.deepEqual(harness.controls.stopRouteFollowing(), {bearing: 0, pitch: 0});
  assertFollowMode(harness, FOLLOW_MODE.NONE);
  assert.equal(harness.moves.length, moveCount);
});

test('turning the map north up keeps following, also while the position is out of date', () => {
  const harness = createHarness();
  const headingEast = {...liveFix(FIRST_COORDINATES), fix: {coordinates: FIRST_COORDINATES, accuracy: 18, heading: 90}};
  harness.controls.render(headingEast);
  harness.controls.cycleFollowing();
  harness.controls.cycleFollowing();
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
