import {isDeepStrictEqual} from 'node:util';
import {
  CANONICAL_GEOJSON_FILES,
  CANONICAL_POI_ROLE_FIELDS,
  requireCanonicalDocuments
} from './canonical-tile-layers.mjs';

const CONTACT_FIELDS = Object.freeze([
  'phone', 'website', 'email', 'opening_hours', 'wheelchair', 'level', 'cuisine', 'wikidata', 'wikipedia'
]);

const FACT_FIELDS_BY_FILE = Object.freeze({
  'administrative.geojson': ['name', 'name:en', 'ISO3166-2', 'population'],
  'surface.geojson': [
    'name', 'name:en', 'name:sr-Latn', 'intermittent', 'tunnel',
    'addr:housenumber', ...CANONICAL_POI_ROLE_FIELDS, ...CONTACT_FIELDS
  ],
  'green-areas.geojson': [
    'name', 'name:en', 'name:sr-Latn', 'destination', ...CANONICAL_POI_ROLE_FIELDS, ...CONTACT_FIELDS
  ],
  'settlements.geojson': ['name', 'name:en', 'place', 'population'],
  'buildings.geojson': [
    'name', 'name:en', 'name:sr-Latn', 'building', 'building:levels', 'building:material', 'start_date',
    'roof:levels', 'entrance', 'labelBearing', 'ref', 'door', 'opens_onto',
    'addr:housenumber', 'addr:city', 'addr:postcode', 'addr:flats', 'addr:floor',
    ...CANONICAL_POI_ROLE_FIELDS, ...CONTACT_FIELDS
  ],
  'roads.geojson': [
    'bridge', 'tunnel', 'layer', 'oneway', 'access', 'motor_vehicle', 'foot', 'bicycle', 'maxspeed',
    'surface', 'lit', 'sac_scale', 'smoothness', 'ref', 'pathClass', 'level', 'crossing', 'traffic_signals',
    'junctionKind', 'restriction'
  ],
  'relief.geojson': [
    'name', 'name:en', 'name:sr-Latn', 'natural', 'ele', 'elevation', 'addr:housenumber',
    ...CANONICAL_POI_ROLE_FIELDS, ...CONTACT_FIELDS
  ],
  'canyon-rims.geojson': ['name', 'name:en', 'bank', 'height', 'width'],
  'bridges.geojson': ['name', 'name:en'],
  'railways.geojson': ['name', 'ref', 'gauge'],
  'places.geojson': [
    'name', 'name:en', 'name:sr-Latn', 'addr:housenumber', ...CANONICAL_POI_ROLE_FIELDS, ...CONTACT_FIELDS
  ],
  'transport-stops.geojson': ['name', 'name:en']
});

const STREET_FACT_FIELDS = Object.freeze(['name', 'name:en']);

const LINK_FIELDS = Object.freeze([
  'streetEntityId', 'addr:streetEntityId', 'buildingEntityId', 'settlementEntityId', 'greenAreaEntityId',
  'riverEntityId', 'startNode', 'endNode', 'viaNodes', 'viaWays', 'from', 'to'
]);

const TRANSIT_RUNTIME_FIELDS = Object.freeze({
  lines: ['entityId', 'number', 'name', 'network', 'colour'],
  directions: ['entityId', 'lineEntityId', 'headsign', 'fromMunicipality', 'toMunicipality'],
  variants: ['entityId', 'directionEntityId', 'stops'],
  timingProfiles: ['entityId', 'variantEntityId', 'offsets']
});

function selectedProperties(properties, fields) {
  const selected = {};
  for (const field of fields) {
    const value = properties[field];
    if (value === undefined || value === null || value === '') continue;
    selected[field] = value;
  }
  return selected;
}

// Projects only owner facts and ID links, leaving geometry and lineage in their source documents.
function entityRecord(filename, feature) {
  const properties = feature.properties;
  if (typeof properties.entityId !== 'string' || properties.entityId.length === 0) {
    throw new Error(`${filename} feature has no stable entityId`);
  }
  if (properties.kind !== undefined && (typeof properties.kind !== 'string' || properties.kind.length === 0)) {
    throw new Error(`${filename} ${properties.entityId} feature has an invalid owner kind`);
  }

  const factFields = filename === 'roads.geojson' && properties.kind === 'street'
    ? STREET_FACT_FIELDS
    : FACT_FIELDS_BY_FILE[filename];
  const entity = {
    entityId: properties.entityId,
    owner: filename,
    facts: selectedProperties(properties, factFields),
    links: selectedProperties(properties, LINK_FIELDS)
  };
  if (properties.kind !== undefined) entity.kind = properties.kind;
  return entity;
}

// Multipart owner geometry may repeat an entity only when its projected facts and links agree.
function addEntity(entitiesById, entity) {
  const previousEntity = entitiesById.get(entity.entityId);
  if (!previousEntity) {
    entitiesById.set(entity.entityId, entity);
    return;
  }

  if (previousEntity.owner !== entity.owner) {
    throw new Error(`Canonical entity ${entity.entityId} has multiple owner documents`);
  }
  if (!isDeepStrictEqual(previousEntity, entity)) {
    throw new Error(`Canonical entity ${entity.entityId} has conflicting owner facts or links`);
  }
}

// Route references and turn points are runtime facts; source membership and sample provenance are not.
function projectTransitRoutes(document) {
  const projectedRoutes = {version: document.version};
  for (const [collection, fields] of Object.entries(TRANSIT_RUNTIME_FIELDS)) {
    projectedRoutes[collection] = document[collection].map(record => selectedProperties(record, fields));
  }
  return projectedRoutes;
}

// Compiles owner facts and ID links for cards without bundling editable geometry or lineage provenance.
export function compileCanonicalAppData(documents) {
  requireCanonicalDocuments(documents);
  const entitiesById = new Map();

  for (const filename of CANONICAL_GEOJSON_FILES) {
    const document = documents.get(filename);
    for (const feature of document.features) {
      addEntity(entitiesById, entityRecord(filename, feature));
    }
  }

  const entities = [...entitiesById.values()].sort((first, second) => {
    if (first.entityId < second.entityId) return -1;
    if (first.entityId > second.entityId) return 1;
    return 0;
  });
  const transitRoutes = projectTransitRoutes(documents.get('transit-routes.json'));
  return {entities, transitRoutes};
}