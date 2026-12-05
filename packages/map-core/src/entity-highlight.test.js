import test from 'node:test';
import assert from 'node:assert/strict';
import {featureFilter} from '@maplibre/maplibre-gl-style-spec';
import {mapStyle} from './map-style.js';
import {stateColors, statePaints} from './overlay.js';
import {installEntityHighlight} from './entity-highlight.js';
import {drawingGroupKey} from './drawing-order.js';

const line = 2;
const polygon = 3;

// Mock MapLibre map for testing
function createMockMap() {
  const layers = [];
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  for (const layer of style.layers) {
    layers.push({...layer});
  }
  return {
    layers,
    style: {layers},
    getLayer(id) {
      return this.layers.find(l => l.id === id);
    },
    getStyle() {
      return {layers: this.layers};
    },
    addLayer(layer, beforeId) {
      const index = beforeId ? this.layers.findIndex(l => l.id === beforeId) : this.layers.length;
      if (index >= 0) {
        this.layers.splice(index, 0, layer);
      } else {
        this.layers.push(layer);
      }
    },
    removeLayer(id) {
      const index = this.layers.findIndex(l => l.id === id);
      if (index >= 0) this.layers.splice(index, 1);
    }
  };
}

test('installEntityHighlight creates highlight layers with correct filter for river entity', () => {
  const map = createMockMap();
  const highlight = installEntityHighlight(map);
  highlight.show('river/danube');

  // Check that highlight layers were added
  const surfaceFill = map.getLayer('highlight-surface-fill-river/danube');
  const surfaceLine = map.getLayer('highlight-surface-line-river/danube');
  const greenAreasFill = map.getLayer('highlight-green-areas-fill-river/danube');

  assert.ok(surfaceFill, 'surface fill layer should exist');
  assert.ok(surfaceLine, 'surface line layer should exist');
  assert.ok(greenAreasFill, 'green areas fill layer should exist');

  // Verify filter matches entityId or riverEntityId
  const surfaceFillFilter = featureFilter(surfaceFill.filter).filter;
  const surfaceLineFilter = featureFilter(surfaceLine.filter).filter;
  const greenAreasFilter = featureFilter(greenAreasFill.filter).filter;

  // Test surface fill (polygon) - should match riverEntityId or entityId
  assert.equal(surfaceFillFilter({zoom: 12}, {type: polygon, properties: {entityId: 'area/1', riverEntityId: 'river/danube'}}), true, 'matches riverEntityId');
  assert.equal(surfaceFillFilter({zoom: 12}, {type: polygon, properties: {entityId: 'river/danube', riverEntityId: 'river/other'}}), true, 'matches entityId');
  assert.equal(surfaceFillFilter({zoom: 12}, {type: polygon, properties: {entityId: 'area/1', riverEntityId: 'river/other'}}), false, 'does not match other river');
  assert.equal(surfaceFillFilter({zoom: 12}, {type: polygon, properties: {entityId: 'area/1'}}), false, 'does not match without riverEntityId');

  // Test surface line (LineString) - should match entityId
  assert.equal(surfaceLineFilter({zoom: 12}, {type: line, properties: {entityId: 'river/danube'}}), true, 'matches entityId on line');
  assert.equal(surfaceLineFilter({zoom: 12}, {type: line, properties: {entityId: 'river/other'}}), false, 'does not match other river');

  // Test green areas fill (polygon) - should match entityId (same filter as surface)
  assert.equal(greenAreasFilter({zoom: 12}, {type: polygon, properties: {entityId: 'river/danube'}}), true, 'matches entityId on green area');
  assert.equal(greenAreasFilter({zoom: 12}, {type: polygon, properties: {entityId: 'park/2'}}), false, 'does not match other entity');
});

