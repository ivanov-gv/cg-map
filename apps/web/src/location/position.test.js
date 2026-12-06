import test from 'node:test';
import assert from 'node:assert/strict';
import {PositionTracker} from './position.js';

const MAP_BOUNDS = [[19, 42], [20, 43]];

function createTrackerHarness() {
  let nowMilliseconds = 100_000;
  let deliverPosition;
  const snapshots = [];
  const tracker = new PositionTracker({
    bounds: MAP_BOUNDS,
    onChange: snapshot => snapshots.push(snapshot),
    geolocation: {
      watchPosition(onSuccess) {
        deliverPosition = onSuccess;
        return 1;
      },
      clearWatch() {}
    },
    permissions: {
      async query() {
        return {state: 'granted', addEventListener() {}};
      }
    },
    secure: true,
    now: () => nowMilliseconds,
    every: () => 1
  });

  return {
    tracker,
    snapshots,
    deliverFix({longitude, latitude, accuracy, timestamp}) {
      deliverPosition({coords: {longitude, latitude, accuracy}, timestamp});
    }
  };
}

test('position accuracy and freshness use inclusive limits', async () => {
  const harness = createTrackerHarness();
  await harness.tracker.start();

  harness.deliverFix({longitude: 19.5, latitude: 42.5, accuracy: 50, timestamp: 70_000});
  assert.equal(harness.tracker.state, 'live');

  harness.deliverFix({longitude: 19.5, latitude: 42.5, accuracy: 50.1, timestamp: 70_000});
  assert.equal(harness.tracker.state, 'approximate');

  harness.deliverFix({longitude: 19.5, latitude: 42.5, accuracy: 18, timestamp: 69_999});
  assert.equal(harness.tracker.state, 'stale');
});

test('an out-of-bounds fix stays outside even when stale and imprecise', async () => {
  const harness = createTrackerHarness();
  await harness.tracker.start();

  harness.deliverFix({longitude: 20.01, latitude: 42.5, accuracy: 100, timestamp: 1});

  assert.equal(harness.tracker.state, 'outside');
  assert.equal(harness.snapshots.at(-1).fix.accuracy, 100);
});