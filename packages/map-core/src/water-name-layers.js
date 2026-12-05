import {basemapColors as colors} from './basemap-palette.js';
import {inDrawingGroup} from './drawing-order.js';

const source = 'basemap';

// Water name label zoom bands as constants with a why comment.
// Rivers (major waterways) appear from zoom 10; streams and canals from zoom 12.
// This ensures major rivers are labeled earlier while keeping the map uncluttered.
const riverLabelMinZoom = 10;
const streamCanalLabelMinZoom = 12;

// Point water names (lakes, ponds, etc.) from zoom 10.
// Larger kinds (lake, reservoir) appear before smaller ones (pond, water, basin).
const waterPointLabelMinZoom = 10;

// Line name filter: surface LineStrings with kind river/stream/canal and a name.
const hasName = ['all', ['has', 'name'], ['!=', ['get', 'name'], '']];

// Rivers (kind=river) get their own layer to appear before streams/canals.
function riverNameLayer() {
  return inDrawingGroup('labels', {
    id: 'river-names',
    type: 'symbol',
    source,
    'source-layer': 'surface',
    minzoom: riverLabelMinZoom,
    filter: [
      'all',
      ['==', ['geometry-type'], 'LineString'],
      ['==', ['get', 'kind'], 'river'],
      hasName
    ],
    layout: {
      'symbol-placement': 'line',
      'symbol-spacing': 400,
      'text-field': ['get', 'name'],
      'text-font': ['Open Sans Semibold'],
      'text-size': ['interpolate', ['linear'], ['zoom'], 10, 10, 14, 12, 18, 14],
      'text-max-angle': 30
    },
    paint: {
      'text-color': colors.waterName,
      'text-halo-color': colors.waterNameHalo,
      'text-halo-width': 1.5
    }
  });
}

// Streams and canals share a layer, appearing from a higher zoom.
function streamCanalNameLayer() {
  return inDrawingGroup('labels', {
    id: 'stream-canal-names',
    type: 'symbol',
    source,
    'source-layer': 'surface',
    minzoom: streamCanalLabelMinZoom,
    filter: [
      'all',
      ['==', ['geometry-type'], 'LineString'],
      ['in', ['get', 'kind'], ['literal', ['stream', 'canal']]],
      hasName
    ],
    layout: {
      'symbol-placement': 'line',
      'symbol-spacing': 400,
      'text-field': ['get', 'name'],
      'text-font': ['Open Sans Semibold'],
      'text-size': ['interpolate', ['linear'], ['zoom'], 12, 10, 16, 12, 20, 14],
      'text-max-angle': 30
    },
    paint: {
      'text-color': colors.waterName,
      'text-halo-color': colors.waterNameHalo,
      'text-halo-width': 1.5
    }
  });
}

// Point name filter: label_points with still-water kinds and a name.
// Order: lake, reservoir, water, basin, pond (larger kinds first).
const stillWaterKinds = ['lake', 'reservoir', 'water', 'basin', 'pond'];

function waterPointNameLayer() {
  return inDrawingGroup('labels', {
    id: 'water-point-names',
    type: 'symbol',
    source,
    'source-layer': 'label_points',
    minzoom: waterPointLabelMinZoom,
    filter: [
      'all',
      ['==', ['geometry-type'], 'Point'],
      ['in', ['get', 'kind'], ['literal', stillWaterKinds]],
      hasName
    ],
    layout: {
      'text-field': ['get', 'name'],
      'text-font': ['Open Sans Semibold'],
      'text-size': ['interpolate', ['linear'], ['zoom'], 10, 10, 14, 12, 18, 14],
      'text-anchor': 'center'
    },
    paint: {
      'text-color': colors.waterName,
      'text-halo-color': colors.waterNameHalo,
      'text-halo-width': 1.5
    }
  });
}

export function waterNameLayers() {
  return [riverNameLayer(), streamCanalNameLayer(), waterPointNameLayer()];
}