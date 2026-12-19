import test from 'node:test';
import assert from 'node:assert/strict';
import {placeCategory} from './place-category.js';

test('classifies only the parking role as parking', () => {
  assert.equal(placeCategory({role: 'parking'}), 'parking');
  assert.equal(placeCategory({role: 'parking_space'}), 'other');
  assert.equal(placeCategory({role: 'museum', amenity: 'parking'}), 'sights');
});
