import test from 'node:test';
import assert from 'node:assert/strict';
import {outlineChanges} from '../src/geometry/outline-changes.js';
import {areasWithChanges, conflictReasons} from '../src/geometry/shared-shapes.js';
import {flowsInto, linesKeepingJoins, riverEndingOnShores, waterwaysKeepingShore} from '../src/layers/water/water-joins.js';

const step = 0.001;
const at = ([east, north]) => [19 + east * step, 42 + north * step].map(value => Math.round(value * 1e7) / 1e7);
const points = (...steps) => steps.map(at);
const stepsOf = coordinates =>
  coordinates.map(([longitude, latitude]) => [longitude - 19, latitude - 42].map(value => Math.round((value / step) * 1000) / 1000));
const ringOf = (...steps) => points(...steps, steps[0]);
const area = (...rings) => ({type: 'Polygon', coordinates: rings});
const entry = (key, geometry) => ({
  filename: 'surface.geojson',
  key,
  feature: {type: 'Feature', properties: {kind: 'lake', entityId: key}, geometry}
});
const name = corner => String(at(corner));

test('the changes of an outline say which corners moved, came and went', () => {
  const before = area(ringOf([0, 0], [1, 0], [2, 0], [2, 3], [0, 3]));
  const moved = outlineChanges(before, area(ringOf([0, 0], [1, 1], [2, 0], [2, 3], [0, 3])));
  assert.deepEqual([...moved.moved], [[name([1, 0]), at([1, 1])]]);
  assert.equal(moved.added.size + moved.removed.size, 0);

  const added = outlineChanges(before, area(ringOf([0, 0], [1, 0], [1.5, 1], [2, 0], [2, 3], [0, 3])));
  assert.deepEqual(added.added.get(name([1, 0])).get(name([2, 0])), points([1.5, 1]));
  assert.deepEqual(added.added.get(name([2, 0])).get(name([1, 0])), points([1.5, 1]), 'a neighbour runs the other way');
  assert.equal(added.moved.size + added.removed.size, 0);

  const removed = outlineChanges(before, area(ringOf([0, 0], [2, 0], [2, 3], [0, 3])));
  assert.deepEqual([...removed.removed], [[name([1, 0]), [name([0, 0]), name([2, 0])]]]);
  assert.equal(outlineChanges(before, before).moved.size, 0);
});

test('a point that was added and dragged beside a moved one is told apart from it', () => {
  const before = area(ringOf([0, 0], [1, 0], [2, 0], [2, 3], [0, 3]));
  const {moved, added, removed} = outlineChanges(before, area(ringOf([0, 0], [0.5, 0.4], [1.1, 0.1], [2, 0], [2, 3], [0, 3])));
  assert.deepEqual([...moved], [[name([1, 0]), at([1.1, 0.1])]]);
  assert.deepEqual(added.get(name([0, 0])).get(name([1, 0])), points([0.5, 0.4]));
  assert.equal(removed.size, 0);
});

test('a corner that a source wrote twice in a row is one corner to an edit elsewhere', () => {
  const [before, after] = [[0, 3], [0, 4]].map(last => area(ringOf([0, 0], [2, 0], [2, 0], [2, 3], last)));
  const changes = outlineChanges(before, after);
  assert.deepEqual([...changes.moved], [[name([0, 3]), at([0, 4])]]);
  assert.equal(changes.added.size + changes.removed.size, 0);
  const [{geometry}] = areasWithChanges([entry('twice', before)], changes);
  assert.deepEqual(stepsOf(geometry.coordinates[0]), [[0, 0], [2, 0], [2, 3], [0, 4], [0, 0]]);
});

test('a hole that was cut or filled is no change of the corners around it', () => {
  const outer = ringOf([0, 0], [9, 0], [9, 9], [0, 9]);
  const [first, second] = [ringOf([1, 1], [2, 1], [2, 2]), ringOf([5, 5], [6, 5], [6, 6])];
  const cut = outlineChanges(area(outer, first), area(outer, first, second));
  assert.deepEqual([cut.addedHoles, cut.removedHoles, cut.moved.size], [[second], [], 0]);
  const filled = outlineChanges(area(outer, first, second), area(outer, second));
  assert.deepEqual([filled.addedHoles, filled.removedHoles, filled.moved.size], [[], [first], 0]);
});

const edited = area(ringOf([0, 0], [1, 0], [2, 0], [2, 3], [0, 3]));
const movedAndAdded = outlineChanges(edited, area(ringOf([0, 0], [1, 1], [1.5, 1], [2, 0], [2, 3], [0, 3])));

for (const [description, ring, expected] of [
  ['runs along it', ringOf([0, 0], [1, 0], [2, 0], [2, 3], [0, 3]), [[0, 0], [1, 1], [1.5, 1], [2, 0], [2, 3], [0, 3], [0, 0]]],
  ['runs against it', ringOf([0, -3], [2, -3], [2, 0], [1, 0], [0, 0]), [[0, -3], [2, -3], [2, 0], [1.5, 1], [1, 1], [0, 0], [0, -3]]],
  ['starts in its middle', ringOf([1, 0], [0, 0], [0, -3], [2, -3], [2, 0]), [[1, 1], [0, 0], [0, -3], [2, -3], [2, 0], [1.5, 1], [1, 1]]]
]) {
  test(`an outline that ${description} gets the same corners`, () => {
    const [followed] = areasWithChanges([entry('0', area(ring))], movedAndAdded);
    assert.deepEqual(stepsOf(followed.geometry.coordinates[0]), expected);
  });
}

