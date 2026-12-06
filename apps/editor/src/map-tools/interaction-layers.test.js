import test from 'node:test';
import assert from 'node:assert/strict';
import {createHandleLayer} from './handle-layer.js';
import {isInteractionLayer} from './interaction-layers.js';
import {createJointLayer} from '../layers/shared/joint-layer.js';
import {createSourceOverlay} from '../source-data/source-overlay.js';

// Records the layers an Editor installer adds, with just enough of MapLibre for the installers to finish.
function recordingMap() {
  const addedLayerIds = [];
  const layers = [{id: 'road-labels', type: 'symbol'}];
  const sources = new Map();
  return {
    addedLayerIds,
    addSource(id, specification) {
      sources.set(id, specification);
    },
    removeSource(id) {
      sources.delete(id);
    },
    addLayer(layer) {
      addedLayerIds.push(layer.id);
      layers.push(layer);
    },
    removeLayer(id) {
      layers.splice(layers.findIndex(layer => layer.id === id), 1);
    },
    moveLayer() {},
    getLayer: id => layers.find(layer => layer.id === id),
    getStyle: () => ({layers, sources: Object.fromEntries(sources)}),
    getSource: id => ({setData: data => (sources.get(id).data = data)}),
    getFilter: id => layers.find(layer => layer.id === id)?.filter,
    setFilter(id, filter) {
      const layer = layers.find(candidate => candidate.id === id);
      layer.filter = filter;
    },
    setLayoutProperty(id, name, value) {
      const layer = layers.find(candidate => candidate.id === id);
      layer.layout = {...layer.layout, [name]: value};
    },
    setPaintProperty(id, name, value) {
      const layer = layers.find(candidate => candidate.id === id);
      layer.paint = {...layer.paint, [name]: value};
    },
    setLayerZoomRange() {}
  };
}

// The installers add the Editor's interaction layers and nothing that draws map content.
test('every layer the Editor adds has an interaction purpose in the allow-list', () => {
  const map = recordingMap();
  createSourceOverlay(map);
  createJointLayer(map);
  createHandleLayer(map);

  for (const layerId of map.addedLayerIds) {
    assert.ok(
      isInteractionLayer(layerId),
      `${layerId} is not an interaction layer; add it to interaction-layers.js only after deciding it draws no map content (ADR 0051)`
    );
  }
});

test('the allow-list accepts the core entity highlight and refuses a map-content preview', () => {
  assert.ok(isInteractionLayer('entity-highlight-selected-marker'));
  assert.ok(!isInteractionLayer('edit-preview-roads.geojson'));
  assert.ok(!isInteractionLayer('editor-summits'));
});
