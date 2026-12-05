// Highlight a selected canonical entity (river, lake, park, building, bridge, POI marker, etc.) on the basemap.
// Uses the Highlighted colours from overlay.js (red outline over 15% fill).
// Areas in surface and green_areas, buildings and bridges get fill and outline; streets get line.
// POI markers get one ring above their icon at every zoom, including when the icon is hidden.
// Layers are added once with a match-nothing filter; show(entityId) / clear() call map.setFilter on them.
// installEntityHighlight must be called after installPlaces (which creates the 'places' source).

import {inDrawingGroup, drawingGroupKey} from './drawing-order.js';
import {statePaints} from './overlay.js';
import {riversLineWidthStops} from './map-style.js';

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

// A selected street owns road parts through streetEntityId; bridge parts link through bridgeEntityId.
function roadFilter(entityId) {
  return ['any',
    ['==', ['get', 'streetEntityId'], entityId],
    ['==', ['get', 'entityId'], entityId],
    ['==', ['get', 'bridgeEntityId'], entityId]];
}

// Railway parts own themselves or link to the bridge deck that carries them.
function railwayFilter(entityId) {
  return ['any',
    ['==', ['get', 'entityId'], entityId],
    ['==', ['get', 'bridgeEntityId'], entityId]];
}

// Each place owner first appears in one marker band, avoiding duplicate rings on later bands.
function newlyActiveIdsFilter(entityId) {
  return ['in', entityId, ['get', 'newlyActiveIds']];
}

// Match-nothing filter used on install and after clear
const NONE_FILTER = ['==', ['get', 'entityId'], ''];

// Builds a line-width interpolate expression from base stops, adding a constant to each width value.
// MapLibre only allows zoom inside a top-level interpolate, so we add per stop, not ['+', interpolate, n].
function deriveCasingWidth(baseStops, extraWidth) {
  const stops = [...baseStops];
  for (let i = 1; i < stops.length; i += 2) {
    stops[i] = stops[i] + extraWidth;
  }
  return ['interpolate', ['linear'], ['zoom'], ...stops];
}

// Highlight paint for the river line casing: red color, width = rivers width + 2 * highlight outline width.
function riverLineHighlightPaint() {
  const paints = statePaints.highlighted;
  return {
    'line-color': paints.lineColor,
    'line-width': deriveCasingWidth(riversLineWidthStops, 2 * paints.lineWidth)
  };
}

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

// Finds the layer ID of the first layer in the given drawing group
function firstLayerIdInGroup(layers, group) {
  for (const layer of layers) {
    if (layer.metadata?.[drawingGroupKey] === group) return layer.id;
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

// Highlight layer definitions with all properties needed for generic creation and positioning.
// Each entry has: id, source, sourceLayer, type, geometry, select, paint (function), drawingGroup.
// The layer is inserted before the first layer of its drawingGroup.
const HIGHLIGHT_LAYERS = [
  {id: 'entity-highlight-surface-fill', source: basemapSource, sourceLayer: 'surface',
    type: 'fill', geometry: polygon, select: entityFilter,
    paint: () => highlightedPaint().fill, drawingGroup: 'entity-highlight'},
  {id: 'entity-highlight-surface-outline', source: basemapSource, sourceLayer: 'surface',
    type: 'line', geometry: polygon, select: entityFilter,
    paint: () => highlightedPaint().line, drawingGroup: 'entity-highlight'},
  {id: 'entity-highlight-green-areas-fill', source: basemapSource, sourceLayer: 'green_areas',
    type: 'fill', geometry: polygon, select: entityFilter,
    paint: () => highlightedPaint().fill, drawingGroup: 'entity-highlight'},
  {id: 'entity-highlight-green-areas-outline', source: basemapSource, sourceLayer: 'green_areas',
    type: 'line', geometry: polygon, select: entityFilter,
    paint: () => highlightedPaint().line, drawingGroup: 'entity-highlight'},
  // Buildings tile layer: kind=building polygons
  {id: 'entity-highlight-buildings-fill', source: basemapSource, sourceLayer: 'buildings',
    type: 'fill', geometry: polygon, select: entityFilter,
    paint: () => highlightedPaint().fill, drawingGroup: 'entity-highlight'},
  {id: 'entity-highlight-buildings-outline', source: basemapSource, sourceLayer: 'buildings',
    type: 'line', geometry: polygon, select: entityFilter,
    paint: () => highlightedPaint().line, drawingGroup: 'entity-highlight'},
  // Bridge deck tile layer: kind=bridge polygons
  {id: 'entity-highlight-bridges-fill', source: basemapSource, sourceLayer: 'bridges',
    type: 'fill', geometry: polygon, select: entityFilter,
    paint: () => highlightedPaint().fill, drawingGroup: 'entity-highlight'},
  {id: 'entity-highlight-bridges-outline', source: basemapSource, sourceLayer: 'bridges',
    type: 'line', geometry: polygon, select: entityFilter,
    paint: () => highlightedPaint().line, drawingGroup: 'entity-highlight'},
  // Selected river line (waterway) from surface source-layer, drawn as a casing below water fill.
  // Width derived from rivers line width + 2 * highlight outline width (5px total).
  // drawingGroup: 'water' so its metadata matches where it's drawn; inserted before first 'water' layer.
  {id: 'entity-highlight-river-line', source: basemapSource, sourceLayer: 'surface',
    type: 'line', geometry: line, select: entityFilter,
    paint: riverLineHighlightPaint, drawingGroup: 'water'},
  {id: 'entity-highlight-roads', source: basemapSource, sourceLayer: 'roads',
    type: 'line', geometry: line, select: roadFilter,
    paint: () => highlightedPaint().line, drawingGroup: 'entity-highlight'},
  {id: 'entity-highlight-railways', source: basemapSource, sourceLayer: 'railways',
    type: 'line', geometry: line, select: railwayFilter,
    paint: () => highlightedPaint().line, drawingGroup: 'entity-highlight'}
];

/**
 * Installs entity highlight layers on the map.
 * Layers are created once with a match-nothing filter.
 * @param {Object} map - MapLibre map instance
 * @returns {{show: function(string): void, clear: function(): void}}
 * @throws {Error} if 'places' source is missing (call installPlaces first)
 */
export function installEntityHighlight(map) {
  // Verify 'places' source exists (created by installPlaces)
  if (!map.getSource(placesSource)) {
    throw new Error(`installEntityHighlight: required source '${placesSource}' not found. Call installPlaces(map, ...) first.`);
  }

  const styleLayers = map.getStyle().layers;

  // Build all highlight layers with their paint
  const basemapLayers = HIGHLIGHT_LAYERS.map(def => {
    const paint = def.paint();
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
  const markerLayer = markerHighlightLayer(highlightedPaint());

  // Insert each layer before the first layer of its target group.
  // Most highlight layers (entity-highlight group) go before labels.
  // The river line highlight (water group) goes before water.
  const insertBeforeGroup = {
    'entity-highlight': 'labels',
    'water': 'water'
  };
  for (const layer of basemapLayers) {
    const def = HIGHLIGHT_LAYERS.find(d => d.id === layer.id);
    const group = def.drawingGroup || 'entity-highlight';
    const targetGroup = insertBeforeGroup[group] || 'labels';
    const beforeId = firstLayerIdInGroup(styleLayers, targetGroup);
    map.addLayer(layer, beforeId);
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
