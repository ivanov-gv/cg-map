import test from 'node:test';
import assert from 'node:assert/strict';
import {createMapPicking} from './map-picking.js';

const square = [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]];
const entryOf = (filename, key, properties, geometry) => ({filename, key, feature: {type: 'Feature', properties, geometry}});
const cafe = entryOf('places.geojson', '0', {entityId: 'node/1', kind: 'place'}, {type: 'Point', coordinates: [0, 0]});
const municipality = entryOf(
  'administrative.geojson',
  '0',
  {entityId: 'relation/1', kind: 'municipality'},
  {type: 'Polygon', coordinates: square}
);

// The Editor's guides are hidden, so whatever is found is what the map draws.
function hiddenGuidesView(entries, overrides = {}) {
  return {
    layer: {outlineTypes: ['municipality']},
    files: ['places.geojson'],
    guideLayerIds: [],
    interiorLayerId: null,
    entries,
    shownEntries: entries,
    shownLevel: null,
    levelOfNode: () => null,
    hasGuidesOnly: false,
    ...overrides
  };
}

const pickingOver = drawn =>
  createMapPicking({map: {}, canonicalSelection: {entriesAt: () => drawn, entriesInView: () => drawn}});

test('with the guides hidden, the view lists what a tap selects: what the map draws', () => {
  const picking = pickingOver([cafe]);
  const view = hiddenGuidesView([cafe]);
  assert.deepEqual(picking.entriesInView(view), [cafe]);
  assert.deepEqual(picking.entriesAt({x: 0, y: 0}, view), [cafe]);
});

test('an area that is known by its line alone is not listed for being drawn', () => {
  assert.deepEqual(pickingOver([municipality]).entriesInView(hiddenGuidesView([municipality])), []);
  const plainLayer = hiddenGuidesView([municipality], {layer: {}});
  assert.deepEqual(pickingOver([municipality]).entriesInView(plainLayer), [municipality]);
});

test('a filter lists its own shapes only', () => {
  assert.deepEqual(pickingOver([cafe]).entriesInView(hiddenGuidesView([cafe], {hasGuidesOnly: true})), []);
});
