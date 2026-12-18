import test from 'node:test';
import assert from 'node:assert/strict';
import {createStopLineSelection} from './stop-line-selection.js';

test('a stop line can be selected, switched, deselected, and reset on close', () => {
  const selection = createStopLineSelection();

  assert.equal(selection.toggle('1B'), '1B');
  assert.equal(selection.toggle('2'), '2');
  assert.equal(selection.toggle('2'), null);
  assert.equal(selection.toggle('3'), '3');
  selection.reset();
  assert.equal(selection.toggle('3'), '3');
});
