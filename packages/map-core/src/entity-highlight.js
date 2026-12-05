// Highlight a selected canonical entity (river, lake, park, etc.) on the basemap.
// Uses the Highlighted colours from overlay.js (red outline over 15% fill).
// Areas in surface and green_areas get both fill and outline line; waterway lines get line layer.
// Layers are added once with a match-nothing filter; show(entityId) / clear() call map.setFilter on them.

import {inDrawingGroup, drawingGroupKey} from './drawing-order.js';
import {statePaints} from './overlay.js';

const source = 'basemap';
const polygon = ['==', ['geometry-type'], 'Polygon'];
const line = ['==', ['geometry-type'], 'LineString'];

// Filter that matches either the entity's own entityId or its riverEntityId (for water areas belonging to a river)
function entityFilter(entityId) {
  return ['any', ['==', ['get', 'entityId'], entityId], ['==', ['get', 'riverEntityId'], entityId]];
}

// Match-nothing filter used on install and after clear
const NONE_FILTER = ['==', ['get', 'entityId'], ''];

// Returns the paint properties for the Highlighted state from overlay.js
function highlightedPaint() {
  const paints = statePaints.highlighted;
  return {
    fill: {'fill-color': paints.fillColor, 'fill-opacity': paints.fillOpacity},
    line: {'line-color': paints.lineColor, 'line-width': paints.lineWidth}
  };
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
 * Layers are created once with a match-nothing filter.
 * @param {Object} map - MapLibre map instance
 * @returns {{show: function(string): void, clear: function(): void}}
 */
export function installEntityHighlight(map) {
  const paints = highlightedPaint();

  // Surface fill layer (water polygons: lake, river, reservoir, pond, basin, water, sea)
  const surfaceFillLayer = inDrawingGroup('entity-highlight', {
    id: 'entity-highlight-surface-fill',
    type: 'fill',
    source,
    'source-layer': 'surface',
    minzoom: 7,
    filter: ['all', polygon, NONE_FILTER],
    paint: paints.fill
  });

  // Surface outline line layer (outline for surface polygons)
  const surfaceOutlineLayer = inDrawingGroup('entity-highlight', {
    id: 'entity-highlight-surface-outline',
    type: 'line',
    source,
    'source-layer': 'surface',
    minzoom: 7,
    filter: ['all', polygon, NONE_FILTER],
    paint: paints.line
  });

  // Surface waterway line layer (river, stream, canal, ditch, drain lines)
  const surfaceLineLayer = inDrawingGroup('entity-highlight', {
    id: 'entity-highlight-surface-line',
    type: 'line',
    source,
    'source-layer': 'surface',
    minzoom: 7,
    filter: ['all', line, NONE_FILTER],
    paint: paints.line
  });

  // Green areas fill layer (parks, gardens, woods, meadows, etc.)
  const greenAreasFillLayer = inDrawingGroup('entity-highlight', {
    id: 'entity-highlight-green-areas-fill',
    type: 'fill',
    source,
    'source-layer': 'green_areas',
    minzoom: 7,
    filter: ['all', polygon, NONE_FILTER],
    paint: paints.fill
  });

  // Green areas outline line layer (outline for green area polygons)
  const greenAreasOutlineLayer = inDrawingGroup('entity-highlight', {
    id: 'entity-highlight-green-areas-outline',
    type: 'line',
    source,
    'source-layer': 'green_areas',
    minzoom: 7,
    filter: ['all', polygon, NONE_FILTER],
    paint: paints.line
  });

  const highlightLayers = [
    surfaceFillLayer,
    surfaceOutlineLayer,
    surfaceLineLayer,
    greenAreasFillLayer,
    greenAreasOutlineLayer
  ];

  // Insert all layers just before the labels group
  const beforeLayerId = labelsGroupFirstLayerId(map.getStyle().layers);
  for (const layer of highlightLayers) {
    map.addLayer(layer, beforeLayerId);
  }

  function setFilter(entityId) {
    const filter = entityFilter(entityId);
    const polyFilter = ['all', polygon, filter];
    const lineFilter = ['all', line, filter];

    map.setFilter('entity-highlight-surface-fill', polyFilter);
    map.setFilter('entity-highlight-surface-outline', polyFilter);
    map.setFilter('entity-highlight-surface-line', lineFilter);
    map.setFilter('entity-highlight-green-areas-fill', polyFilter);
    map.setFilter('entity-highlight-green-areas-outline', polyFilter);
  }

  function clearFilter() {
    const polyNone = ['all', polygon, NONE_FILTER];
    const lineNone = ['all', line, NONE_FILTER];
    map.setFilter('entity-highlight-surface-fill', polyNone);
    map.setFilter('entity-highlight-surface-outline', polyNone);
    map.setFilter('entity-highlight-surface-line', lineNone);
    map.setFilter('entity-highlight-green-areas-fill', polyNone);
    map.setFilter('entity-highlight-green-areas-outline', polyNone);
  }

  let currentEntityId = null;

  function show(entityId) {
    if (currentEntityId === entityId) return;
    setFilter(entityId);
    currentEntityId = entityId;
  }

  function clear() {
    if (currentEntityId === null) return;
    clearFilter();
    currentEntityId = null;
  }

  return {show, clear};
}