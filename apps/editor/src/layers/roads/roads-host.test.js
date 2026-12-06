import test from 'node:test';
import assert from 'node:assert/strict';
import {roadsPickableEntries} from './roads-host.js';

const entries = [
  {filename: 'roads.geojson', feature: {properties: {kind: 'residential'}}},
  {filename: 'roads.geojson', feature: {properties: {kind: 'path'}}}
];
const hits = entries.map((entry, id) => ({id, properties: {sourceFile: entry.filename}}));

test('all rendered entries from the active canonical file can be picked', () => {
  assert.deepEqual(roadsPickableEntries({hits, entries, shownLevel: null}), entries);
});
