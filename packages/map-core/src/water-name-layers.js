import {basemapColors as colors} from './basemap-palette.js';
import {inDrawingGroup} from './drawing-order.js';

const source = 'basemap';

// Zoom bands for water names.
// Rivers (major waterways) from zoom 10; streams and canals from zoom 12.
// Larger still waters (lake, reservoir, water, basin) from zoom 10; small ponds from zoom 14
// to avoid clutter at country scale. The pond layer comes after so its higher minzoom wins.
const riverLabelMinZoom = 10;
const streamCanalLabelMinZoom = 12;
const largeWaterPointMinZoom = 10;
const pondMinZoom = 14;

const hasName = ['all', ['has', 'name'], ['!=', ['get', 'name'], '']];

// Shared layout and paint for water name symbols. Each layer states only what differs.
function waterNameLayer({id, sourceLayer, filter, minzoom, layoutOverrides = {}}) {
  const isLine = sourceLayer === 'surface';
  const baseLayout = {
    'symbol-placement': isLine ? 'line' : 'point',
    'text-field': ['get', 'name'],
    'text-font': ['Open Sans Semibold'],
    'text-size': ['interpolate', ['linear'], ['zoom'], 10, 10, 14, 12, 18, 14],
  };
  if (isLine) {
    baseLayout['symbol-spacing'] = 400;
    baseLayout['text-max-angle'] = 30;
  } else {
    baseLayout['text-anchor'] = 'center';
  }
  return inDrawingGroup('labels', {
    id,
    type: 'symbol',
    source,
    'source-layer': sourceLayer,
    minzoom,
    filter,
    layout: {...baseLayout, ...layoutOverrides},
    paint: {
      'text-color': colors.waterName,
      'text-halo-color': colors.waterNameHalo,
      'text-halo-width': 1.5
    }
  });
}

function riverNameLayer() {
  return waterNameLayer({
    id: 'river-names',
    sourceLayer: 'surface',
    minzoom: riverLabelMinZoom,
    filter: [
      'all',
      ['==', ['geometry-type'], 'LineString'],
      ['==', ['get', 'kind'], 'river'],
      hasName
    ]
  });
}

function streamCanalNameLayer() {
  return waterNameLayer({
    id: 'stream-canal-names',
    sourceLayer: 'surface',
    minzoom: streamCanalLabelMinZoom,
    filter: [
      'all',
      ['==', ['geometry-type'], 'LineString'],
      ['in', ['get', 'kind'], ['literal', ['stream', 'canal']]],
      hasName
    ]
  });
}

// Large still waters: lakes, reservoirs, water bodies, basins from zoom 10.
function largeWaterPointNameLayer() {
  return waterNameLayer({
    id: 'water-large-names',
    sourceLayer: 'label_points',
    minzoom: largeWaterPointMinZoom,
    filter: [
      'all',
      ['==', ['geometry-type'], 'Point'],
      ['in', ['get', 'kind'], ['literal', ['lake', 'reservoir', 'water', 'basin']]],
      hasName
    ]
  });
}

// Small ponds: from zoom 14 to avoid clutter at country scale.
// Placed after large waters so the higher minzoom takes effect.
function pondNameLayer() {
  return waterNameLayer({
    id: 'pond-names',
    sourceLayer: 'label_points',
    minzoom: pondMinZoom,
    filter: [
      'all',
      ['==', ['geometry-type'], 'Point'],
      ['==', ['get', 'kind'], 'pond'],
      hasName
    ]
  });
}

export function waterNameLayers() {
  return [riverNameLayer(), streamCanalNameLayer(), largeWaterPointNameLayer(), pondNameLayer()];
}