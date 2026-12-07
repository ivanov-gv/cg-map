import test from 'node:test';
import assert from 'node:assert/strict';
import {markerKeys} from '@ivanov-gv/map-core';
import {SearchHighlights, searchResultMarkerData} from './search-highlights.js';

// The browser only needs to prove that a rendered outline reacts to a click. Which source or filter changes belong here.
function highlightEnvironment() {
  const sources = new Map();
  const filters = new Map();
  const layers = new Map();
  const layout = new Map();
  const writes = [];
  const source = name => {
    if (!sources.has(name)) {
      sources.set(name, {
        setData(data) {
          sources.get(name).data = data;
          writes.push(name);
        }
      });
    }
    return sources.get(name);
  };
  const map = {
    addSource: name => source(name),
    addLayer: layer => {
      layers.set(layer.id, layer);
      layout.set(layer.id, {...layer.layout, visibility: 'visible'});
    },
    getSource: source,
    setFilter: (id, filter) => filters.set(id, filter),
    getLayoutProperty: (id, property) => layout.get(id)[property],
    setLayoutProperty: (id, property, value) => {
      layout.set(id, {...layout.get(id), [property]: value});
    }
  };
  layout.set('search-result-places', {visibility: 'visible'});
  return {highlights: new SearchHighlights(map), sources, filters, layers, layout, writes};
}

const visibleResults = [
  {id: 'cafe', kind: 'place', markerKey: 'shared:cafe', coordinates: [19.26, 42.44]},
  {id: 'other-cafe', kind: 'place', markerKey: 'shared:cafe', coordinates: [19.26, 42.44]},
  {id: 'street-a', entityId: 'street/1', kind: 'street'},
  {id: 'street-b', entityId: 'street/1', kind: 'street'},
  {id: 'building', entityId: 'way/1024226640', kind: 'building'},
  {id: 'address', entityId: 'node/10564088183', kind: 'address'}
];

test('result markers cover every match, including low-visibility places beyond the row limit', () => {
  const places = Array.from({length: 41}, (_, index) => ({
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.26 + index / 100000, 42.44]},
    properties: {
      id: `place-${index}`,
      entityId: `place-${index}`,
      name: `Place ${index}`,
      category: 'food',
      visibilityLevel: index % 2 ? 1 : 5
    }
  }));
  const markerKeysById = markerKeys(places);
  const markers = searchResultMarkerData(places, markerKeysById).features;

  assert.equal(markers.length, 41);
  assert.deepEqual(
    markers.map(marker => marker.properties.markerKey).sort(),
    [...markerKeysById.values()].sort()
  );
  assert.equal(markers.filter(marker => marker.properties.activeIds.includes('place-1')).length, 1);
});

test('one highlight update writes place rings and canonical street, building and address filters', () => {
  const {highlights, sources, filters, layers, layout, writes} = highlightEnvironment();
  highlights.update(visibleResults);
  assert.deepEqual(writes, ['search-place-highlights']);
  assert.deepEqual(
    sources.get('search-place-highlights').data.features.map(feature => feature.properties.markerKey),
    ['shared:cafe']
  );
  assert.deepEqual(filters.get('search-street-outline'), ['in', ['get', 'streetEntityId'], ['literal', ['street/1']]]);
  const addressedEntityIds = ['way/1024226640', 'node/10564088183'];
  const addressedFilter = ['in', ['get', 'entityId'], ['literal', addressedEntityIds]];
  assert.deepEqual(filters.get('search-building-outline'), addressedFilter);
  assert.deepEqual(filters.get('search-address-outline'), addressedFilter);
  assert.equal(layers.get('search-building-outline').type, 'line');
  assert.equal(layers.get('search-building-outline')['source-layer'], 'buildings');
  assert.equal(layers.get('search-address-outline').type, 'circle');
  assert.equal(layers.get('search-address-outline')['source-layer'], 'buildings');
  assert.equal(layout.has('search-building-outline'), true);
  assert.equal(layout.has('search-address-outline'), true);
});

test('an unchanged visible set touches no source during camera moves', () => {
  const {highlights, writes} = highlightEnvironment();
  highlights.update(visibleResults);
  highlights.update([...visibleResults]);
  assert.equal(writes.length, 1);
  highlights.update([...visibleResults, {id: 'new', kind: 'street', streetName: 'Other'}]);
  assert.equal(writes.length, 2);
});

test('clearing a query hides the result source and empties canonical outlines', () => {
  const {highlights, sources, filters, layout, writes} = highlightEnvironment();
  highlights.setResultMarkers({type: 'FeatureCollection', features: [{}]});
  highlights.update(visibleResults);
  highlights.clear();
  assert.equal(layout.get('search-result-places').visibility, 'none');
  assert.deepEqual(sources.get('search-place-highlights').data.features, []);
  assert.deepEqual(filters.get('search-street-outline'), ['in', ['get', 'streetEntityId'], ['literal', []]]);
  assert.deepEqual(filters.get('search-building-outline'), ['in', ['get', 'entityId'], ['literal', []]]);
  assert.deepEqual(filters.get('search-address-outline'), ['in', ['get', 'entityId'], ['literal', []]]);
  assert.equal(writes.length, 3);
});

const place = (id, coordinates, visibilityLevel) => ({
  type: 'Feature',
  geometry: {type: 'Point', coordinates},
  properties: {id, entityId: id, name: id, category: 'food', visibilityLevel}
});

test('result markers include below-threshold places and every member of a shared location', () => {
  const levelFive = place('node/1', [19.26, 42.44], 5);
  const levelOne = place('node/2', [19.26, 42.44], 1);
  const separate = place('node/3', [19.27, 42.45], 5);
  const places = [levelFive, levelOne, separate];
  const keys = markerKeys(places);

  const data = searchResultMarkerData(places, keys);

  assert.equal(data.features.length, 2);
  const shared = data.features.find(feature => feature.properties.markerKey === keys.get('node/1'));
  assert.deepEqual(shared.geometry.coordinates, [19.26, 42.44]);
  assert.deepEqual(shared.properties.activeIds, ['node/2', 'node/1']);
  const isolated = data.features.find(feature => feature.properties.markerKey === 'node/3');
  assert.deepEqual(isolated.properties.activeIds, ['node/3']);
  assert.ok(data.features.every(feature => feature.properties.icon));
});
