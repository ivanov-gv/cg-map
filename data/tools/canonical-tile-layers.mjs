import {isDeepStrictEqual} from 'node:util';
import geojsonvt from 'geojson-vt';

export const CANONICAL_GEOJSON_FILES = Object.freeze([
  'administrative.geojson',
  'surface.geojson',
  'green-areas.geojson',
  'settlements.geojson',
  'buildings.geojson',
  'roads.geojson',
  'relief.geojson',
  'canyon-rims.geojson',
  'bridges.geojson',
  'railways.geojson',
  'places.geojson',
  'transport-stops.geojson'
]);

export const CANONICAL_SOURCE_FILES = Object.freeze([
  ...CANONICAL_GEOJSON_FILES,
  'transit-routes.json'
]);

export const CANONICAL_TILE_LAYER_IDS = Object.freeze(
  CANONICAL_GEOJSON_FILES.map(filename => filename.slice(0, -'.geojson'.length).replaceAll('-', '_'))
);

export const CANONICAL_POI_ROLE_FIELDS = Object.freeze([
  'amenity', 'shop', 'tourism', 'historic', 'craft', 'office', 'healthcare', 'man_made', 'leisure'
]);

export const CANONICAL_TILE_PROPERTY_FIELDS = Object.freeze({
  administrative: ['entityId', 'kind', 'name', 'name:en', 'ISO3166-2', 'population', 'entityPart'],
  surface: [
    'entityId', 'kind', 'name', 'name:en', 'name:sr-Latn', 'intermittent', 'tunnel',
    ...CANONICAL_POI_ROLE_FIELDS, 'visibilityOverride', 'entityPart'
  ],
  green_areas: [
    'entityId', 'kind', 'name', 'name:en', 'name:sr-Latn', 'destination',
    ...CANONICAL_POI_ROLE_FIELDS, 'visibilityOverride', 'entityPart'
  ],
  settlements: ['entityId', 'kind', 'name', 'name:en', 'place', 'population', 'entityPart'],
  buildings: [
    'entityId', 'kind', 'name', 'name:en', 'name:sr-Latn', 'building', 'building:levels', 'building:material',
    'labelBearing', 'addr:housenumber', 'addr:city', 'addr:postcode', 'addr:flats', 'addr:floor',
    ...CANONICAL_POI_ROLE_FIELDS, 'visibilityOverride', 'entrance', 'entityPart'
  ],
  roads: [
    'entityId', 'kind', 'pathClass', 'bridge', 'tunnel', 'layer', 'oneway', 'lit', 'level', 'crossing',
    'traffic_signals', 'junctionKind', 'entrance', 'streetEntityId', 'name', 'name:en', 'entityPart'
  ],
  relief: [
    'entityId', 'kind', 'name', 'name:en', 'name:sr-Latn', 'elevation', 'ele',
    ...CANONICAL_POI_ROLE_FIELDS, 'visibilityOverride', 'entityPart'
  ],
  canyon_rims: ['entityId', 'kind', 'name', 'name:en', 'bank', 'height', 'width', 'entityPart'],
  bridges: ['entityId', 'kind', 'name', 'name:en', 'entityPart'],
  railways: ['entityId', 'kind', 'name', 'bridge', 'tunnel', 'layer', 'ref', 'gauge', 'entityPart'],
  places: [
    'entityId', 'kind', 'name', 'name:en', 'name:sr-Latn',
    'addr:housenumber', 'addr:city', 'addr:postcode', 'addr:flats', 'addr:floor',
    ...CANONICAL_POI_ROLE_FIELDS, 'visibilityOverride', 'entityPart'
  ],
  transport_stops: ['entityId', 'kind', 'name', 'name:en', 'entityPart'],
  label_points: [
    'entityId', 'kind', 'name', 'name:en', 'name:sr-Latn', 'labelBearing', 'visibilityOverride', 'addr:housenumber'
  ],
  label_lines: [
    'entityId', 'kind', 'name', 'name:en', 'name:sr-Latn', 'labelBearing', 'visibilityOverride', 'addr:housenumber'
  ],
  icon_points: [
    'entityId', 'kind', 'name', 'name:en', 'name:sr-Latn', 'labelBearing', 'visibilityOverride',
    ...CANONICAL_POI_ROLE_FIELDS
  ]
});

