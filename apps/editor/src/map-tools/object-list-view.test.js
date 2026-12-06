import test from 'node:test';
import assert from 'node:assert/strict';
import {objectListContents} from './object-list-view.js';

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
    unplacedEntries: () => [entry('record')],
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
