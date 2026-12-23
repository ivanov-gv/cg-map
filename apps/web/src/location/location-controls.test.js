import test from 'node:test';
import assert from 'node:assert/strict';
import {LocationControls} from './location-controls.js';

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
  const map = {
    getSource: () => ({setData() {}}),
    getZoom: () => 16,
    easeTo(options, metadata) {
      moves.push({options, metadata});
    }
  };
  const interfaceStub = {
    mapOffset: () => [0, 0],
    close() {
      closed.push('interface');
    }
  };
  const context = {
    map: () => map,
    interface: () => interfaceStub,
    hasExploredMap: () => hasExploredMap,
    onAutomaticCameraMove() {},
    closeSelection() {
      closed.push('selection');
    },
    notify(message) {
      notifications.push(message);
    },
    prefersReducedMotion
  };
  return {
    controls: new LocationControls(context),
    badge: globalThis.document.getElementById('position-badge'),
    action: globalThis.document.getElementById('position-action'),
    status: globalThis.document.getElementById('position-status'),
    moves,
    closed,
    notifications
  };
}

function assertPressed(harness, isFollowing) {
  assert.equal(harness.controls.isFollowing, isFollowing);
  assert.equal(harness.badge.dataset.following, String(isFollowing));
  assert.equal(harness.action.attributes.get('aria-pressed'), String(isFollowing));
}

test('starting with a usable fix follows that fix and closes the open panels', () => {
  const harness = createHarness();
  harness.controls.render(liveFix(FIRST_COORDINATES));

  harness.controls.toggleFollowing();

  assertPressed(harness, true);
  assert.deepEqual(harness.closed, ['interface', 'selection']);
  assert.equal(harness.moves.length, 1);
  assert.deepEqual(harness.moves[0].options.center, FIRST_COORDINATES);
  assert.deepEqual(harness.moves[0].metadata, {isLocationFollowMove: true});
});

test('only a new fix moves the camera while following', () => {
  const harness = createHarness();
  harness.controls.render(liveFix(FIRST_COORDINATES));
  harness.controls.toggleFollowing();

  harness.controls.render(liveFix(SECOND_COORDINATES));
  harness.controls.render(liveFix(SECOND_COORDINATES));

  assert.deepEqual(
    harness.moves.map(move => move.options.center),
    [FIRST_COORDINATES, SECOND_COORDINATES]
  );
});

test('a second click stops following and later fixes hold the camera', () => {
  const harness = createHarness();
  harness.controls.render(liveFix(FIRST_COORDINATES));
  harness.controls.toggleFollowing();
  harness.controls.toggleFollowing();

  harness.controls.render(liveFix(SECOND_COORDINATES));

  assertPressed(harness, false);
  assert.deepEqual(harness.moves.map(move => move.options.center), [FIRST_COORDINATES]);
});

test('a foreign camera move stops following, but a follow move does not', async () => {
  const harness = createHarness();
  harness.controls.render(liveFix(FIRST_COORDINATES));
  harness.controls.toggleFollowing();

  harness.controls.noteCameraMoveStart({isLocationFollowMove: true});
  await Promise.resolve();
  assertPressed(harness, true);

  harness.controls.noteCameraMoveStart({});
  await Promise.resolve();
  assertPressed(harness, false);
});

test('a resize cancels a pending foreign camera move', async () => {
  const harness = createHarness();
  harness.controls.render(liveFix(FIRST_COORDINATES));
  harness.controls.toggleFollowing();

  harness.controls.noteCameraMoveStart({});
  harness.controls.noteMapResize();
  await Promise.resolve();

  assertPressed(harness, true);
});

