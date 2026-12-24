import test from 'node:test';
import assert from 'node:assert/strict';
import {objectListContents, sortedByLabel} from './object-list-view.js';

const entry = key => ({filename: 'places.geojson', key, feature: {
  type: 'Feature', properties: {name: key}, geometry: {type: 'Point', coordinates: [19.2, 42.4]}
}});

function contents(overrides = {}) {
  return objectListContents({
    activeLayer: {id: 'places', name: 'Places & points'},
    isLoading: false,
    isMoving: false,
    candidates: null,
    visibleEntries: () => [entry('visible')],
    shapelessEntries: () => [entry('record')],
    ...overrides
  });
}

test('a location choice replaces the view and keeps its heading while loading', () => {
  const candidates = [entry('first'), entry('second')];
  assert.deepEqual(contents({candidates}), {
    heading: 'Choose an object here', entries: candidates, message: ''
  });
  assert.deepEqual(contents({candidates, isLoading: true}), {
    heading: 'Choose an object here', entries: [], message: 'Loading objects…'
  });
});

test('the ordinary view joins visible objects with records that have no place on the map', () => {
  const {heading, entries, message} = contents();
  assert.equal(heading, 'Objects in view');
  assert.deepEqual(entries.map(({key}) => key), ['visible', 'record']);
  assert.equal(message, '');
});

test('lines are listed by number and not by the first digit of it', () => {
  const lines = ['Line 11', 'Line 6A', 'Line 1', 'Line 6'].map(entry);
  assert.deepEqual(sortedByLabel(lines, ({key}) => key).map(({key}) => key), ['Line 1', 'Line 6', 'Line 6A', 'Line 11']);
});

test('no layer and a loading map hold the list before any object query runs', () => {
  let queried = false;
  const query = () => {
    queried = true;
    return [];
  };
  assert.deepEqual(contents({activeLayer: null, visibleEntries: query}), {
    heading: 'Objects in view', entries: [], message: 'Choose a layer to list its objects.'
  });
  assert.deepEqual(contents({isMoving: true, visibleEntries: query}), {
    heading: 'Objects in view', entries: [], message: 'Loading objects…'
  });
  assert.equal(queried, false);
});
