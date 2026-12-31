import test from 'node:test';
import assert from 'node:assert/strict';
import {freeBeside, shiftIntoSight, shiftToShow} from './object-in-sight.js';

const phone = [0, 0, 400, 800];
const sheet = [0, 440, 400, 740];
const toolbar = [0, 750, 400, 800];
const dockedInspector = [900, 80, 1260, 760];

test('what is free is the largest part beside the sheet of a phone and beside the panel of a desk', () => {
  assert.deepEqual([toolbar, sheet].reduce(freeBeside, phone), [0, 0, 400, 440]);
  assert.deepEqual(freeBeside([0, 0, 1280, 800], dockedInspector), [0, 0, 900, 800]);
  assert.deepEqual(freeBeside(phone, [0, 900, 400, 950]), phone, 'what is elsewhere covers nothing');
});

test('an object behind the sheet comes out above it, and one in sight stays where it is', () => {
  const free = [0, 0, 400, 440];
  const [east, south] = shiftIntoSight([180, 560, 220, 600], free);
  assert.equal(east, 0, 'it moves only the way that it is hidden');
  assert.ok(600 - south <= 440 && 560 - south >= 0);
  assert.equal(shiftIntoSight([180, 380, 220, 420], free), null);
});

test('an object that barely fits is shown whole, and one that does not fit does not move the map', () => {
  const free = [0, 0, 400, 440];
  assert.deepEqual(shiftIntoSight([-20, 0, 360, 430], free), [-30, 0]);
  assert.equal(shiftIntoSight([0, 0, 400, 500], free), null);
});

// A map with one pixel to a unit, whose north is up.
const plainMap = {
  project: ([east, north]) => ({x: east, y: -north}),
  unproject: ([x, y]) => ({toArray: () => [x, -y]})
};
const aboveSheet = [0, 0, 400, 440];
const largeBuilding = {type: 'Polygon', coordinates: [[[0, -100], [400, -100], [400, -700], [0, -700], [0, -100]]]};

// Bug: the tapped symbol of a large hotel would stay behind the sheet, because a corner of the hotel is above it.
test('of an object that is too large, the place that matters is shown, or else whatever is nearest', () => {
  const [east, south] = shiftToShow(largeBuilding, aboveSheet, plainMap, [200, -600]);
  assert.equal(east, 0);
  assert.ok(600 - south > 0 && 600 - south < 440);
  assert.equal(shiftToShow(largeBuilding, aboveSheet, plainMap, null), null, 'the middle of the free part is on it');
});

test('a long line out of sight comes back with its nearest part', () => {
  const road = {type: 'LineString', coordinates: [[-5000, -600], [5000, -600]]};
  const [east, south] = shiftToShow(road, aboveSheet, plainMap, null);
  assert.equal(east, 0);
  assert.ok(600 - south > 0 && 600 - south < 440);
});
