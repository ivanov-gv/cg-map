import test from 'node:test';
import assert from 'node:assert/strict';
import {areaInTheWay, crossedArea, overlappedArea, sidesWithin} from './outline-checks.js';
import {outlineChanges} from './outline-changes.js';
import {pointsPutOnSides, withMeetingPoints} from './outline-meeting.js';
import {areasWithChanges} from './shared-shapes.js';
import {SideColumns} from './side-columns.js';

const at = (east, north) => [19 + east * 0.001, 42 + north * 0.001].map(value => Math.round(value * 1e7) / 1e7);
const ringOf = (...corners) => [...corners, corners[0]].map(corner => at(...corner));
const area = (key, ...corners) => ({key, feature: {geometry: {type: 'Polygon', coordinates: [ringOf(...corners)]}}});
const statesOf = entries => entries.map(entry => ({entry, geometry: entry.feature.geometry}));

const lake = area('lake', [0, 0], [4, 0], [4, 4], [0, 4]);
const pond = area('pond', [6, 1], [8, 1], [8, 3], [6, 3]);

// What an edit of the lake makes of these areas, as shared-ground.js has it.
function editedLake(...corners) {
  const changes = outlineChanges(lake.feature.geometry, area('lake', ...corners).feature.geometry);
  const changed = areasWithChanges([lake, pond], changes);
  const states = statesOf([lake, pond]).map(state => changed.find(({entry}) => entry === state.entry) ?? state);
  return {states, changed};
}

test('an outline that runs into another one or over all of it is in its way', () => {
  const into = editedLake([0, 0], [7, 2], [4, 4], [0, 4]);
  assert.equal(areaInTheWay(into.states, into.changed).key, 'pond');
  const over = editedLake([0, 0], [20, -9], [20, 14], [0, 4]);
  assert.equal(areaInTheWay(over.states, over.changed).key, 'pond', 'no side is crossed and the pond is inside');
  const free = editedLake([0, 0], [5, 0], [4, 4], [0, 4]);
  assert.equal(areaInTheWay(free.states, free.changed), undefined);
});

test('a neighbour that lies over the edited area is in its way with a corner of its own', () => {
  // The bay reaches into the lake with one corner, between two that both have.
  const bay = area('bay', [4, 0], [3, 2], [4, 4], [6, 2]);
  const moved = (...corners) => {
    const changed = areasWithChanges([lake, bay], outlineChanges(lake.feature.geometry, area('lake', ...corners).feature.geometry));
    const states = statesOf([lake, bay]).map(state => changed.find(({entry}) => entry === state.entry) ?? state);
    return areaInTheWay(states, changed)?.key;
  };
  assert.equal(moved([0, 0], [3.8, 0], [3.8, 4], [0, 4]), undefined, 'still over it');
  assert.equal(moved([0, 0], [2, 0], [2, 4], [0, 4]), 'bay', 'the corner is left outside, with a gap beside it');
});

test('a line is found where it crosses, wherever the areas are in the box', () => {
  assert.equal(crossedArea([[at(5, 2), at(9, 2)]], statesOf([lake, pond])).key, 'pond');
  assert.equal(crossedArea([[at(5, 5), at(9, 5)]], statesOf([lake, pond])), undefined);
  assert.equal(sidesWithin(statesOf([lake, pond]), [...at(5, 0), ...at(9, 9)]).every(({entry}) => entry.key === 'pond'), true);
});

test('a corner that is put on the corner of a neighbour may touch it and not lie over it', () => {
  const touching = editedLake([0, 0], [6, 1], [4, 4], [0, 4]);
  assert.equal(overlappedArea(touching.states, touching.changed, new Set([String(at(6, 1))])), undefined);
  const covering = editedLake([0, 0], [8, 1], [6, 3], [0, 4]);
  const names = new Set([String(at(8, 1)), String(at(6, 3))]);
  assert.equal(overlappedArea(covering.states, covering.changed, names).key, 'pond');
});

test('a point put on a side is given to it, and a corner is not given twice', () => {
  const sides = sidesWithin(statesOf([lake]), [...at(-1, -1), ...at(9, 9)]);
  const added = pointsPutOnSides([at(4, 1), at(4, 0), at(5, 1)], sides);
  assert.deepEqual([...added.get(String(at(4, 0))).values()], [[at(4, 1)]]);
  assert.deepEqual([...added.keys()].sort(), [String(at(4, 0)), String(at(4, 4))].sort(), 'from both ends of the side');
});

test('a ring over an outline gets a corner at every crossing, and so does the outline', () => {
  const ring = ringOf([3, 1], [5, 1], [5, 3], [3, 3]);
  const {ringWithCorners, added} = withMeetingPoints([ring], sidesWithin(statesOf([lake]), [...at(0, 0), ...at(9, 9)]));
  const names = ringWithCorners.get(ring).map(String);
  assert.equal(names.length, ring.length + 2);
  assert.ok(names.includes(String(at(4, 1))) && names.includes(String(at(4, 3))));
  assert.deepEqual(added.get(String(at(4, 0))).get(String(at(4, 4))), [at(4, 1), at(4, 3)], 'in the order of the side');
});

test('columns give every side that can be near, also for a long one', () => {
  const sides = Array.from({length: 100}, (_unused, index) => ({start: at(index, 0), end: at(index + 1, 1)}));
  const long = {start: at(0, 5), end: at(100, 5)};
  const columns = new SideColumns([...sides, long], 50);
  const near = columns.near(at(42.5, 0));
  assert.ok(near.includes(sides[42]) && near.includes(long) && near.length < 10);
  assert.ok(new SideColumns([], 5).near(at(0, 0)).length === 0);
});
