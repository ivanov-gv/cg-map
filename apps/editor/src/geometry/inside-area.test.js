import test from 'node:test';
import assert from 'node:assert/strict';
import {isAreaWithin, isLineWithin, lineAcross, pulledInside} from './inside-area.js';

const at = (east, north) => [19 + east * 0.001, 42 + north * 0.001].map(value => Math.round(value * 1e7) / 1e7);
const ringOf = (...corners) => [...corners, corners[0]].map(corner => at(...corner));
const areaOf = (...rings) => ({type: 'Polygon', coordinates: rings.map(corners => ringOf(...corners))});
// A bay opens in its north side, and there is a hole in the south-west.
const area = areaOf([[0, 0], [10, 0], [10, 10], [7, 10], [5, 4], [3, 10], [0, 10]], [[1, 1], [2, 1], [2, 2], [1, 2]]);

test('a line is inside unless it leaves through a bay or a hole', () => {
  assert.ok(isLineWithin([at(1, 3), at(9, 3)], area));
  assert.ok(!isLineWithin([at(1, 9), at(9, 9)], area), 'across the bay');
  assert.ok(!isLineWithin([at(0.5, 1.5), at(3, 1.5)], area), 'across the hole');
  assert.ok(!isLineWithin([at(3, 10), at(7, 10)], area), 'from corner to corner outside of it');
  assert.ok(isLineWithin([at(0, 0), at(10, 0)], area), 'along its own side');
});

test('an area is inside when it shares the outline, and not when it lies around a hole', () => {
  assert.ok(isAreaWithin(areaOf([[10, 0], [10, 10], [7, 10], [5, 4]]), area));
  assert.ok(!isAreaWithin(areaOf([[0, 0], [10, 0], [5, 4], [0, 4]]), area), 'the hole is no part of the area');
  assert.ok(!isAreaWithin(areaOf([[8, 1], [12, 1], [12, 3]]), area));
});

test('a point on the outline or just outside goes just inside, and one inside stays', () => {
  const outside = at(10.00001, 5);
  const pulled = pulledInside(outside, area);
  assert.ok(isLineWithin([pulled, at(9, 5)], area));
  assert.equal(pulledInside(pulled, area), pulled);
  const inside = at(5, 2);
  assert.equal(pulledInside(inside, area), inside);
});

test('the line of a name runs from west to east inside the area', () => {
  const line = lineAcross(area);
  assert.ok(isLineWithin(line, area));
  assert.ok(line[0][0] < line[1][0]);
  const narrow = areaOf([[0, 0], [0.2, 0], [20.2, 20], [20, 20]]);
  assert.ok(isLineWithin(lineAcross(narrow), narrow), 'a strip that no straight direction fits exactly');
});
