import test from 'node:test';
import assert from 'node:assert/strict';
import {PlaceSelection, symbolPlacesFor} from './place-selection.js';

function createElement() {
  return {
    children: [],
    dataset: {},
    hidden: true,
    scrollTop: 0,
    textContent: '',
    append(...children) {
      this.children.push(...children);
    },
    blur() {},
    focus() {},
    querySelectorAll() {
      return [];
    },
    removeAttribute() {},
    replaceChildren(...children) {
      this.children = children;
    },
    setAttribute() {}
  };
}

test('a bus stop place opens the stop card from a map tap or a search result', () => {
  const stop = {
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.259703, 42.441434]},
    properties: {entityId: 'epodgorica:129', name: 'Pozorište (B)', category: 'bus_stop'}
  };
  const originalDocumentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  globalThis.document = {createElement, getElementById: createElement};
  const trigger = {focus() {}};
  const delegated = [];
  const selection = new PlaceSelection({
    directory: () => ({
      allPlaces: [stop],
      placesByEntityId: new Map([[stop.properties.entityId, stop]]),
      filteredPlaces: [stop],
      sourceDate: '2026-10-18'
    }),
    interface: () => ({
      focusCardControl() {},
      keyboardOpen: () => false,
      mapArea: () => ({left: 0, right: 100, top: 0, bottom: 100, obstacles: []}),
      placeCardOpened() {},
      resetCardState() {}
    }),
    isMapReady: () => false,
    isTransportEnabled: () => false,
    map: () => ({getZoom: () => 16, project: () => ({x: 50, y: 50})}),
    onExploreMap() {},
    onResultsChanged() {},
    onSelectionChanged() {},
    showBusStop: (entityId, options) => delegated.push({entityId, options})
  });

  try {
    selection.showPlace('epodgorica:129', trigger);
    selection.showSearchResult({kind: 'place', feature: stop}, trigger);
  } finally {
    if (originalDocumentDescriptor) Object.defineProperty(globalThis, 'document', originalDocumentDescriptor);
    else delete globalThis.document;
  }

  assert.deepEqual(delegated, [
    {entityId: 'epodgorica:129', options: {trigger, reveal: true}},
    {entityId: 'epodgorica:129', options: {trigger, reveal: true}}
  ]);
});

test('a ready vehicle card renders without point route actions and clears its selection on close', () => {
  const originalDocumentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const elements = new Map([
    'place-card', 'card-layout', 'place-name', 'place-category', 'place-free-spots',
    'place-free-spots-value', 'place-free-spots-label', 'place-subtitle', 'place-chips', 'place-source',
    'place-details', 'point-actions', 'results', 'search'
  ].map(elementId => [elementId, createElement()]));
  elements.get('point-actions').hidden = false;
  globalThis.document = {
    createElement,
    getElementById: elementId => elements.get(elementId)
  };
  let clearSelectionCount = 0;
  const map = {
    getZoom: () => 15,
    project: () => ({x: 50, y: 50})
  };
  const interfaceController = {
    close() {},
    focusCardControl() {},
    mapArea: () => ({left: 0, right: 100, top: 0, bottom: 100, obstacles: []}),
    placeCardOpened() {},
    resetCardState() {}
  };
  const selection = new PlaceSelection({
    clearTransportSelection: () => clearSelectionCount++,
    directory: () => ({sourceDate: '2026-10-18'}),
    entityHighlight: () => null,
    interface: () => interfaceController,
    isMapReady: () => false,
    isTransportEnabled: () => false,
    map: () => map,
    onExploreMap() {},
    onSelectionChanged() {},
    onResultsChanged() {},
    prefersReducedMotion: true
  });

  try {
    selection.showPoint({
      name: 'Line 19',
      kind: 'Bus',
      coordinates: [19.26, 42.44],
      card: {
        eyebrow: 'Bus · line 19',
        title: 'Konik – Blok VI',
        subtitle: '2 buses of this line on the map',
        source: 'Live positions: ePodgorica.',
        sections: [{
          id: 'directions',
          heading: 'Directions',
          rows: [{label: '', value: 'Konik · 12 stops'}]
        }]
      },
      hasRouteActions: false
    });

    assert.equal(elements.get('place-card').hidden, false);
    assert.equal(elements.get('place-name').textContent, 'Konik – Blok VI');
    assert.equal(elements.get('place-subtitle').textContent, '2 buses of this line on the map');
    assert.equal(elements.get('point-actions').hidden, true);
    assert.equal(elements.get('place-details').children[1].children[0].children[0].textContent, 'Directions');
    assert.equal(elements.get('place-details').children[1].children[0].children[1].children[1].textContent, 'Konik · 12 stops');

    selection.close(false);

    assert.equal(clearSelectionCount, 2);
  } finally {
    if (originalDocumentDescriptor) Object.defineProperty(globalThis, 'document', originalDocumentDescriptor);
    else delete globalThis.document;
  }
});

test('selection highlights and requested places skip bus stops while Transport is on', () => {
  const busStop = {properties: {entityId: 'stop/1', category: 'bus_stop'}};
  const museum = {properties: {entityId: 'museum/1', category: 'museum'}};
  const directory = {filteredPlaces: [busStop, museum]};

  assert.deepEqual(symbolPlacesFor(directory, true), [museum]);
  assert.deepEqual(symbolPlacesFor(directory, false), [busStop, museum]);
});
