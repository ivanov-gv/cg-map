import test from 'node:test';
import assert from 'node:assert/strict';
import {PositionMotion} from './position-motion.js';

// Runs animation frames by hand, so each assertion names the moment it checks.
function motionWithClock() {
  const shown = [];
  let nowMilliseconds = 0;
  let pendingFrame = null;
  const motion = new PositionMotion({
    show: ({coordinates, heading}) => shown.push([coordinates[0], heading]),
    requestFrame: callback => {
      pendingFrame = callback;
      return 1;
    },
    cancelFrame: () => {
      pendingFrame = null;
    },
    now: () => nowMilliseconds
  });
  const frameAt = milliseconds => {
    nowMilliseconds = milliseconds;
    pendingFrame?.();
    return shown.at(-1);
  };
  return {motion, frameAt, shown};
}

test('the arrow glides to a new fix and turns the short way through north', () => {
  const {motion, frameAt} = motionWithClock();
  motion.moveTo({coordinates: [0, 0], heading: 350}, 1000);
  motion.moveTo({coordinates: [10, 0], heading: 10}, 1000);
  assert.deepEqual(frameAt(500), [5, 0]);
  // A fix that arrives early continues from the shown place instead of jumping to the last target.
  motion.moveTo({coordinates: [15, 0], heading: 10}, 1000);
  assert.deepEqual(frameAt(1000), [10, 5]);
  assert.deepEqual(frameAt(1500), [15, 10]);
});

test('a lost position shows the next one at once', () => {
  const {motion, shown} = motionWithClock();
  motion.moveTo({coordinates: [0, 0], heading: null}, 0);
  motion.reset();
  motion.moveTo({coordinates: [10, 0], heading: null}, 1000);
  assert.deepEqual(shown.at(-1), [10, null]);
});
