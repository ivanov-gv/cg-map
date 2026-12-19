import {placeVisibilityLevel} from './place-visibility.js';

const roleFields = [
  'amenity', 'shop', 'tourism', 'historic', 'craft',
  'office', 'healthcare', 'man_made', 'leisure',
  'highway'
];

const placementLayers = {
  label_points: {property: 'labelPoint', geometryType: 'Point'},
  label_lines: {property: 'labelLine', geometryType: 'LineString'}
};

function requireEntityId(entityId) {
  if (typeof entityId !== 'string' || !entityId.trim()) throw new Error('Canonical entity has no stable entityId');
  return entityId;
}

// Catalog identities are unique even when different owners have the same kind or position.
function indexEntities(entities) {
  const indexed = new Map();
  for (const entity of entities) {
    const entityId = requireEntityId(entity.entityId);
    if (indexed.has(entityId)) throw new Error(`Duplicate canonical entityId ${entityId}`);
    indexed.set(entityId, structuredClone(entity));
  }
  return indexed;
}

function isPosition(value) {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
}

// Label placement layers contain at most one stored geometry for each owner and placement type.
function indexPlacements(layers, entities) {
  const indexed = new Map();
  for (const [layerName, definition] of Object.entries(placementLayers)) {
    const placements = new Map();
    for (const feature of layers[layerName] ?? []) {
      const entityId = requireEntityId(feature?.properties?.entityId);
      if (!entities.has(entityId)) throw new Error(`${layerName} references missing entity ${entityId}`);
      if (placements.has(entityId)) throw new Error(`Duplicate ${layerName} placement for ${entityId}`);
      const geometry = feature.geometry;
      const coordinates = geometry?.coordinates;
      const validCoordinates = definition.geometryType === 'Point'
        ? isPosition(coordinates)
        : Array.isArray(coordinates) && coordinates.length >= 2 && coordinates.every(isPosition);
      if (geometry?.type !== definition.geometryType || !validCoordinates)
        throw new Error(`Invalid ${layerName} placement for ${entityId}`);
      placements.set(entityId, structuredClone(coordinates));
    }
    indexed.set(definition.property, placements);
  }
  return indexed;
}

// A multipart record contains only differences from the owner's common facts and links.
function selectedEntity(entity, entityPart) {
  if (entityPart === undefined) return structuredClone(entity);
  const part = entity.parts?.[entityPart];
  if (!part) throw new Error(`Missing part ${entityPart} for canonical entity ${entity.entityId}`);
  return {
    ...structuredClone(entity),
    facts: {...structuredClone(entity.facts), ...structuredClone(part.facts)},
    links: {...structuredClone(entity.links), ...structuredClone(part.links)}
  };
}

// Validates an entity's iconPoint if present.
function validateIconPoint(entityId, iconPoint) {
  if (iconPoint !== undefined && iconPoint !== null && !isPosition(iconPoint)) {
    throw new Error(`Invalid iconPoint for ${entityId}`);
  }
}

// Builds an immutable-input lookup over catalog entities and projected stored label placement features.
export function createCanonicalEntityResolver({entities, layers = {}}, config) {
  const entitiesById = indexEntities(entities);
  const placements = indexPlacements(layers, entitiesById);
  // Validate iconPoints on all entities upfront.
  for (const entity of entities) {
    validateIconPoint(entity.entityId, entity.iconPoint);
  }
  return {
    resolve(entityId, entityPart) {
      requireEntityId(entityId);
      const entity = entitiesById.get(entityId);
      if (!entity) throw new Error(`Missing canonical entity ${entityId}`);
      const selected = selectedEntity(entity, entityPart);
      const roles = roleFields
        .map(field => ({field, value: selected.facts[field]}))
        .filter(({field, value}) => {
          const isNonemptyString = typeof value === 'string' && value.trim().length > 0;
          const isSupportedRoleValue = field !== 'highway' || value === 'bus_stop';
          return isNonemptyString && isSupportedRoleValue;
        });
      const properties = {entityId, role: roles[0]?.value, visibilityOverride: selected.facts.visibilityOverride};
      const visibilityLevel = placeVisibilityLevel({properties}, config);
      return {
        ...selected,
        roles,
        visibilityLevel,
        iconPoint: selected.iconPoint ?? null,
        entityPart,
        ...Object.fromEntries([...placements].map(([property, values]) => [
          property, structuredClone(values.get(entityId) ?? null)
        ]))
      };
    }
  };
}