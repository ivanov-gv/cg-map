// Highlight a selected canonical entity (river, lake, park, building, bridge, POI marker, etc.) on the basemap.
// Uses the Highlighted colours from overlay.js (red outline over 15% fill).
// Areas in surface and green_areas, buildings and bridges get fill and outline; streets get line.
// POI markers get one ring above their icon at every zoom, including when the icon is hidden.
// Layers are added once with a match-nothing filter; show(entityId) / clear() call map.setFilter on them.
// installEntityHighlight must be called after installPlaces (which creates the 'places' source).

import {inDrawingGroup, drawingGroupKey} from './drawing-order.js';
import {statePaints} from './overlay.js';

const basemapSource = 'basemap';
const placesSource = 'places';
const polygon = ['==', ['geometry-type'], 'Polygon'];
const line = ['==', ['geometry-type'], 'LineString'];
const point = ['==', ['geometry-type'], 'Point'];
const markerRingRadiusPixels = 13;

// Filter that matches either the entity's own entityId or its riverEntityId (for water areas belonging to a river)
function entityFilter(entityId) {
  return ['any', ['==', ['get', 'entityId'], entityId], ['==', ['get', 'riverEntityId'], entityId]];
}

// A selected street owns road parts through streetEntityId, while an unlinked road owns itself.
function streetFilter(entityId) {
  return ['any', ['==', ['get', 'streetEntityId'], entityId], ['==', ['get', 'entityId'], entityId]];
}

// Each place owner first appears in one marker band, avoiding duplicate rings on later bands.
function newlyActiveIdsFilter(entityId) {
  return ['in', entityId, ['get', 'newlyActiveIds']];
}

// Match-nothing filter used on install and after clear
const NONE_FILTER = ['==', ['get', 'entityId'], ''];

// Highlight layer definitions: id, source, source-layer, type, geometry and selection filters
const HIGHLIGHT_LAYERS = [
  {id: 'entity-highlight-surface-fill', source: basemapSource, sourceLayer: 'surface',
    type: 'fill', geometry: polygon, select: entityFilter},
  {id: 'entity-highlight-surface-outline', source: basemapSource, sourceLayer: 'surface',
    type: 'line', geometry: polygon, select: entityFilter},
  {id: 'entity-highlight-green-areas-fill', source: basemapSource, sourceLayer: 'green_areas',
    type: 'fill', geometry: polygon, select: entityFilter},
  {id: 'entity-highlight-green-areas-outline', source: basemapSource, sourceLayer: 'green_areas',
    type: 'line', geometry: polygon, select: entityFilter},
  // Buildings tile layer: kind=building polygons
  {id: 'entity-highlight-buildings-fill', source: basemapSource, sourceLayer: 'buildings',
    type: 'fill', geometry: polygon, select: entityFilter},
  {id: 'entity-highlight-buildings-outline', source: basemapSource, sourceLayer: 'buildings',
    type: 'line', geometry: polygon, select: entityFilter},
  // Bridge deck tile layer: kind=bridge polygons
  {id: 'entity-highlight-bridges-fill', source: basemapSource, sourceLayer: 'bridges',
    type: 'fill', geometry: polygon, select: entityFilter},
  {id: 'entity-highlight-bridges-outline', source: basemapSource, sourceLayer: 'bridges',
    type: 'line', geometry: polygon, select: entityFilter},
  // Selected river line (waterway) from surface source-layer, drawn as a casing below water fill.
  // Width exceeds rivers line by the highlight outline width (2.5) on both sides = +5.
  {id: 'entity-highlight-river-line', source: basemapSource, sourceLayer: 'surface',
    type: 'line', geometry: line, select: entityFilter, drawingGroup: 'water-highlight'},
  {id: 'entity-highlight-roads', source: basemapSource, sourceLayer: 'roads',
    type: 'line', geometry: line, select: streetFilter}
];