test('installEntityHighlight uses Highlighted colours from overlay.js', () => {
  const map = createMockMap();
  const highlight = installEntityHighlight(map);
  highlight.show('river/danube');

  const surfaceFill = map.getLayer('highlight-surface-fill-river/danube');
  const surfaceLine = map.getLayer('highlight-surface-line-river/danube');
  const greenAreasFill = map.getLayer('highlight-green-areas-fill-river/danube');

  // Check fill paint uses highlighted colors
  assert.equal(surfaceFill.paint['fill-color'], stateColors.highlighted, 'fill uses highlighted color');
  assert.equal(surfaceFill.paint['fill-opacity'], statePaints.highlighted.fillOpacity, 'fill uses highlighted opacity');

  // Check line paint uses highlighted colors
  assert.equal(surfaceLine.paint['line-color'], stateColors.highlighted, 'line uses highlighted color');
  assert.equal(surfaceLine.paint['line-width'], statePaints.highlighted.lineWidth, 'line uses highlighted width');

  // Check green areas fill uses highlighted colors
  assert.equal(greenAreasFill.paint['fill-color'], stateColors.highlighted, 'green areas fill uses highlighted color');
  assert.equal(greenAreasFill.paint['fill-opacity'], statePaints.highlighted.fillOpacity, 'green areas fill uses highlighted opacity');
});

test('installEntityHighlight places layers under the labels group', () => {
  const map = createMockMap();
  const highlight = installEntityHighlight(map);

  // Find the labels group index BEFORE adding highlight layers
  const styleBefore = map.getStyle();
  const labelsIndexBefore = styleBefore.layers.findIndex(l => l.metadata?.[drawingGroupKey] === 'labels');
  const firstLabelLayerId = styleBefore.layers[labelsIndexBefore]?.id;

  highlight.show('river/danube');

  const styleAfter = map.getStyle();
  const surfaceFillIndex = styleAfter.layers.findIndex(l => l.id === 'highlight-surface-fill-river/danube');
  const surfaceLineIndex = styleAfter.layers.findIndex(l => l.id === 'highlight-surface-line-river/danube');
  const greenAreasFillIndex = styleAfter.layers.findIndex(l => l.id === 'highlight-green-areas-fill-river/danube');
  const firstLabelLayerIndexAfter = styleAfter.layers.findIndex(l => l.id === firstLabelLayerId);

  // All highlight layers should be inserted before the first label layer
  assert.ok(surfaceFillIndex < firstLabelLayerIndexAfter, 'surface fill should be before labels');
  assert.ok(surfaceLineIndex < firstLabelLayerIndexAfter, 'surface line should be before labels');
  assert.ok(greenAreasFillIndex < firstLabelLayerIndexAfter, 'green areas fill should be before labels');
  // They should be consecutive
  assert.equal(surfaceLineIndex, surfaceFillIndex + 1, 'surface line should be after surface fill');
  assert.equal(greenAreasFillIndex, surfaceLineIndex + 1, 'green areas fill should be after surface line');
});

test('installEntityHighlight clear removes all highlight layers', () => {
  const map = createMockMap();
  const highlight = installEntityHighlight(map);
  highlight.show('river/danube');
  highlight.clear();

  assert.equal(map.getLayer('highlight-surface-fill-river/danube'), undefined, 'surface fill should be removed');
  assert.equal(map.getLayer('highlight-surface-line-river/danube'), undefined, 'surface line should be removed');
  assert.equal(map.getLayer('highlight-green-areas-fill-river/danube'), undefined, 'green areas fill should be removed');
});

test('installEntityHighlight show with same entityId does nothing', () => {
  const map = createMockMap();
  const highlight = installEntityHighlight(map);
  highlight.show('river/danube');
  const layerCountAfterFirst = map.getStyle().layers.length;
  highlight.show('river/danube');
  const layerCountAfterSecond = map.getStyle().layers.length;

  assert.equal(layerCountAfterFirst, layerCountAfterSecond, 'showing same entity should not add duplicate layers');
});