// Highlight a selected canonical entity (river, lake, park, etc.) on the basemap.
// Uses the Highlighted colours from overlay.js. Adds layers over the surface and green_areas
// source layers, filtered to ['any', ['==', ['get','entityId'], id], ['==', ['get','riverEntityId'], id]].
// A river shows all its parts (lines) and all linked areas; a park or lake shows its own area.
// Layers are placed just under the labels group so names stay readable.

import {inDrawingGroup, drawingGroupKey} from './drawing-order.js';
import {statePaints} from './overlay.js';

const source = 'basemap';
const polygon = ['==', ['geometry-type'], 'Polygon'];
const line = ['==', ['geometry-type'], 'LineString'];

// Filter that matches either the entity's own entityId or its riverEntityId (for water areas belonging to a river)
function entityFilter(entityId) {
  return ['any', ['==', ['get', 'entityId'], entityId], ['==', ['get', 'riverEntityId'], entityId]];
}

// Returns the paint properties for the Highlighted state from overlay.js
function highlightedPaint() {
  const paints = statePaints.highlighted;
  return {
    fill: {'fill-color': paints.fillColor, 'fill-opacity': paints.fillOpacity},
    line: {'line-color': paints.lineColor, 'line-width': paints.lineWidth}
  };
}

// Creates the highlight layers for a given entityId
function createHighlightLayers(entityId) {
  const paints = highlightedPaint();
  const filter = entityFilter(entityId);

  // Surface layer: water polygons (lake, river, reservoir, pond, basin, water, sea)
  // and waterway lines (river, stream, canal, ditch, drain)
  const surfaceLayers = [
    inDrawingGroup('labels', {
      id: `highlight-surface-fill-${entityId}`,
      type: 'fill',
      source,
      'source-layer': 'surface',
      minzoom: 7,
      filter: ['all', polygon, filter],
      paint: paints.fill
    }),
    inDrawingGroup('labels', {
      id: `highlight-surface-line-${entityId}`,
      type: 'line',
      source,
      'source-layer': 'surface',
      minzoom: 7,
      filter: ['all', line, filter],
      paint: paints.line
    })
  ];

  // Green areas layer: parks, gardens, woods, meadows, etc. (polygons only)
  const greenAreaLayers = [
    inDrawingGroup('labels', {
      id: `highlight-green-areas-fill-${entityId}`,
      type: 'fill',
      source,
      'source-layer': 'green_areas',
      minzoom: 7,
      filter: ['all', polygon, filter],
      paint: paints.fill
    })
  ];

  return [...surfaceLayers, ...greenAreaLayers];
}

// Finds the layer ID of the first layer in the labels group
function labelsGroupFirstLayerId(layers) {
  for (const layer of layers) {
    if (layer.metadata?.[drawingGroupKey] === 'labels') return layer.id;
  }
  return null;
}

/**
 * Installs entity highlight layers on the map.
 * @param {Object} map - MapLibre map instance
 * @returns {{show: function(string): void, clear: function(): void}}
 */
export function installEntityHighlight(map) {
  let currentEntityId = null;
  let currentLayers = [];

  function clear() {
    if (currentLayers.length === 0) return;
    for (const layer of currentLayers.reverse()) {
      if (map.getLayer(layer.id)) map.removeLayer(layer.id);
    }
    currentLayers = [];
    currentEntityId = null;
  }

  function show(entityId) {
    if (currentEntityId === entityId) return;
    clear();

    const layers = createHighlightLayers(entityId);
    const beforeLayerId = labelsGroupFirstLayerId(map.getStyle().layers);

    // Insert layers just before the labels group
    for (let i = 0; i < layers.length; i++) {
      map.addLayer(layers[i], beforeLayerId);
    }

    currentLayers = layers;
    currentEntityId = entityId;
  }

  return {show, clear};
}