// Returns the paint properties for the Highlighted state from overlay.js
function highlightedPaint() {
  const paints = statePaints.highlighted;
  return {
    fill: {'fill-color': paints.fillColor, 'fill-opacity': paints.fillOpacity},
    line: {'line-color': paints.lineColor, 'line-width': paints.lineWidth},
    circle: {'circle-color': paints.pointColor, 'circle-opacity': 0,
      'circle-stroke-color': paints.pointStrokeColor, 'circle-stroke-width': paints.pointStrokeWidth,
      'circle-radius': markerRingRadiusPixels}
  };
}

// Returns the paint for the river line highlight: red color, width = rivers width + 5 (2 * 2.5 outline on both sides).
// Rivers width: ['interpolate', ['linear'], ['zoom'], 7, 0.6, 13, 3, 18, 12]
// Highlight width: +5 at each stop = 7, 5.6; 13, 8; 18, 17
function riverLineHighlightPaint() {
  const paints = statePaints.highlighted;
  return {
    'line-color': paints.lineColor,
    'line-width': ['interpolate', ['linear'], ['zoom'], 7, 5.6, 13, 8, 18, 17]
  };
}

// Finds the layer ID of the first layer in the labels group
function labelsGroupFirstLayerId(layers) {
  for (const layer of layers) {
    if (layer.metadata?.[drawingGroupKey] === 'labels') return layer.id;
  }
  return null;
}

// Builds a zoom-independent ring filter that matches one marker band for the selected owner.
function markerRingFilter(selectionFilter) {
  return ['all', point, selectionFilter];
}

function markerHighlightLayer(paints) {
  return inDrawingGroup('selected-markers', {
    id: 'entity-highlight-selected-marker',
    type: 'circle',
    source: placesSource,
    filter: markerRingFilter(NONE_FILTER),
    paint: paints.circle
  });
}

/**
 * Installs entity highlight layers on the map.
 * Layers are created once with a match-nothing filter.
 * @param {Object} map - MapLibre map instance
 * @returns {{show: function(string): void, clear: function(): void}}
 * @throws {Error} if 'places' source is missing (call installPlaces first)
 */
export function installEntityHighlight(map) {
  const paints = highlightedPaint();

  // Verify 'places' source exists (created by installPlaces)
  if (!map.getSource(placesSource)) {
    throw new Error(`installEntityHighlight: required source '${placesSource}' not found. Call installPlaces(map, ...) first.`);
  }

  // Build and add all highlight layers
  const basemapLayers = HIGHLIGHT_LAYERS.map(def => {
    let paint;
    if (def.id === 'entity-highlight-river-line') {
      paint = riverLineHighlightPaint();
    } else if (def.type === 'fill') {
      paint = paints.fill;
    } else if (def.type === 'line') {
      paint = paints.line;
    } else {
      paint = paints.circle;
    }
    const group = def.drawingGroup || 'entity-highlight';
    return inDrawingGroup(group, {
      id: def.id,
      type: def.type,
      source: def.source,
      ...(def.sourceLayer === undefined ? {} : {'source-layer': def.sourceLayer}),
      minzoom: 7,
      filter: ['all', def.geometry, NONE_FILTER],
      paint
    });
  });
  const markerLayer = markerHighlightLayer(paints);

  // Basemap highlights stay below labels; marker rings go after icons so the selected marker remains visible.
  const beforeLayerId = labelsGroupFirstLayerId(map.getStyle().layers);
  for (const layer of basemapLayers) {
    map.addLayer(layer, beforeLayerId);
  }
  map.addLayer(markerLayer);

  function applyFilter(filterForLayer, markerSelectionFilter) {
    for (const def of HIGHLIGHT_LAYERS) {
      map.setFilter(def.id, ['all', def.geometry, filterForLayer(def)]);
    }
    map.setFilter(markerLayer.id, markerRingFilter(markerSelectionFilter));
  }

  let currentEntityId = null;

  function show(entityId) {
    if (currentEntityId === entityId) return;
    applyFilter(def => def.select(entityId), newlyActiveIdsFilter(entityId));
    currentEntityId = entityId;
  }

  function clear() {
    if (currentEntityId === null) return;
    applyFilter(() => NONE_FILTER, NONE_FILTER);
    currentEntityId = null;
  }

  return {show, clear};
}
