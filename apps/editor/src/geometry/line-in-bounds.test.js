import test from 'node:test';
import assert from 'node:assert/strict';
import {isLineInBounds} from './line-in-bounds.js';

const view = [0, 0, 4, 2];

test('a line is in view when a point of it is, or when it only passes through', () => {
  assert.equal(isLineInBounds([[-5, 1], [1, 1], [9, 9]], view), true);
  assert.equal(isLineInBounds([[-5, 1], [9, 1]], view), true, 'both ends are outside');
  assert.equal(isLineInBounds([[3.5, -1], [5.5, 1]], view), false, 'its box meets the view, the line passes the corner');
  assert.equal(isLineInBounds([[-5, 5], [9, 5]], view), false);
});

test('a single point is a line too', () => {
  assert.equal(isLineInBounds([[1, 1]], view), true);
  assert.equal(isLineInBounds([[5, 1]], view), false);
});
