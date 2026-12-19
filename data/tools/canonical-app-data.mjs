import {isDeepStrictEqual} from 'node:util';
import {
  CANONICAL_GEOJSON_FILES,
  CANONICAL_POI_ROLE_FIELDS,
  requireCanonicalDocuments
} from './canonical-tile-layers.mjs';

function hasPoiRole(properties) {
  return CANONICAL_POI_ROLE_FIELDS.some(field => field === 'highway'
    ? properties.highway === 'bus_stop'
    : Object.hasOwn(properties, field)
  );
}

// Stored positions are authoritative; only role-bearing place Points provide a geometry fallback.
function extractIconPoint(filename, feature) {
  const properties = feature.properties;
  const geometry = feature.geometry;

  if (properties.iconPoint !== undefined) {
    return {coordinates: properties.iconPoint, isStored: true};
  }

  const isPointPlace = filename === 'places.geojson' && geometry?.type === 'Point';
  if (isPointPlace && hasPoiRole(properties)) {
    return {coordinates: geometry.coordinates, isStored: false};
  }

  return undefined;
}

const CONTACT_FIELDS = Object.freeze([
  'phone', 'website', 'email', 'opening_hours', 'wheelchair', 'level', 'cuisine', 'wikidata', 'wikipedia'
]);

const DISPLAY_HINT_FIELDS = Object.freeze(['visibilityOverride']);
const CANONICAL_POI_FACT_FIELDS = CANONICAL_POI_ROLE_FIELDS.filter(field => field !== 'highway');

const FACT_FIELDS_BY_FILE = Object.freeze({
  'administrative.geojson': ['name', 'name:en', 'ISO3166-2', 'population'],
  'surface.geojson': [
    'name', 'name:en', 'name:sr-Latn', 'intermittent', 'tunnel',
    'addr:housenumber', ...CANONICAL_POI_FACT_FIELDS, ...DISPLAY_HINT_FIELDS, ...CONTACT_FIELDS
  ],
  'green-areas.geojson': [
    'name', 'name:en', 'name:sr-Latn', 'destination',
    ...CANONICAL_POI_FACT_FIELDS, ...DISPLAY_HINT_FIELDS, ...CONTACT_FIELDS
  ],
  'settlements.geojson': ['name', 'name:en', 'place', 'population', 'wikidata', 'capital', 'admin_level'],
  'buildings.geojson': [
    'name', 'name:en', 'name:sr-Latn', 'building', 'building:levels', 'building:material', 'start_date',
    'roof:levels', 'entrance', 'labelBearing', 'ref', 'door', 'opens_onto',
    'addr:housenumber', 'addr:city', 'addr:postcode', 'addr:flats', 'addr:floor',
    ...CANONICAL_POI_FACT_FIELDS, ...DISPLAY_HINT_FIELDS, ...CONTACT_FIELDS
  ],
  'roads.geojson': [
    'bridge', 'tunnel', 'layer', 'oneway', 'access', 'motor_vehicle', 'foot', 'bicycle', 'maxspeed',
    'surface', 'lit', 'sac_scale', 'smoothness', 'ref', 'pathClass', 'level', 'crossing', 'traffic_signals',
    'junctionKind', 'entrance', 'restriction'
  ],
  'relief.geojson': [
    'name', 'name:en', 'name:sr-Latn', 'ele', 'elevation', 'addr:housenumber',
    ...CANONICAL_POI_FACT_FIELDS, ...DISPLAY_HINT_FIELDS, ...CONTACT_FIELDS
  ],
  'canyon-rims.geojson': ['name', 'name:en', 'bank', 'height', 'width'],
  'bridges.geojson': ['name', 'name:en'],
  'railways.geojson': ['name', 'ref', 'gauge'],
  'places.geojson': [
    'name', 'name:en', 'name:sr-Latn', 'ref:epodgorica', 'addr:housenumber', 'addr:city', 'addr:postcode',
    'addr:flats', 'addr:floor',
    ...CANONICAL_POI_ROLE_FIELDS, ...DISPLAY_HINT_FIELDS, ...CONTACT_FIELDS
  ],
});

const STREET_FACT_FIELDS = Object.freeze(['name', 'name:en']);

const LINK_FIELDS = Object.freeze([
  'streetEntityId', 'addr:streetEntityId', 'buildingEntityId', 'settlementEntityId', 'greenAreaEntityId',
  'riverEntityId', 'bridgeEntityId', 'startNode', 'endNode', 'viaNodes', 'viaWays', 'from', 'to'
]);

const TRANSIT_RUNTIME_FIELDS = Object.freeze({
  lines: ['entityId', 'entityPart', 'number', 'name', 'network', 'colour'],
  directions: ['entityId', 'entityPart', 'lineEntityId', 'headsign'],
  variants: ['entityId', 'entityPart', 'directionEntityId', 'stops', 'path'],
  timingProfiles: ['entityId', 'entityPart', 'variantEntityId', 'offsets']
});

function selectedProperties(properties, fields, preserveEmptyFields = []) {
  const selected = {};
  for (const field of fields) {
    const value = properties[field];
    const isEmptyString = value === '';
    const shouldPreserveEmptyString = preserveEmptyFields.includes(field);
    if (value === undefined || value === null || (isEmptyString && !shouldPreserveEmptyString)) continue;
    selected[field] = value;
  }
  return selected;
}