test('only shapes that have a changed corner follow, and all of them do in one set of edits', () => {
  const entries = [
    entry('0', edited),
    entry('1', area(ringOf([0, 0], [0, -3], [2, -3], [2, 0], [1, 0]))),
    entry('2', area(ringOf([7, 7], [8, 7], [8, 8]))),
    entry('3', area(ringOf([2, 0], [2, -3], [5, 0])))
  ];
  assert.deepEqual(areasWithChanges(entries, movedAndAdded).map(followed => followed.entry.key), ['0', '1']);
});

test('an island follows its own shore, as the hole of the water around it', () => {
  const [island, moved] = [ringOf([0, 0], [1, 0], [1, 1]), ringOf([0, 0], [2, 0], [1, 1])];
  const lake = area(ringOf([-5, -5], [5, -5], [5, 5], [-5, 5]), island.toReversed());
  const [followed] = areasWithChanges([entry('lake', lake)], outlineChanges(area(island), area(moved)));
  assert.deepEqual(stepsOf(followed.geometry.coordinates[1]), stepsOf(moved.toReversed()));
  assert.equal(followed.geometry.coordinates[0], lake.coordinates[0], 'the shore around it is the very same');
});

test('a corner where a third outline begins cannot be taken out, and neither can one of the last three', () => {
  const removed = outlineChanges(edited, area(ringOf([0, 0], [2, 0], [2, 3], [0, 3])));
  const third = entry('1', area(ringOf([0, 0], [1, 0], [1, -3], [0, -3])));
  assert.equal(areasWithChanges([third], removed)[0].conflict, conflictReasons.junctionRemoved);
  const triangle = entry('2', area(ringOf([0, 0], [1, 0], [2, 0])));
  assert.equal(areasWithChanges([triangle], removed)[0].conflict, conflictReasons.nothingLeft);
});

const waterLine = (key, ...steps) => ({
  filename: 'surface.geojson',
  key,
  feature: {
    type: 'Feature',
    properties: {kind: 'stream', name: key, entityId: key},
    geometry: {type: 'LineString', coordinates: points(...steps)}
  }
});
const lake = entry('lake', area(ringOf([0, 0], [4, 0], [4, 4], [0, 4])));

test('rivers keep their joins with each other and with a shore when either side moves', () => {
  const tributary = waterLine('tributary', [2, 8], [2, 6]);
  const river = waterLine('river', [2, 10], [2, 6], [2, 4]);
  const entries = [tributary, river, lake];
  const movedRiver = {...river.feature.geometry, coordinates: points([2, 10], [3, 6], [2, 4])};
  const [joined] = linesKeepingJoins('river', river.feature.geometry, movedRiver, entries);
  assert.deepEqual(stepsOf(joined.after.geometry.coordinates), [[2, 8], [3, 6]]);

  // The same joint, with a point added beside it in one edit, and with the joint taken away.
  const withMore = {...river.feature.geometry, coordinates: points([2, 10], [2, 8.5], [3, 6], [2, 4])};
  const [joinedAgain] = linesKeepingJoins('river', river.feature.geometry, withMore, entries);
  assert.deepEqual(stepsOf(joinedAgain.after.geometry.coordinates).at(-1), [3, 6]);
  const withoutJoint = {...river.feature.geometry, coordinates: points([2, 10], [2, 4])};
  const [joinedToNearest] = linesKeepingJoins('river', river.feature.geometry, withoutJoint, entries);
  assert.deepEqual(stepsOf(joinedToNearest.after.geometry.coordinates).at(-1), [2, 4]);

  const smallerLake = area(ringOf([0, 0], [4, 0], [4, 3], [0, 3]));
  const changes = outlineChanges(lake.feature.geometry, smallerLake);
  const {rings} = areasWithChanges([lake], changes)[0];
  const [shortened] = waterwaysKeepingShore(changes, rings, entries);
  assert.equal(shortened.key, 'river');
  assert.deepEqual(stepsOf(shortened.after.geometry.coordinates).at(-1), [2, 3]);
});

test('an end of a river that is dragged stays on its shore, and one that only changed its place in the line does too', () => {
  const tributary = waterLine('tributary', [2, 8], [2, 6]);
  const river = waterLine('river', [2, 10], [2, 6], [2, 4]);
  const entries = [tributary, river, lake];
  const dragged = {...river.feature.geometry, coordinates: points([2, 10], [2, 6], [3, 4.5])};
  const kept = riverEndingOnShores(river.feature.geometry, dragged, entries);
  assert.deepEqual(stepsOf(kept.coordinates).at(-1), [3, 4]);

  const draggedWithMore = {...river.feature.geometry, coordinates: points([2, 10], [2, 8], [3, 6], [3, 4.5])};
  const keptWithMore = riverEndingOnShores(river.feature.geometry, draggedWithMore, entries);
  assert.deepEqual(stepsOf(keptWithMore.coordinates), [[2, 10], [2, 8], [3, 6], [3, 4]]);
  // The point taken away lay on the shore, and the mouth that stays is not the end that moved.
  const throughLake = {type: 'LineString', coordinates: points([2, 10], [2, 4], [2, 1])};
  const withoutShorePoint = {type: 'LineString', coordinates: points([2, 10], [2, 1])};
  assert.deepEqual(riverEndingOnShores(throughLake, withoutShorePoint, entries), withoutShorePoint);

  const reversed = {...river.feature.geometry, coordinates: river.feature.geometry.coordinates.toReversed()};
  assert.deepEqual(riverEndingOnShores(river.feature.geometry, reversed, entries), reversed, 'a reversal moves nothing');
  assert.deepEqual(linesKeepingJoins('river', river.feature.geometry, reversed, entries), []);

  assert.equal(flowsInto(river, entries).key, 'lake');
  assert.equal(flowsInto(tributary, entries).key, 'river');
  assert.equal(flowsInto(waterLine('alone', [9, 9], [9, 8]), entries), undefined);
});
