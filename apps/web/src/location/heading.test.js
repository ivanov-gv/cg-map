import test from 'node:test';
import assert from 'node:assert/strict';
import {HeadingTracker} from './heading.js';

const start = [19.26, 42.44];
// About 11 m north and 16 m east.
const north = [19.26, 42.4401];
const east = [19.2602, 42.44];
const fixAt = (coordinates, seconds, details = {}) => ({
  coordinates,
  accuracy: 5,
  timestamp: seconds * 1000,
  ...details
});

test('a moving device reports its own heading, a standing one keeps the last', () => {
  const headings = new HeadingTracker();
  assert.equal(headings.update(fixAt(start, 0, {heading: 80, speed: 3})), 80);
  assert.equal(headings.update(fixAt(start, 1, {heading: 200, speed: 0.1})), 80);
});

test('a heading that comes with an uncertain fix is not trusted', () => {
  assert.equal(new HeadingTracker().update(fixAt(start, 0, {heading: 80, accuracy: 400})), null);
});

test('without a reported heading it follows from movement larger than the uncertainty', () => {
  const headings = new HeadingTracker();
  assert.equal(headings.update(fixAt(start, 0)), null);
  assert.equal(headings.update(fixAt(north, 1, {accuracy: 40})), null);
  assert.equal(Math.round(headings.update(fixAt(north, 2))), 0);
  assert.equal(Math.round(headings.update(fixAt([east[0], north[1]], 3))), 90);
});

test('the step from a coarse first fix to an exact one is not movement', () => {
  const headings = new HeadingTracker();
  headings.update(fixAt([19.265, 42.44], 0, {accuracy: 1200}));
  assert.equal(headings.update(fixAt(start, 1)), null);
  // From the exact fix on, a short walk is enough to know the direction.
  assert.equal(Math.round(headings.update(fixAt(east, 9))), 90);
});

test('a heading expires when the person has stood still for long', () => {
  const headings = new HeadingTracker();
  headings.update(fixAt(start, 0, {heading: 80, speed: 3}));
  assert.equal(headings.update(fixAt(start, 59)), 80);
  assert.equal(headings.update(fixAt(start, 61)), null);
});