// Projects owner facts and links, retaining source geometry only for repeated-part consistency checks.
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
    entityPart: properties.entityPart,
    geometry: feature.geometry,
    facts: selectedProperties(properties, factFields),
    links: selectedProperties(properties, LINK_FIELDS)
  };
  if (properties.kind !== undefined) entity.kind = properties.kind;

  const iconPoint = extractIconPoint(filename, feature);
  if (iconPoint !== undefined) {
    entity.iconPoint = iconPoint;
  }

  return entity;
}

function partContent(entity) {
  return {
    geometry: entity.geometry,
    facts: entity.facts,
    links: entity.links,
    iconPoint: entity.iconPoint
  };
}

// Multipart owner parts require explicit distinct keys; exact repeated parts are harmless duplicates.
function addEntity(entitiesById, entity) {
  const previousEntity = entitiesById.get(entity.entityId);
  if (!previousEntity) {
    entitiesById.set(entity.entityId, {
      owner: entity.owner,
      kind: entity.kind,
      partsByEntityPart: new Map([[entity.entityPart, partContent(entity)]])
    });
    return;
  }

  if (previousEntity.owner !== entity.owner) {
    throw new Error(`Canonical entity ${entity.entityId} has multiple owner documents`);
  }
  if (previousEntity.kind !== entity.kind) {
    throw new Error(`Canonical entity ${entity.entityId} has conflicting owner kinds`);
  }

  const hasValidPartKeys = Number.isSafeInteger(entity.entityPart) && entity.entityPart >= 0 &&
    [...previousEntity.partsByEntityPart.keys()].every(entityPart =>
      Number.isSafeInteger(entityPart) && entityPart >= 0
    );
  if (!hasValidPartKeys) {
    throw new Error(`Canonical entity ${entity.entityId} repeats without distinct entityPart values`);
  }

  const content = partContent(entity);
  if (previousEntity.partsByEntityPart.has(entity.entityPart)) {
    const previousContent = previousEntity.partsByEntityPart.get(entity.entityPart);
    if (!isDeepStrictEqual(previousContent, content)) {
      throw new Error(
        `Canonical entity ${entity.entityId} part ${entity.entityPart} has conflicting facts, links, geometry or iconPoint`
      );
    }
    return;
  }

  previousEntity.partsByEntityPart.set(entity.entityPart, content);
}

// Facts shared by all geometry parts belong once on the owner record.
function commonProperties(parts, property) {
  const common = {};
  const [firstPart, ...otherParts] = parts;

  for (const [field, value] of Object.entries(firstPart[property])) {
    const isShared = otherParts.every(part =>
      Object.hasOwn(part[property], field) && isDeepStrictEqual(part[property][field], value)
    );
    if (isShared) common[field] = value;
  }
  return common;
}

function partProperties(properties, sharedProperties) {
  const specific = {};
  for (const [field, value] of Object.entries(properties)) {
    if (!Object.hasOwn(sharedProperties, field)) specific[field] = value;
  }
  return specific;
}

function catalogEntity(entityId, ownerRecord) {
  const parts = [...ownerRecord.partsByEntityPart.entries()]
    .sort(([firstPart], [secondPart]) => firstPart - secondPart)
    .map(([entityPart, content]) => ({entityPart, ...content}));
  const facts = commonProperties(parts, 'facts');
  const links = commonProperties(parts, 'links');
  const entity = {entityId, owner: ownerRecord.owner, facts, links};
  if (ownerRecord.kind !== undefined) entity.kind = ownerRecord.kind;

  // Keep one owner-level position; stored values take priority over Point geometry across parts.
  const storedIconPoints = [];
  const pointOwnerPositions = [];
  for (const part of parts) {
    const iconPoint = part.iconPoint;
    if (iconPoint === undefined) continue;

    const positions = iconPoint.isStored ? storedIconPoints : pointOwnerPositions;
    const hasSamePosition = positions.some(position => isDeepStrictEqual(position, iconPoint.coordinates));
    if (!hasSamePosition) positions.push(iconPoint.coordinates);
  }

  const hasStoredIconPoint = storedIconPoints.length > 0;
  const iconPoints = hasStoredIconPoint ? storedIconPoints : pointOwnerPositions;
  if (iconPoints.length > 1) {
    const positionSource = hasStoredIconPoint ? 'stored iconPoint values' : 'Point geometries';
    throw new Error(`Canonical entity ${entityId} has conflicting ${positionSource}`);
  }
  if (iconPoints.length === 1) entity.iconPoint = iconPoints[0];

  const hasNumberedPart = parts.some(part => part.entityPart !== undefined);
  if (hasNumberedPart) {
    entity.parts = Object.fromEntries(parts.map(part => [part.entityPart, {
      facts: partProperties(part.facts, facts),
      links: partProperties(part.links, links)
    }]));
  }
  return entity;
}

// Route references and turn points are runtime facts; source membership and sample provenance are not.
function projectTransitRoutes(document) {
  const projectedRoutes = {version: document.version};
  for (const [collection, fields] of Object.entries(TRANSIT_RUNTIME_FIELDS)) {
    const preserveEmptyFields = collection === 'directions' ? ['headsign'] : [];
    projectedRoutes[collection] = document[collection].map(record =>
      selectedProperties(record, fields, preserveEmptyFields)
    );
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

  const entities = [...entitiesById.entries()].sort(([firstId], [secondId]) => {
    if (firstId < secondId) return -1;
    if (firstId > secondId) return 1;
    return 0;
  }).map(([entityId, entity]) => catalogEntity(entityId, entity));
  const transitRoutes = projectTransitRoutes(documents.get('transit-routes.json'));
  return {entities, transitRoutes};
}
