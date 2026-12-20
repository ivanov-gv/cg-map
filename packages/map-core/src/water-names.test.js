import test from 'node:test';
import assert from 'node:assert/strict';
import {featureFilter} from '@maplibre/maplibre-gl-style-spec';
import {mapStyle} from './map-style.js';
import {basemapColors as colors} from './basemap-palette.js';
import {drawingGroupKey} from './drawing-order.js';

const line = 2;
const point = 1;
const polygon = 3;
const filterStyle = mapStyle('pmtiles://archive', 'https://local.test/');

function featureFilterForLayer(layer) {
  const layerIndex = filterStyle.layers.findIndex(candidate => candidate.id === layer.id);
  const rootKey = `layers[${layerIndex}].filter`;
  return featureFilter(layer.filter, rootKey).filter;
}

test('water name layers exist in the labels drawing group', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const layers = Object.fromEntries(style.layers.map(layer => [layer.id, layer]));

  const waterNameLayerIds = ['river-names', 'stream-canal-names', 'water-large-names', 'pond-names'];
  for (const id of waterNameLayerIds) {
    const layer = layers[id];
    assert.ok(layer, `${id} layer is missing`);
    assert.equal(layer.metadata[drawingGroupKey], 'labels', `${id} should be in labels group`);
    assert.equal(layer.type, 'symbol', `${id} should be a symbol layer`);
    assert.equal(layer.source, 'basemap', `${id} should use basemap source`);
  }

  assert.equal(layers['river-names']['source-layer'], 'surface', 'river-names should use surface source-layer');
  assert.equal(layers['stream-canal-names']['source-layer'], 'surface', 'stream-canal-names should use surface source-layer');
  assert.equal(layers['water-large-names']['source-layer'], 'label_points', 'water-large-names should use label_points source-layer');
  assert.equal(layers['pond-names']['source-layer'], 'label_points', 'pond-names should use label_points source-layer');

  // Check text color and halo use the water name palette
  for (const id of waterNameLayerIds) {
    assert.equal(layers[id].paint['text-color'], colors.waterName, `${id} uses waterName color`);
    assert.equal(layers[id].paint['text-halo-color'], colors.waterNameHalo, `${id} uses waterNameHalo color`);
    assert.equal(layers[id].paint['text-halo-width'], 1.5, `${id} uses 1.5px halo`);
  }
});

test('river-names filter selects named river LineString and rejects unnamed, wrong geometry, and other kinds', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const layer = style.layers.find(l => l.id === 'river-names');
  const matches = featureFilterForLayer(layer);

  // Named river line matches
  assert.equal(matches({zoom: 12}, {type: line, properties: {kind: 'river', name: 'Danube'}}), true, 'named river line');
  // Named river line at min zoom
  assert.equal(matches({zoom: 10}, {type: line, properties: {kind: 'river', name: 'Rhine'}}), true, 'named river at min zoom');

  // Unnamed river does not match
  assert.equal(matches({zoom: 12}, {type: line, properties: {kind: 'river'}}), false, 'unnamed river');
  assert.equal(matches({zoom: 12}, {type: line, properties: {kind: 'river', name: ''}}), false, 'empty name river');

  // Wrong geometry type (polygon) does not match
  assert.equal(matches({zoom: 12}, {type: polygon, properties: {kind: 'river', name: 'Danube'}}), false, 'river polygon');
  // Wrong geometry type (point) does not match
  assert.equal(matches({zoom: 12}, {type: point, properties: {kind: 'river', name: 'Danube'}}), false, 'river point');

  // Other waterway kinds do not match (stream, canal)
  assert.equal(matches({zoom: 12}, {type: line, properties: {kind: 'stream', name: 'Small Stream'}}), false, 'stream');
  assert.equal(matches({zoom: 12}, {type: line, properties: {kind: 'canal', name: 'Canal'}}), false, 'canal');

  // Non-water kinds do not match
  assert.equal(matches({zoom: 12}, {type: line, properties: {kind: 'road', name: 'Main St'}}), false, 'road');
  assert.equal(matches({zoom: 12}, {type: line, properties: {kind: 'park', name: 'Park'}}), false, 'park');
});

test('stream-canal-names filter selects named stream/canal LineString and rejects unnamed, wrong geometry, and other kinds', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const layer = style.layers.find(l => l.id === 'stream-canal-names');
  const matches = featureFilterForLayer(layer);

  // Named stream line matches (at min zoom 12)
  assert.equal(matches({zoom: 12}, {type: line, properties: {kind: 'stream', name: 'Small Stream'}}), true, 'named stream line');
  // Named canal line matches
  assert.equal(matches({zoom: 12}, {type: line, properties: {kind: 'canal', name: 'Grand Canal'}}), true, 'named canal line');
  // Stream at zoom 14
  assert.equal(matches({zoom: 14}, {type: line, properties: {kind: 'stream', name: 'Creek'}}), true, 'stream at zoom 14');

  // Unnamed stream does not match
  assert.equal(matches({zoom: 12}, {type: line, properties: {kind: 'stream'}}), false, 'unnamed stream');
  assert.equal(matches({zoom: 12}, {type: line, properties: {kind: 'canal', name: ''}}), false, 'empty name canal');

  // Wrong geometry type (polygon) does not match
  assert.equal(matches({zoom: 12}, {type: polygon, properties: {kind: 'stream', name: 'Stream'}}), false, 'stream polygon');
  // Wrong geometry type (point) does not match
  assert.equal(matches({zoom: 12}, {type: point, properties: {kind: 'canal', name: 'Canal'}}), false, 'canal point');

  // River kind does not match (has its own layer)
  assert.equal(matches({zoom: 12}, {type: line, properties: {kind: 'river', name: 'River'}}), false, 'river');

  // Non-waterway kinds do not match
  assert.equal(matches({zoom: 12}, {type: line, properties: {kind: 'ditch', name: 'Ditch'}}), false, 'ditch');
  assert.equal(matches({zoom: 12}, {type: line, properties: {kind: 'drain', name: 'Drain'}}), false, 'drain');
  assert.equal(matches({zoom: 12}, {type: line, properties: {kind: 'road', name: 'Main St'}}), false, 'road');
  assert.equal(matches({zoom: 12}, {type: line, properties: {kind: 'park', name: 'Park'}}), false, 'park');
});

