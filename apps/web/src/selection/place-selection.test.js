import test from 'node:test';
import assert from 'node:assert/strict';
import {PlaceSelection} from './place-selection.js';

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