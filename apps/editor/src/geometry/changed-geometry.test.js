import test from 'node:test';
import assert from 'node:assert/strict';
import {changedGeometryProblem} from './changed-geometry.js';

const allowedTypes = ['Polygon', 'MultiPolygon', 'LineString'];
const at = (east, north) => [19 + east * 0.001, 42 + north * 0.001];
const ringOf = (...corners) => [...corners, corners[0]].map(corner => at(...corner));
const square = (east, north, size) => ringOf([east, north], [east + size, north], [east + size, north + size], [east, north + size]);
const areaOf = (...rings) => ({type: 'Polygon', coordinates: rings});
const outer = square(0, 0, 10);
const [lake, pond] = [square(1, 1, 2), square(5, 5, 2)];
const land = areaOf(outer, lake, pond);
const problemOf = (...rings) => changedGeometryProblem(land, areaOf(...rings), allowedTypes);

test('a changed ring is judged against all the others', () => {
  assert.equal(problemOf(outer, ringOf([1, 1], [4, 1], [3, 3], [1, 3]), pond), null);
  assert.equal(problemOf(outer, ringOf([1, 1], [6, 6], [3, 3], [1, 3]), pond), 'ring edges cross or touch');
  assert.equal(problemOf(outer, ringOf([1, 1], [3, 3], [3, 1], [1, 4]), pond), 'ring edges cross or touch');
  assert.equal(problemOf(outer, [...lake.slice(0, 3), lake[0], lake[3], lake[0]], pond), 'ring repeats a corner');
});

test('a hole left outside by a smaller outline is found, and one far from the change is not asked about', () => {
  assert.equal(problemOf(ringOf([0, 0], [10, 0], [10, 4], [0, 4]), lake, pond), 'hole is outside its polygon');
  assert.equal(problemOf(outer, lake, square(20, 20, 2)), 'hole is outside its polygon');
  assert.equal(problemOf(ringOf([0, 0], [10, 0], [12, 10], [0, 10]), lake, pond), null);
});

test('what the sources had wrong stays as it is', () => {
  const crossing = areaOf(ringOf([0, 0], [4, 4], [4, 0], [0, 4]), square(20, 20, 1));
  const edited = areaOf(crossing.coordinates[0], square(20, 20, 2));
  assert.equal(changedGeometryProblem(crossing, crossing, allowedTypes), null);
  assert.equal(changedGeometryProblem(areaOf(outer, ...crossing.coordinates), areaOf(outer, crossing.coordinates[0], square(5, 5, 2)), allowedTypes), null);
  assert.equal(changedGeometryProblem(crossing, structuredClone(crossing), allowedTypes), null, 'read again, it is the same');
  assert.equal(changedGeometryProblem(crossing, edited, allowedTypes), 'hole is outside its polygon');
});

test('a corner that the source wrote twice does not stop an edit elsewhere, and a new repeat is refused', () => {
  const twice = areaOf(ringOf([0, 0], [10, 0], [10, 0], [10, 10], [0, 10]));
  const edited = (...corners) => changedGeometryProblem(twice, areaOf(ringOf(...corners)), allowedTypes);
  assert.equal(edited([0, 0], [10, 0], [10, 0], [10, 10], [0, 12]), null);
  assert.equal(edited([0, 0], [10, 0], [10, 0], [10, 10], [10, 10]), 'ring repeats a corner');
});

test('lines and shapes of another type are judged as a whole', () => {
  const line = {type: 'LineString', coordinates: [at(0, 0), at(1, 1)]};
  assert.equal(changedGeometryProblem(line, structuredClone(line), allowedTypes), null);
  assert.match(changedGeometryProblem(line, {...line, coordinates: [at(0, 0)]}, allowedTypes), /at least two points/);
  assert.match(changedGeometryProblem(land, land.coordinates[0], ['Polygon']), /not editable/);
});
