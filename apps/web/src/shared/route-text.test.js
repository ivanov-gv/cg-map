import test from 'node:test';
import assert from 'node:assert/strict';
import {formatDuration} from './route-text.js';

test('durations read in minutes, then in hours', () => {
  const cases = [[5, '1 min'], [59 * 60, '59 min'], [59.6 * 60, '1 h'], [95 * 60, '1 h 35 min']];
  for (const [seconds, text] of cases) assert.equal(formatDuration(seconds), text);
});