test('following can start before the first fix and centres on that fix when it arrives', () => {
  const harness = createHarness({hasExploredMap: false});
  harness.controls.render({state: 'acquiring', fix: null, age: null});

  harness.controls.toggleFollowing();

  assertPressed(harness, true);
  assert.deepEqual(harness.closed, ['interface', 'selection']);
  assert.equal(harness.moves.length, 0);

  harness.controls.render(liveFix(FIRST_COORDINATES));

  assertPressed(harness, true);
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

  harness.controls.toggleFollowing();

  assertPressed(harness, true);
  assert.deepEqual(harness.moves.map(move => move.options.center), [FIRST_COORDINATES]);

  harness.controls.noteCameraMoveStart({});
  await Promise.resolve();
  assertPressed(harness, false);

  watchers.get(1)({
    coords: {longitude: FIRST_COORDINATES[0], latitude: FIRST_COORDINATES[1], accuracy: 18},
    timestamp: Date.now() - STALE_FIX_AGE_MILLISECONDS
  });
  assert.equal(harness.controls.state, 'stale');

  harness.controls.toggleFollowing();

  assertPressed(harness, true);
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
  harness.controls.toggleFollowing();

  harness.controls.render({state: 'denied', fix: null, age: null});

  assertPressed(harness, false);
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

  harness.controls.toggleFollowing();
  harness.controls.render(liveFix(FIRST_COORDINATES));
  harness.controls.noteCameraMoveStart({});
  await Promise.resolve();
  harness.controls.refresh();

  assertPressed(harness, false);
  assert.deepEqual(harness.moves.map(move => move.options.center), [FIRST_COORDINATES]);
});

test('navigation frames every fix its own way, and Locate brings that view back after looking around', async () => {
  const harness = createHarness();
  const frameFix = fix => ({bearing: fix.heading, pitch: 55, zoom: 18, offset: [0, 100]});
  const fixAt = (coordinates, heading, timestamp) => {
    const snapshot = liveFix(coordinates);
    return {...snapshot, fix: {...snapshot.fix, heading, timestamp}};
  };
  harness.controls.render(fixAt(FIRST_COORDINATES, 90, 1000));
  harness.controls.startGuidedFollowing(frameFix);
  harness.controls.render(fixAt(SECOND_COORDINATES, 180, 2000));
  const framing = harness.moves.map(({options: {center, bearing, pitch}}) => ({center, bearing, pitch}));
  assert.deepEqual(framing, [
    {center: FIRST_COORDINATES, bearing: 90, pitch: 55},
    {center: SECOND_COORDINATES, bearing: 180, pitch: 55}
  ]);

  harness.controls.noteCameraMoveStart({});
  await Promise.resolve();
  harness.controls.render(fixAt(FIRST_COORDINATES, 0, 3000));
  assert.equal(harness.moves.length, 2);
  harness.controls.toggleFollowing();
  assert.equal(harness.moves.at(-1).options.pitch, 55);

  harness.controls.stopGuidedFollowing();
  assertPressed(harness, false);
});

test('turning the map while following keeps following the same fix', () => {
  const harness = createHarness();
  harness.controls.render(liveFix(FIRST_COORDINATES));
  harness.controls.toggleFollowing();
  harness.controls.turnMap({bearing: 0, pitch: 0});
  const {center, bearing, pitch} = harness.moves.at(-1).options;
  assert.deepEqual({center, bearing, pitch}, {center: FIRST_COORDINATES, bearing: 0, pitch: 0});
  assert.deepEqual(harness.moves.at(-1).metadata, {isLocationFollowMove: true});

  // In a tunnel the position is old, and turning the map must not end following there either.
  harness.controls.render({...liveFix(FIRST_COORDINATES), state: 'stale'});
  harness.controls.turnMap({bearing: 90, pitch: 0});
  assert.equal(harness.moves.at(-1).options.bearing, 90);
  assert.deepEqual(harness.moves.at(-1).metadata, {isLocationFollowMove: true});
});

test('navigation still follows the first fix when it comes after a timeout', () => {
  const harness = createHarness();
  harness.controls.startGuidedFollowing(() => ({zoom: 18}));
  harness.controls.render({state: 'timeout', fix: null, age: null});
  harness.controls.render(liveFix(FIRST_COORDINATES));
  assertPressed(harness, true);
  assert.equal(harness.moves.at(-1).options.zoom, 18);

  harness.controls.render({state: 'denied', fix: null, age: null});
  assertPressed(harness, false);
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
  harness.controls.startGuidedFollowing(() => ({zoom: 18}));
  harness.controls.render(fixAt(1900));
  // The tracker repeats a fix to update its age; that must not restart the movement.
  harness.controls.render(fixAt(1900));
  assert.deepEqual(harness.moves.slice(1).map(move => move.options.duration), [900]);
});
