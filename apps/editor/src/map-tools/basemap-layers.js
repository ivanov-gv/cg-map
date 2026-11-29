// Which archive source layers carry each editable source file. These names are the data-owned tile layer contract
// (data/tools/tile-layers.mjs); the Editor keeps no copy of map-core's paint, layout, filters or zoom ranges. It finds
// the actual style layers on the map at runtime, so a style change cannot leave an edit without its public look.
// A file absent from this table has no public vector layer: its inspection layer draws it while it is being edited.
import {isValidCoordinate} from '../geometry/geometry-validation.js';
import {
  frameKinds,
  greenAreaKinds,
  surfaceGeometryRole,
  waterAreaKinds,
  waterLineKindsWithoutPerKindRules
} from '../layers/shared/surface-edits.js';

const surfaceFile = 'surface.geojson';
const labelFrameKinds = frameKinds.filter(kind => kind !== 'sea');
const sourceLayersByFile = {
  'bridges.geojson': ['bridges'],
  'buildings.geojson': ['buildings'],
  'canyon-rims.geojson': ['canyon_rims'],
  'contours.geojson': ['contours'],
  // The country and its neighbours reach the tiles through the land layer, not a separate one.
  'context-countries.geojson': ['land'],
  'land.geojson': ['land', 'green_area_labels'],
  // Version 5 keeps contours and summits in one file; each kind still draws through its own published source layer.
  'relief.geojson': ['contours', 'summits'],
  'protected-areas.geojson': ['protected_areas', 'green_area_labels'],
  'railways.geojson': ['railways'],
  'roads.geojson': ['roads'],
  'slopes.geojson': ['slopes'],
  [surfaceFile]: [
    'land', 'green_area_labels', 'surface_labels', 'protected_areas', 'shades', 'poi_labels', 'water'
  ],
  'summits.geojson': ['summits'],
  'water.geojson': ['water']
};

// One surface file feeds several source layers. The kind decides which public layer draws it, and only the selection
// code filters kinds by the active layer. The pinned core has no shades or settlement-label layer; keeping their source
// layer names in this table lets a core that publishes them draw the stored facts without another editor mapping.
function surfaceKindsBySourceLayer(rules) {
  const geometryKinds = Object.keys(rules?.layers?.[surfaceFile]?.geometriesForKinds ?? {});
  return {
    land: [...greenAreaKinds, 'context'],
    protected_areas: ['protected-area'],
    shades: ['shade'],
    // Municipalities are a stored frame polygon, not green land cover: the public water fill draws their outline.
    water: [...waterAreaKinds, ...geometryKinds, 'municipality', 'sea'],
    surface_labels: labelFrameKinds,
    poi_labels: ['lake']
  };
}

function surfaceKindsByPublishedLayer(rules) {
  const geometryKinds = Object.keys(rules?.layers?.[surfaceFile]?.geometriesForKinds ?? {});
  return {rivers: [...geometryKinds, ...waterLineKindsWithoutPerKindRules]};
}

const storedGeometryBySourceLayer = {
  green_area_labels: 'labelLine',
  surface_labels: 'labelPoint',
  poi_labels: 'iconPoint'
};

function layersForFiles(layers, files) {
  const layerIdsBySourceLayer = new Map();
  for (const layer of layers) {
    if (layer.source !== 'basemap' || !layer['source-layer']) continue;
    const layerIds = layerIdsBySourceLayer.get(layer['source-layer']) ?? [];
    layerIds.push(layer.id);
    layerIdsBySourceLayer.set(layer['source-layer'], layerIds);
  }
  return Object.fromEntries(
    Object.entries(files)
      .map(([filename, sourceLayers]) => [
        filename,
        sourceLayers.flatMap(sourceLayer => layerIdsBySourceLayer.get(sourceLayer) ?? [])
      ])
      .filter(([, layerIds]) => layerIds.length > 0)
  );
}

// Maps each source file to the IDs of the published style layers that draw it. EPSG3857-independent: the source
// layer name is the only link between a reviewed GeoJSON file and a map-core style layer.
export function basemapLayersFromStyle(layers) {
  return layersForFiles(layers, sourceLayersByFile);
}

// A version 5 bundle has no synthetic preview files: the real surface file reaches every public surface layer. Building
// numbers lost their own file too, so the published number layer draws the stored label point of the building itself.
export function previewLayersFromStyle(layers, bundleVersion) {
  const byFile = basemapLayersFromStyle(layers);
  if (bundleVersion < 5) {
    return Object.fromEntries(Object.entries(byFile).filter(([filename]) => filename !== surfaceFile));
  }
  for (const layer of layers) {
    if (layer.id !== 'building-numbers') continue;
    const filename = 'buildings.geojson';
    const layerIds = byFile[filename] ?? [];
    if (!layerIds.includes(layer.id)) byFile[filename] = [...layerIds, layer.id];
  }
  return byFile;
}

// A version 5 building number is stored on its building, not derived into a label file. The public number layer needs a
// Point at that stored label point; the outline layer needs only the building polygons, never the entrance points.
export function buildingPreviewFeatures(publishedLayer, features) {
  if (publishedLayer?.id !== 'building-numbers') {
    return features.filter(({properties}) => properties.kind === 'building');
  }
  return features.flatMap(feature => {
    const {kind, labelPoint, 'addr:housenumber': houseNumber} = feature.properties;
    if (kind !== 'building' || houseNumber === undefined || !isValidCoordinate(labelPoint)) return [];
    return [{...feature, geometry: {type: 'Point', coordinates: labelPoint}}];
  });
}

// A label is stored on the object, not derived into its own file. Give the public symbol layer that stored geometry, so
// a moved label point or line is drawn where the source says it is. Every other layer draws the object's own geometry.
export function surfacePreviewFeatures(publishedLayer, features, rules) {
  const sourceLayer = publishedLayer['source-layer'];
  const kindsByPublishedLayer = surfaceKindsByPublishedLayer(rules);
  const kindsBySourceLayer = surfaceKindsBySourceLayer(rules);
  const kinds = kindsByPublishedLayer[publishedLayer.id] ?? kindsBySourceLayer[sourceLayer];
  const geometryKinds = rules?.layers?.[surfaceFile]?.geometriesForKinds ?? {};
  const drawn = kinds
    ? features.filter(feature => {
        const {kind} = feature.properties;
        if (!kinds.includes(kind)) return false;
        if (!geometryKinds[kind]) return true;
        const role = surfaceGeometryRole(kind, feature.geometry, rules);
        if (publishedLayer.id === 'rivers') return role === 'line';
        if (sourceLayer === 'water') return role === 'area';
        return true;
      })
    : features;
  const field = storedGeometryBySourceLayer[sourceLayer];
  if (!field) return drawn;
  return drawn.flatMap(feature => {
    const coordinates = feature.properties[field];
    const isCompleteLine = field !== 'labelLine' || (Array.isArray(coordinates) && coordinates.length >= 2);
    if (!isCompleteLine || !coordinates) return [];
    return [{...feature, geometry: {type: field === 'labelLine' ? 'LineString' : 'Point', coordinates}}];
  });
}
