import {CANONICAL_TILE_PROPERTY_FIELDS} from './canonical-tile-layers.mjs';

export const ARCHIVE_NAME = 'Kompas Montenegro vector PoC';
export const MAX_TILE_ZOOM = 17;
export const MAX_GENERATED_ZOOM = 16;

const CONTOUR_FULL_DETAIL_ZOOM = 14;
const MINOR_SUMMIT_ZOOM = 13;
const PATH_DETAIL_ZOOM = 14;
const ROAD_LOCAL_ZOOM = 11;
const ROAD_MINOR_ZOOM = 9;
const SETTLEMENT_OTHER_ZOOM = 13;
const CANONICAL_SETTLEMENT_ZOOMS = {capital: 5, city: 5, town: 8, village: 11};
// Lake labels begin before map-core renders them at zoom 10, while buildings and ponds remain detail-only.
const STILL_WATER_LABEL_ZOOM = 9;
const STILL_WATER_LABEL_KINDS = new Set(['lake', 'reservoir', 'water', 'basin']);

const LOW_ZOOM_ROAD_KINDS = [
  'motorway', 'trunk', 'primary', 'secondary',
  'motorway_link', 'trunk_link', 'primary_link'
];
const MID_ZOOM_EXCLUDED_ROAD_KINDS = new Set([
  'residential', 'service', 'footway', 'path', 'steps', 'track', 'pedestrian', 'living_street'
]);
const PATH_KINDS = new Set(['footway', 'pedestrian', 'path', 'track', 'cycleway', 'steps']);

// Keep low-zoom roads readable while holding walking routes back until detail zooms.
function keepRoad(tags, zoom) {
  if (zoom < ROAD_MINOR_ZOOM) return LOW_ZOOM_ROAD_KINDS.includes(tags.kind);
  if (zoom < ROAD_LOCAL_ZOOM) return !MID_ZOOM_EXCLUDED_ROAD_KINDS.has(tags.kind);
  if (zoom < PATH_DETAIL_ZOOM) return !PATH_KINDS.has(tags.kind);
  return true;
}

function canonicalSettlementZoom(tags) {
  return CANONICAL_SETTLEMENT_ZOOMS[tags.place] ?? SETTLEMENT_OTHER_ZOOM;
}

function keepCanonicalRelief(tags, zoom) {
  if (tags.kind === 'contour') return zoom >= CONTOUR_FULL_DETAIL_ZOOM;
  if (tags.kind === 'summit') return zoom >= MINOR_SUMMIT_ZOOM || Boolean(tags.name);
  return false;
}

function keepCanonicalLabelPoint(tags, zoom) {
  return zoom >= 13 || STILL_WATER_LABEL_KINDS.has(tags.kind);
}

export const CANONICAL_TILE_LAYERS = [
  {name: 'administrative', minZoom: 0, fields: CANONICAL_TILE_PROPERTY_FIELDS.administrative},
  {name: 'surface', minZoom: 0, fields: CANONICAL_TILE_PROPERTY_FIELDS.surface},
  {name: 'green_areas', minZoom: 0, fields: CANONICAL_TILE_PROPERTY_FIELDS.green_areas},
  {
    name: 'settlements',
    minZoom: Math.min(...Object.values(CANONICAL_SETTLEMENT_ZOOMS), SETTLEMENT_OTHER_ZOOM),
    fields: CANONICAL_TILE_PROPERTY_FIELDS.settlements,
    keep: (tags, zoom) => zoom >= canonicalSettlementZoom(tags)
  },
  {name: 'buildings', minZoom: 13, fields: CANONICAL_TILE_PROPERTY_FIELDS.buildings},
  {
    name: 'roads',
    minZoom: 0,
    fields: CANONICAL_TILE_PROPERTY_FIELDS.roads,
    keep: keepRoad
  },
  {
    name: 'relief',
    minZoom: 9,
    fields: CANONICAL_TILE_PROPERTY_FIELDS.relief,
    keep: keepCanonicalRelief
  },
  {name: 'canyon_rims', minZoom: 13, fields: CANONICAL_TILE_PROPERTY_FIELDS.canyon_rims},
  {name: 'bridges', minZoom: 12, fields: CANONICAL_TILE_PROPERTY_FIELDS.bridges},
  {name: 'railways', minZoom: 12, fields: CANONICAL_TILE_PROPERTY_FIELDS.railways},
  {name: 'places', minZoom: 12, fields: CANONICAL_TILE_PROPERTY_FIELDS.places},
  {name: 'transport_stops', minZoom: 12, fields: CANONICAL_TILE_PROPERTY_FIELDS.transport_stops},
  {
    name: 'label_points',
    minZoom: STILL_WATER_LABEL_ZOOM,
    fields: CANONICAL_TILE_PROPERTY_FIELDS.label_points,
    keep: keepCanonicalLabelPoint
  },
  {name: 'label_lines', minZoom: 13, fields: CANONICAL_TILE_PROPERTY_FIELDS.label_lines}
];

// TileJSON describes every field as a string; the canonical property table is authoritative.
export function canonicalTileLayerMetadata() {
  return {
    name: ARCHIVE_NAME,
    vector_layers: CANONICAL_TILE_LAYERS.map(layer => ({
      id: layer.name,
      fields: Object.fromEntries(layer.fields.map(field => [field, ''])),
      minzoom: layer.minZoom,
      maxzoom: MAX_TILE_ZOOM
    }))
  };
}
