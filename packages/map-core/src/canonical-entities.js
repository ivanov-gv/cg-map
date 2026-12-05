import {placeVisibilityLevel} from './place-visibility.js';

const roleFields = ['amenity', 'shop', 'tourism', 'historic', 'craft', 'office', 'healthcare', 'man_made', 'leisure'];
const placementLayers = {
  icon_points: {property: 'iconPoint', geometryType: 'Point'},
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

// Placement layers contain at most one stored geometry for each owner and placement type.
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

// Point owner features already contain a stored position; clipped tile copies may repeat.
function indexPointOwners(layers, entities) {
  const points = new Map();
  for (const [layerName, features] of Object.entries(layers)) {
    if (Object.hasOwn(placementLayers, layerName)) continue;
    for (const feature of features) {
      if (feature.geometry?.type !== 'Point') continue;
      const entityId = feature.properties?.entityId;
      const entity = entities.get(entityId);
      const ownerLayer = entity?.owner?.replace(/\.geojson$/, '').replaceAll('-', '_');
      if (ownerLayer !== layerName || points.has(entityId)) continue;
      if (!isPosition(feature.geometry.coordinates)) throw new Error(`Invalid Point owner geometry for ${entityId}`);
      points.set(entityId, structuredClone(feature.geometry.coordinates));
    }
  }
  return points;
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

// Builds an immutable-input lookup over catalog entities and projected stored placement features.
export function createCanonicalEntityResolver({entities, layers = {}}, config) {
  const entitiesById = indexEntities(entities);
  const placements = indexPlacements(layers, entitiesById);
  const pointOwners = indexPointOwners(layers, entitiesById);
  return {
    resolve(entityId, entityPart) {
      requireEntityId(entityId);
      const entity = entitiesById.get(entityId);
      if (!entity) throw new Error(`Missing canonical entity ${entityId}`);
      const selected = selectedEntity(entity, entityPart);
      const roles = roleFields
        .filter(field => typeof selected.facts[field] === 'string' && selected.facts[field].trim())
        .map(field => ({field, value: selected.facts[field]}));
      const properties = {entityId, role: roles[0]?.value, visibilityOverride: selected.facts.visibilityOverride};
      const visibilityLevel = placeVisibilityLevel({properties}, config);
      return {
        ...selected,
        roles,
        visibilityLevel,
        ...Object.fromEntries([...placements].map(([property, values]) => [
          property, structuredClone(values.get(entityId) ?? (property === 'iconPoint' ? pointOwners.get(entityId) : null) ?? null)
        ]))
      };
    }
  };
}
