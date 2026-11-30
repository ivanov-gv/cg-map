import test from 'node:test';
import assert from 'node:assert/strict';
import {ObjectSelection} from './object-selection.js';

function fakeMap() {
  const filters = new Map();
  const states = new Map();
  const sources = new Map();
  const buildings = [];
  return {
    filters,
    states,
    sources,
    buildings,
    addSource(name, specification) {
      sources.set(name, specification.data);
    },
    addLayer(layer) {
      if (layer.filter) filters.set(layer.id, layer.filter);
    },
    getPaintProperty: () => undefined,
    setPaintProperty() {},
    setFilter(id, filter) {
      filters.set(id, filter);
    },
    setFeatureState(target, state) {
      states.set(JSON.stringify(target), state);
    },
    getSource: name => ({setData: data => sources.set(name, data)})
  };
}

const empty = ['==', ['id'], -1];

test('a picked listing keeps only its marker ring and clears the previous marker', () => {
  const map = fakeMap();
  const selection = new ObjectSelection(map);
  selection.selectPlace('node/1');
  assert.deepEqual(map.states.get('{"source":"places","id":"node/1"}'), {selected: true});
  assert.deepEqual(map.filters.get('selected-buildings-outline'), empty);
  selection.selectPlace('node/2');
  assert.deepEqual(map.states.get('{"source":"places","id":"node/1"}'), {selected: false});
  assert.deepEqual(map.states.get('{"source":"places","id":"node/2"}'), {selected: true});
  selection.clear();
  assert.deepEqual(map.states.get('{"source":"places","id":"node/2"}'), {selected: false});
});

test('a house-number or entrance pick highlights the original building footprint', () => {
  const map = fakeMap();
  const selection = new ObjectSelection(map, footprintIndex => {
    if (footprintIndex !== null) map.buildings.push(footprintIndex);
  });
  selection.select({layer: {id: 'building-numbers'}, properties: {footprintIndex: 7}}, [19, 42]);
  assert.deepEqual(map.filters.get('selected-buildings-outline'), ['==', ['id'], 7]);
  assert.deepEqual(map.buildings, [7]);
  selection.select({layer: {id: 'entrance-points'}, properties: {footprintIndex: 8}}, [19, 42]);
  assert.deepEqual(map.filters.get('selected-buildings-outline'), ['==', ['id'], 8]);
  selection.clear();
  assert.deepEqual(map.filters.get('selected-buildings-outline'), empty);
});

test('a street names every selected segment while other source layers stay empty', () => {
  const map = fakeMap();
  const selection = new ObjectSelection(map);
  selection.selectStreet('Jerevanska');
  assert.deepEqual(map.filters.get('selected-roads-outline'), ['==', ['get', 'name'], 'Jerevanska']);
  assert.deepEqual(map.filters.get('selected-buildings-outline'), empty);
  assert.deepEqual(map.filters.get('selected-land-fill'), ['all', empty, ['==', ['geometry-type'], 'Polygon']]);
});

test('a map point draws one indicator and a list pick leaves none', () => {
  const map = fakeMap();
  const selection = new ObjectSelection(map);
  selection.select(null, [19, 42]);
  assert.deepEqual(map.sources.get('point-selection').features[0].geometry.coordinates, [19, 42]);
  selection.selectPlace('node/1');
  assert.deepEqual(map.sources.get('point-selection').features, []);
});
