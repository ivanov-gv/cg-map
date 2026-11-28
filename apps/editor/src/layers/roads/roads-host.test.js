import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {isPickableEntry} from './roads-host.js';
import {boundsOf, jointsIn, levelsOf} from './road-graph.js';

const layer = {contextFiles: ['slopes.geojson']};
const contextEntry = {filename: 'slopes.geojson', feature: {properties: {kind: 'slope'}}};
const derivedEntry = {filename: 'land.geojson', feature: {properties: {kind: 'country'}}};
const roadEntry = {filename: 'roads.geojson', feature: {properties: {kind: 'residential'}}};

test('a context or derived object is not pickable, while a road is', () => {
  assert.equal(isPickableEntry(contextEntry, layer), false);
  assert.equal(isPickableEntry(derivedEntry, layer), false);
  assert.equal(isPickableEntry(roadEntry, layer), true);
});

test('a version 5 record without a line has no ends to put on another level', () => {
  assert.deepEqual(levelsOf({geometry: null, properties: {kind: 'street'}}), [0]);
  assert.deepEqual(levelsOf({geometry: {type: 'Point', coordinates: [0, 0]}, properties: {kind: 'junction'}}), [0]);
  assert.deepEqual(levelsOf(roadEntry.feature), [0]);
});

test('a stored Point has its own bounds, not the two numbers read as points', () => {
  assert.deepEqual(boundsOf({geometry: {type: 'Point', coordinates: [19, 42]}}), [19, 42, 19, 42]);
});

test('a junction Point is not read as a line when road joints are found', () => {
  const entries = [
    {
      filename: 'roads.geojson',
      key: 'way/1',
      feature: {geometry: {type: 'LineString', coordinates: [[0, 0], [1, 0]]}, properties: {kind: 'residential'}}
    },
    {
      filename: 'roads.geojson',
      key: 'node/1',
      feature: {geometry: {type: 'Point', coordinates: [0, 0]}, properties: {kind: 'junction'}}
    }
  ];
  assert.deepEqual(jointsIn([-1, -1, 2, 1], entries).map(({status}) => status).sort(), ['deadEnd', 'deadEnd']);
});

// app.js used to keep a second rule here, so no component test could see it drift away from the shared one. Evaluate
// that one binding with the real rule to keep the host delegating.
test('app.js binds isPickable to the shared rule', async () => {
  const source = await readFile(new URL('../../app.js', import.meta.url), 'utf8');
  const binding = source.split('\n').find(line => line.startsWith('const isPickable ='));
  assert.ok(binding, 'app.js should bind isPickable once');
  const isPickable = vm.runInNewContext(`${binding}; isPickable`, {activeLayer: layer, isPickableEntry});
  assert.equal(isPickable(contextEntry), false);
  assert.equal(isPickable(derivedEntry), false);
  assert.equal(isPickable(roadEntry), true);
});
