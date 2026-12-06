import test from 'node:test';
import assert from 'node:assert/strict';
import {finishedFieldItem, resolvesFieldItem} from './field-resolution.js';
import {sketchFile} from '../layers/shared/layer-sketches.js';

const outlineItem = {
  id: 'local:sketch',
  type: 'sketch',
  layer: 'green',
  what: 'Playground',
  createdAt: '2026-11-25T14:20:00Z'
};
const drawnArea = {
  filename: 'land.geojson',
  key: 'local:area',
  feature: {type: 'Feature', properties: {}, geometry: {type: 'Polygon', coordinates: []}},
  isNew: true
};
const noteItem = {
  id: 'local:note',
  type: 'note',
  layer: 'buildings',
  note: 'One more floor',
  target: {filename: 'buildings.geojson', reference: {entityId: 'way/9'}, name: 'Town house 14'}
};
const house = {
  filename: 'buildings.geojson',
  key: '3',
  feature: {type: 'Feature', properties: {entityId: 'way/9'}, geometry: null},
  isNew: false
};

test('an outline is resolved by drawing on its own layer, not by saving the sketch itself', () => {
  assert.equal(resolvesFieldItem({item: outlineItem, entry: drawnArea, activeLayerId: 'green'}), true);
  assert.equal(resolvesFieldItem({item: outlineItem, entry: drawnArea, activeLayerId: 'water'}), false);
  assert.equal(
    resolvesFieldItem({item: outlineItem, entry: {...drawnArea, filename: sketchFile}, activeLayerId: 'green'}),
    false
  );
  assert.equal(
    finishedFieldItem({item: outlineItem, entry: drawnArea, activeLayerId: 'green', message: 'Applied · Playground'}),
    outlineItem
  );
  assert.equal(finishedFieldItem({item: outlineItem, entry: drawnArea, activeLayerId: 'green', message: null}), null);
});

test('a note is settled on the object it names, even when its form records no change', () => {
  assert.equal(resolvesFieldItem({item: noteItem, entry: house, activeLayerId: 'buildings'}), true);
  assert.equal(resolvesFieldItem({item: noteItem, entry: house, activeLayerId: 'green'}), false);
  assert.equal(
    resolvesFieldItem({item: noteItem, entry: {...house, key: '4', feature: {properties: {entityId: 'way/10'}}}, activeLayerId: 'buildings'}),
    false
  );
  assert.equal(finishedFieldItem({item: noteItem, entry: house, activeLayerId: 'buildings', message: null}), noteItem);
});

test('a deletion mark needs a recorded change on the object it names', () => {
  const mark = {...noteItem, type: 'deletion'};
  assert.equal(finishedFieldItem({item: mark, entry: house, activeLayerId: 'buildings', message: null}), null);
  assert.equal(
    finishedFieldItem({item: mark, entry: house, activeLayerId: 'buildings', message: 'Deleted · Town house 14'}),
    mark
  );
  assert.equal(resolvesFieldItem({item: mark, entry: {...house, isNew: true}, activeLayerId: 'buildings'}), true);
});
