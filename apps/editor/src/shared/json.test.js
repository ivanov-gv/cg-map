import test from 'node:test';
import assert from 'node:assert/strict';
import {isSameJSON} from './json.js';

test('the order of properties is no difference, the order of a list is', () => {
  assert.ok(isSameJSON({name: 'Ulica', levels: '5'}, {levels: '5', name: 'Ulica'}));
  assert.ok(isSameJSON({outer: [{first: 1, second: 2}]}, {outer: [{second: 2, first: 1}]}));
  assert.ok(!isSameJSON([1, 2], [2, 1]));
});

test('a property without a value is the same as a missing one', () => {
  assert.ok(isSameJSON({name: 'Ulica', levels: undefined}, {name: 'Ulica'}));
  assert.ok(!isSameJSON({name: undefined}, {ref: undefined, levels: '5'}));
  assert.ok(!isSameJSON({name: undefined, levels: '5'}, {ref: '1'}));
});

test('values of different types differ', () => {
  for (const [first, second] of [[null, {}], [[], {}], ['1', 1], [0, false], [null, undefined], [{a: 1}, {a: 1, b: 2}]]) {
    assert.ok(!isSameJSON(first, second), JSON.stringify([first, second]));
    assert.ok(!isSameJSON(second, first), JSON.stringify([second, first]));
  }
  assert.ok(isSameJSON(null, null));
});