const PLACEMENT_FIELDS = Object.freeze([
  {
    property: 'labelPoint',
    layer: 'label_points',
    geometryType: 'Point',
    properties: CANONICAL_TILE_PROPERTY_FIELDS.label_points
  },
  {
    property: 'labelLine',
    layer: 'label_lines',
    geometryType: 'LineString',
    properties: CANONICAL_TILE_PROPERTY_FIELDS.label_lines
  },
  {
    property: 'iconPoint',
    layer: 'icon_points',
    geometryType: 'Point',
    properties: CANONICAL_TILE_PROPERTY_FIELDS.icon_points
  }
]);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Requires a complete, already-validated canonical document set without consulting repository defaults.
export function requireCanonicalDocuments(documents) {
  if (!(documents instanceof Map)) {
    throw new TypeError('Canonical documents must be supplied as a Map');
  }

  const missingFiles = CANONICAL_SOURCE_FILES.filter(filename => !documents.has(filename));
  if (missingFiles.length) {
    throw new Error(`Missing canonical document: ${missingFiles.join(', ')}`);
  }

  const unexpectedFiles = [...documents.keys()].filter(filename => !CANONICAL_SOURCE_FILES.includes(filename));
  if (unexpectedFiles.length) {
    throw new Error(`Unexpected canonical document: ${unexpectedFiles.join(', ')}`);
  }

  for (const filename of CANONICAL_GEOJSON_FILES) {
    const document = documents.get(filename);
    if (document?.type !== 'FeatureCollection' || !Array.isArray(document.features)) {
      throw new TypeError(`${filename} must be a GeoJSON FeatureCollection`);
    }

    for (const feature of document.features) {
      const hasFeatureShape = feature?.type === 'Feature' && isRecord(feature.properties) &&
        Object.hasOwn(feature, 'geometry');
      if (!hasFeatureShape) {
        throw new TypeError(`${filename} contains a malformed GeoJSON feature`);
      }
    }
  }

  const transitRoutes = documents.get('transit-routes.json');
  const routeCollections = ['lines', 'directions', 'variants', 'timingProfiles'];
  const hasTransitShape = isRecord(transitRoutes) &&
    routeCollections.every(collection => Array.isArray(transitRoutes[collection]));
  if (!hasTransitShape) {
    throw new TypeError('transit-routes.json must contain normalized route collections');
  }

  return documents;
}

function requireEntityId(properties, filename) {
  if (typeof properties.entityId !== 'string' || properties.entityId.length === 0) {
    throw new Error(`${filename} feature has no stable entityId`);
  }
  return properties.entityId;
}

function selectedProperties(properties, fields) {
  const selected = {};
  for (const field of fields) {
    const value = properties[field];
    if (value === undefined || value === null || value === '') continue;
    selected[field] = value;
  }
  return selected;
}

// Roads never match by text: only an explicit streetEntityId can supply a road's display names.
function streetNamesById(roads) {
  const streetNames = new Map();
  for (const feature of roads.features) {
    if (feature.properties.kind !== 'street') continue;
    const streetId = requireEntityId(feature.properties, 'roads.geojson');
    if (feature.geometry !== null) {
      throw new Error(`roads.geojson street ${streetId} must not have display geometry`);
    }

    const names = selectedProperties(feature.properties, ['name', 'name:en']);
    const previousNames = streetNames.get(streetId);
    if (previousNames && !isDeepStrictEqual(previousNames, names)) {
      throw new Error(`roads.geojson has conflicting street records for ${streetId}`);
    }
    streetNames.set(streetId, names);
  }
  return streetNames;
}

// Projects owner properties by allowlist and leaves each non-null source geometry unchanged.
function projectFeature(filename, layerId, feature, streetNames) {
  if (feature.geometry === null) return null;

  const entityId = requireEntityId(feature.properties, filename);
  const properties = selectedProperties(feature.properties, CANONICAL_TILE_PROPERTY_FIELDS[layerId]);
  if (layerId === 'roads' && feature.properties.streetEntityId) {
    const linkedStreetNames = streetNames.get(feature.properties.streetEntityId);
    if (!linkedStreetNames) {
      throw new Error(
        `roads.geojson road ${entityId} links to missing street ${feature.properties.streetEntityId}`
      );
    }
    Object.assign(properties, linkedStreetNames);
  }

  return {
    type: 'Feature',
    geometry: feature.geometry,
    properties
  };
}

