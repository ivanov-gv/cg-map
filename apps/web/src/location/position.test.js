import test from 'node:test';
import assert from 'node:assert/strict';
import {PositionTracker, positionFeatures} from './position.js';

const MAP_BOUNDS = [[19, 42], [20, 43]];

function createTrackerHarness() {
  let nowMilliseconds = 100_000;
  let deliverPosition;
  let deliverError;
  const snapshots = [];
  const tracker = new PositionTracker({
    bounds: MAP_BOUNDS,
    onChange: snapshot => snapshots.push(snapshot),
    geolocation: {
      watchPosition(onSuccess, onError) {
        deliverPosition = onSuccess;
        deliverError = onError;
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
    },
    deliverTimeout: () => deliverError({code: 3})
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

test('an old fix stays visible and says when no newer one is coming', async () => {
  const harness = createTrackerHarness();
  await harness.tracker.start();
  harness.deliverFix({longitude: 19.5, latitude: 42.5, accuracy: 18, timestamp: 60_000});
  assert.equal(harness.snapshots.at(-1).isUpdateFailing, false);
  harness.deliverTimeout();
  const {state, isUpdateFailing} = harness.snapshots.at(-1);
  assert.deepEqual({state, isUpdateFailing}, {state: 'stale', isUpdateFailing: true});
});

test('only a known direction of a current fix draws the arrow', () => {
  const fix = {coordinates: [19.5, 42.5], accuracy: 5};
  const drawnHeading = (state, heading) =>
    positionFeatures({state, fix: {...fix, heading}}).features.find(({properties}) => properties.part === 'position')
      .properties.heading;
  assert.equal(drawnHeading('live', 90), 90);
  assert.equal(drawnHeading('live', null), undefined);
  assert.equal(drawnHeading('stale', 90), undefined);
});

test('an out-of-bounds fix stays outside even when stale and imprecise', async () => {
  const harness = createTrackerHarness();
  await harness.tracker.start();

  harness.deliverFix({longitude: 20.01, latitude: 42.5, accuracy: 100, timestamp: 1});

  assert.equal(harness.tracker.state, 'outside');
  assert.equal(harness.snapshots.at(-1).fix.accuracy, 100);
});