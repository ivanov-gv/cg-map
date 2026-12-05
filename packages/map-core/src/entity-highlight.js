// Highlight a selected canonical entity (river, lake, park, building, POI marker, etc.) on the basemap.
// Uses the Highlighted colours from overlay.js (red outline over 15% fill).
// Areas in surface and green_areas get both fill and outline line. Buildings get fill and outline; streets get line.
// POI markers get a ring above their icon in every zoom band where that marker is visible.
// Layers are added once with a match-nothing filter; show(entityId) / clear() call map.setFilter on them.
// installEntityHighlight must be called after installPlaces (which creates the 'places' source).

import {inDrawingGroup, drawingGroupKey} from './drawing-order.js';
import {statePaints} from './overlay.js';

// Marker rings are created from the installed POI icon layers, so their visibility always matches their marker.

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

// Place markers carry their represented owners as an array in activeIds.
function activeIdsFilter(entityId) {
  return ['in', entityId, ['get', 'activeIds']];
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

// Finds the layer ID of the first layer in the labels group
function labelsGroupFirstLayerId(layers) {
  for (const layer of layers) {
    if (layer.metadata?.[drawingGroupKey] === 'labels') return layer.id;
  }
  return null;
}

// Builds a marker ring filter that preserves the icon's visibility band while selecting an active owner.
function markerRingFilter(iconFilter, selectionFilter) {
  return ['all', point, iconFilter, selectionFilter];
}

// Each marker ring keeps its icon filter and zoom bounds, so an unshown marker has no highlight.
function markerHighlightLayers(map, paints) {
  return map.getStyle().layers
    .filter(layer => layer.source === placesSource && layer.id.startsWith('place-icons-'))
    .map(iconLayer => {
      const iconFilter = iconLayer.filter;
      return {
        iconFilter,
        layer: inDrawingGroup('selected-markers', {
          id: `entity-highlight-${iconLayer.id}`,
          type: 'circle',
          source: placesSource,
          minzoom: iconLayer.minzoom,
          ...(iconLayer.maxzoom === undefined ? {} : {maxzoom: iconLayer.maxzoom}),
          filter: markerRingFilter(iconFilter, NONE_FILTER),
          paint: paints.circle
        })
      };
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
    const paint = def.type === 'fill' ? paints.fill : (def.type === 'line' ? paints.line : paints.circle);
    return inDrawingGroup('entity-highlight', {
      id: def.id,
      type: def.type,
      source: def.source,
      ...(def.sourceLayer === undefined ? {} : {'source-layer': def.sourceLayer}),
      minzoom: 7,
      filter: ['all', def.geometry, NONE_FILTER],
      paint
    });
  });
  const markerLayers = markerHighlightLayers(map, paints);

  // Basemap highlights stay below labels; marker rings go after icons so the selected marker remains visible.
  const beforeLayerId = labelsGroupFirstLayerId(map.getStyle().layers);
  for (const layer of basemapLayers) {
    map.addLayer(layer, beforeLayerId);
  }
  for (const {layer} of markerLayers) map.addLayer(layer);

  function applyFilter(filterForLayer) {
    for (const def of HIGHLIGHT_LAYERS) {
      map.setFilter(def.id, ['all', def.geometry, filterForLayer(def)]);
    }
    for (const {layer, iconFilter} of markerLayers) {
      map.setFilter(layer.id, markerRingFilter(iconFilter, filterForLayer({select: activeIdsFilter})));
    }
  }

  let currentEntityId = null;

  function show(entityId) {
    if (currentEntityId === entityId) return;
    applyFilter(def => def.select(entityId));
    currentEntityId = entityId;
  }

  function clear() {
    if (currentEntityId === null) return;
    applyFilter(() => NONE_FILTER);
    currentEntityId = null;
  }

  return {show, clear};
}
