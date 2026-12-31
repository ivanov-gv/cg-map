import test from 'node:test';
import assert from 'node:assert/strict';
import {roadsPickableEntries} from './roads-host.js';

const line = {type: 'LineString', coordinates: [[19.25, 42.44], [19.26, 42.44]]};
const roadOf = (kind, startNode, endNode) => ({
  filename: 'roads.geojson',
  key: kind,
  feature: {properties: {kind, startNode, endNode}, geometry: line}
});
const entries = [roadOf('residential', 'node/1', 'node/2'), roadOf('path', 'node/3', 'node/4')];
const hits = entries.map((entry, id) => ({id, properties: {sourceFile: entry.filename}}));

test('all rendered entries from the active canonical file can be picked', () => {
  assert.deepEqual(roadsPickableEntries({hits, entries, shownLevel: null}), entries);
});

test('with one level shown, a road is picked when it ends there, although its own layer is another one', () => {
  const levelOfNode = node => (node === 'node/4' ? 1 : 0);
  assert.deepEqual(roadsPickableEntries({hits, entries, shownLevel: 1, levelOfNode}), [entries[1]]);
});
