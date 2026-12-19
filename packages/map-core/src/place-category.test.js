import test from 'node:test';
import assert from 'node:assert/strict';
import {placeCategory} from './place-category.js';

test('classifies place categories by role', () => {
  assert.equal(placeCategory({role: 'parking'}), 'parking');
  assert.equal(placeCategory({role: 'parking_space'}), 'other');
  assert.equal(placeCategory({role: 'museum', amenity: 'parking'}), 'sights');
  assert.equal(placeCategory({role: 'bus_stop'}), 'bus_stop');
  assert.equal(placeCategory({role: 'traffic_signals'}), 'other');
});