test('water-large-names filter selects named large still-water point from label_points and rejects unnamed, pond, polygon, line, and other kinds', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const layer = style.layers.find(l => l.id === 'water-large-names');
  const matches = featureFilterForLayer(layer);

  // Named large still-water kinds match (at min zoom 10)
  assert.equal(matches({zoom: 10}, {type: point, properties: {kind: 'lake', name: 'Lake Geneva'}}), true, 'named lake point');
  assert.equal(matches({zoom: 10}, {type: point, properties: {kind: 'reservoir', name: 'Reservoir'}}), true, 'reservoir point');
  assert.equal(matches({zoom: 10}, {type: point, properties: {kind: 'water', name: 'Water Body'}}), true, 'water point');
  assert.equal(matches({zoom: 10}, {type: point, properties: {kind: 'basin', name: 'Basin'}}), true, 'basin point');

  // Pond does NOT match (has its own layer with higher minzoom)
  assert.equal(matches({zoom: 10}, {type: point, properties: {kind: 'pond', name: 'Pond'}}), false, 'pond point');

  // Unnamed large still-water point does not match
  assert.equal(matches({zoom: 10}, {type: point, properties: {kind: 'lake'}}), false, 'unnamed lake');
  assert.equal(matches({zoom: 10}, {type: point, properties: {kind: 'reservoir', name: ''}}), false, 'empty name reservoir');

  // Wrong geometry type (polygon) does not match - water polygons are NOT labeled directly
  assert.equal(matches({zoom: 10}, {type: polygon, properties: {kind: 'lake', name: 'Lake'}}), false, 'lake polygon');
  assert.equal(matches({zoom: 10}, {type: polygon, properties: {kind: 'reservoir', name: 'Reservoir'}}), false, 'reservoir polygon');
  // Wrong geometry type (line) does not match
  assert.equal(matches({zoom: 10}, {type: line, properties: {kind: 'lake', name: 'Lake'}}), false, 'lake line');

  // River/stream/canal (waterway) points do not match (they are lines, not still-water kinds)
  assert.equal(matches({zoom: 10}, {type: point, properties: {kind: 'river', name: 'River'}}), false, 'river point');
  assert.equal(matches({zoom: 10}, {type: point, properties: {kind: 'stream', name: 'Stream'}}), false, 'stream point');
  assert.equal(matches({zoom: 10}, {type: point, properties: {kind: 'canal', name: 'Canal'}}), false, 'canal point');

  // Non-water kinds do not match
  assert.equal(matches({zoom: 10}, {type: point, properties: {kind: 'park', name: 'Park'}}), false, 'park point');
  assert.equal(matches({zoom: 10}, {type: point, properties: {kind: 'building', name: 'Building'}}), false, 'building point');
  assert.equal(matches({zoom: 10}, {type: point, properties: {kind: 'summit', name: 'Hill'}}), false, 'summit point');
});

test('pond-names layer has minzoom 14 and filter selects named pond point, rejects unnamed, wrong geometry, and other kinds', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const layer = style.layers.find(l => l.id === 'pond-names');
  const matches = featureFilterForLayer(layer);

  // Layer minzoom is 14 - MapLibre handles zoom gating
  assert.equal(layer.minzoom, 14, 'pond-names minzoom is 14');

  // Filter accepts named pond (zoom gating is via layer minzoom, not filter)
  assert.equal(matches({zoom: 14}, {type: point, properties: {kind: 'pond', name: 'Small Pond'}}), true, 'named pond');
  assert.equal(matches({zoom: 16}, {type: point, properties: {kind: 'pond', name: 'Pond'}}), true, 'named pond at zoom 16');

  // Unnamed pond does not match
  assert.equal(matches({zoom: 14}, {type: point, properties: {kind: 'pond'}}), false, 'unnamed pond');
  assert.equal(matches({zoom: 14}, {type: point, properties: {kind: 'pond', name: ''}}), false, 'empty name pond');

  // Wrong geometry type (polygon) does not match - water polygons are NOT labeled directly
  assert.equal(matches({zoom: 14}, {type: polygon, properties: {kind: 'pond', name: 'Pond'}}), false, 'pond polygon');
  // Wrong geometry type (line) does not match
  assert.equal(matches({zoom: 14}, {type: line, properties: {kind: 'pond', name: 'Pond'}}), false, 'pond line');

  // Other kinds do not match
  assert.equal(matches({zoom: 14}, {type: point, properties: {kind: 'lake', name: 'Lake'}}), false, 'lake point');
  assert.equal(matches({zoom: 14}, {type: point, properties: {kind: 'river', name: 'River'}}), false, 'river point');
  assert.equal(matches({zoom: 14}, {type: point, properties: {kind: 'park', name: 'Park'}}), false, 'park point');
});

test('water name layers use regular font (no italic since Open Sans Italic is not bundled)', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const layers = style.layers.filter(l => ['river-names', 'stream-canal-names', 'water-large-names', 'pond-names'].includes(l.id));

  for (const layer of layers) {
    assert.deepEqual(layer.layout['text-font'], ['Open Sans Semibold'], `${layer.id} uses regular Open Sans Semibold`);
  }
});