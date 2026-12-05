// Highlight a selected canonical entity (river, lake, park, building, POI marker, etc.) on the basemap.
// Uses the Highlighted colours from overlay.js (red outline over 15% fill).
// Areas in surface and green_areas get both fill and outline line; waterway lines get line layer.
// Buildings get fill and outline; POI markers get a circle layer with the same radius as overlay markers.
// Layers are added once with a match-nothing filter; show(entityId) / clear() call map.setFilter on them.
// installEntityHighlight must be called after installPlaces (which creates the 'places' source).

import {inDrawingGroup, drawingGroupKey} from './drawing-order.js';
import {statePaints, pointRadiusPixels} from './overlay.js';

// Highlight layer definitions include a 'circle' layer for POI markers.
// The circle radius comes from pointRadiusPixels in overlay.js (exported), set in highlightedPaint().

const basemapSource = 'basemap';
const placesSource = 'places';
const polygon = ['==', ['geometry-type'], 'Polygon'];
const line = ['==', ['geometry-type'], 'LineString'];
const point = ['==', ['geometry-type'], 'Point'];

// Filter that matches either the entity's own entityId or its riverEntityId (for water areas belonging to a river)
function entityFilter(entityId) {
  return ['any', ['==', ['get', 'entityId'], entityId], ['==', ['get', 'riverEntityId'], entityId]];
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
  {id: 'entity-highlight-surface-line', source: basemapSource, sourceLayer: 'surface',
    type: 'line', geometry: line, select: entityFilter},
  {id: 'entity-highlight-green-areas-fill', source: basemapSource, sourceLayer: 'green_areas',
    type: 'fill', geometry: polygon, select: entityFilter},
  {id: 'entity-highlight-green-areas-outline', source: basemapSource, sourceLayer: 'green_areas',
    type: 'line', geometry: polygon, select: entityFilter},
  // Buildings tile layer: kind=building polygons
  {id: 'entity-highlight-buildings-fill', source: basemapSource, sourceLayer: 'buildings',
    type: 'fill', geometry: polygon, select: entityFilter},
  {id: 'entity-highlight-buildings-outline', source: basemapSource, sourceLayer: 'buildings',
    type: 'line', geometry: polygon, select: entityFilter},
  // POI markers from the places GeoJSON source: point geometry
  {id: 'entity-highlight-places-marker', source: placesSource, sourceLayer: undefined,
    type: 'circle', geometry: point, select: activeIdsFilter}
];

// Returns the paint properties for the Highlighted state from overlay.js
function highlightedPaint() {
  const paints = statePaints.highlighted;
  return {
    fill: {'fill-color': paints.fillColor, 'fill-opacity': paints.fillOpacity},
    line: {'line-color': paints.lineColor, 'line-width': paints.lineWidth},
    circle: {'circle-color': paints.pointColor, 'circle-opacity': paints.pointOpacity,
      'circle-stroke-color': paints.pointStrokeColor, 'circle-stroke-width': paints.pointStrokeWidth,
      'circle-radius': pointRadiusPixels}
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
 * @throws {Error} if 'places' source is missing (call installPlaces first)
 */
export function installEntityHighlight(map) {
  const paints = highlightedPaint();

  // Verify 'places' source exists (created by installPlaces)
  if (!map.getSource(placesSource)) {
    throw new Error(`installEntityHighlight: required source '${placesSource}' not found. Call installPlaces(map, ...) first.`);
  }

  // Build and add all highlight layers
  const layers = HIGHLIGHT_LAYERS.map(def => {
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

  // Insert all layers just before the labels group
  const beforeLayerId = labelsGroupFirstLayerId(map.getStyle().layers);
  for (const layer of layers) {
    map.addLayer(layer, beforeLayerId);
  }

  function applyFilter(filterForLayer) {
    for (const def of HIGHLIGHT_LAYERS) {
      map.setFilter(def.id, ['all', def.geometry, filterForLayer(def)]);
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