// Invalid or absent saved placements fail or stay absent; no representative point is substituted.
function placementGeometry(placement, field, filename, entityId) {
  const isPoint = field.geometryType === 'Point';
  if (isPoint && Array.isArray(placement) && placement.length === 2 && placement.every(Number.isFinite)) {
    return {type: 'Point', coordinates: placement};
  }

  if (field.geometryType === 'LineString' && Array.isArray(placement) && placement.length >= 2) {
    const hasPositions = placement.every(position =>
      Array.isArray(position) && position.length === 2 && position.every(Number.isFinite)
    );
    if (hasPositions) return {type: 'LineString', coordinates: placement};
  }

  throw new Error(`${filename} ${entityId} has an invalid stored ${field.property} placement`);
}

// Reject disagreement between parts rather than choosing an arbitrary saved placement.
function addPlacement(placementsByEntityId, placementFeature, filename, field) {
  const entityId = placementFeature.properties.entityId;
  const previousPlacement = placementsByEntityId.get(entityId);
  if (previousPlacement && !isDeepStrictEqual(previousPlacement, placementFeature)) {
    throw new Error(`${filename} has conflicting ${field.property} placements for ${entityId}`);
  }
  placementsByEntityId.set(entityId, placementFeature);
}

// Split owner parts can repeat a placement; retain one identical placement per stable owner ID.
function projectStoredPlacements(documents) {
  const placements = new Map([
    ['label_points', new Map()],
    ['label_lines', new Map()],
    ['icon_points', new Map()]
  ]);

  for (const filename of CANONICAL_GEOJSON_FILES) {
    const document = documents.get(filename);
    for (const feature of document.features) {
      if (feature.geometry === null) continue;
      const entityId = requireEntityId(feature.properties, filename);
      for (const field of PLACEMENT_FIELDS) {
        const placement = feature.properties[field.property];
        if (placement === undefined || placement === null) continue;

        const placementFeature = {
          type: 'Feature',
          geometry: placementGeometry(placement, field, filename, entityId),
          properties: selectedProperties(feature.properties, field.properties)
        };
        addPlacement(placements.get(field.layer), placementFeature, filename, field);
      }
    }
  }

  return new Map([...placements].map(([layerId, featuresByEntityId]) => [
    layerId,
    {
      type: 'FeatureCollection',
      features: [...featuresByEntityId.values()]
    }
  ]));
}

// Projects stored owner geometries and explicit placements into tile-ready collections.
export function projectCanonicalTileLayers(documents) {
  requireCanonicalDocuments(documents);
  const streetNames = streetNamesById(documents.get('roads.geojson'));
  const layers = new Map();

  for (let index = 0; index < CANONICAL_GEOJSON_FILES.length; index++) {
    const filename = CANONICAL_GEOJSON_FILES[index];
    const layerId = CANONICAL_TILE_LAYER_IDS[index];
    const document = documents.get(filename);
    const features = document.features
      .map(feature => projectFeature(filename, layerId, feature, streetNames))
      .filter(Boolean);
    layers.set(layerId, {type: 'FeatureCollection', features});
  }

  for (const [layerId, collection] of projectStoredPlacements(documents)) {
    layers.set(layerId, collection);
  }
  return layers;
}

// Builds geojson-vt indexes; tile indexing applies clipping, simplification and quantization.
export function compileCanonicalTileLayers(documents, options = {}) {
  const indexOptions = {
    maxZoom: options.maxZoom ?? 17,
    indexMaxZoom: options.indexMaxZoom ?? 5,
    indexMaxPoints: options.indexMaxPoints ?? 50000,
    tolerance: options.tolerance ?? 2,
    extent: options.extent ?? 8192,
    buffer: options.buffer ?? 128,
    generateId: false
  };
  const sourceLayers = projectCanonicalTileLayers(documents);
  return new Map([...sourceLayers].map(([layerId, collection]) => [
    layerId,
    geojsonvt(collection, indexOptions)
  ]));
}
