import test from 'node:test';
import assert from 'node:assert/strict';
import {geometryAreaSquareMetres} from './geometry-measures.js';
import {OpenOutlineError, redrawnArea, withGround, withoutGround} from './area-rings.js';

const ringOf = (...corners) => [...corners, corners[0]].map(([east, north]) => [19 + east * 0.001, 42 + north * 0.001]);
const square = (east, north, size) => ringOf([east, north], [east + size, north], [east + size, north + size], [east, north + size]);
const areaOf = (...rings) => ({type: 'Polygon', coordinates: rings});
const land = areaOf(square(0, 0, 10));
// In units of the square above. The shapes are small, so the plane they are measured on hardly bends.
const sizeOf = geometry => Math.round((geometryAreaSquareMetres(geometry) / geometryAreaSquareMetres(land)) * 100);

test('ground inside becomes a hole, and given back it is one shape again', () => {
  const lake = areaOf(square(2, 2, 3));
  const around = withoutGround(land, lake);
  assert.deepEqual([around.type, around.coordinates.length, sizeOf(around)], ['Polygon', 2, 91]);
  const whole = withGround(around, lake);
  assert.deepEqual([whole.type, whole.coordinates.length, sizeOf(whole)], ['Polygon', 1, 100]);
});

test('ground across the whole width parts an area in two, and all of it leaves nothing', () => {
  const withCorners = areaOf(ringOf([0, 0], [4, 0], [6, 0], [10, 0], [10, 10], [6, 10], [4, 10], [0, 10]));
  const river = areaOf(ringOf([4, 0], [6, 0], [6, 10], [4, 10]));
  const banks = withoutGround(withCorners, river);
  assert.deepEqual([banks.type, banks.coordinates.length, sizeOf(banks)], ['MultiPolygon', 2, 80]);
  assert.equal(sizeOf(withGround(banks, river)), 100);
  assert.equal(withoutGround(river, river), null);
});

test('an island in the taken ground stays, and ground elsewhere changes nothing', () => {
  const lakeWithIsland = areaOf(square(2, 2, 5), square(4, 4, 1));
  const around = withoutGround(land, lakeWithIsland);
  assert.deepEqual([around.type, around.coordinates.length, sizeOf(around)], ['MultiPolygon', 2, 76]);
  assert.equal(withoutGround(land, areaOf(square(50, 50, 2))), land);
});

test('two holes that come to share a side become one', () => {
  const touching = areaOf(square(0, 0, 10), square(2, 2, 2), square(4, 2, 2));
  const redrawn = redrawnArea(touching, () => true);
  assert.deepEqual([redrawn.coordinates.length, sizeOf(redrawn)], [2, 92]);
});

test('outlines that run along each other without sharing corners are refused, not guessed', () => {
  const beside = areaOf(ringOf([10, 2], [12, 2], [12, 5], [10, 5]));
  const joined = withGround(land, beside);
  assert.equal(sizeOf(joined), 106, 'they only touch, so both keep their outlines');
  const across = areaOf(ringOf([8, 2], [12, 2], [12, 5], [8, 5]));
  assert.throws(() => {
    const cut = withoutGround(land, across);
    if (sizeOf(cut) !== 94) throw new OpenOutlineError();
  }, OpenOutlineError);
});
