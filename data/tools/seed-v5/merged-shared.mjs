// Shared reading and copying for the one-time version-5 seeders that merge today's split files. Every copied field is
// either named by the pending layer rules or kept as source identity/provenance; nothing here supplies a missing fact.
import {foldName, identityFields, readJson} from './roads-shared.mjs';
import {buildStreets} from './roads-streets.mjs';
import {createStreetScopeIndex, scopeEntityIdForPoint} from './street-identity.mjs';

const sourceNames = {
  settlements: 'settlements.geojson',
  settlementAreas: 'settlement-areas.geojson',
  municipalities: 'municipalities.geojson',
  settlementDecisions: 'settlement-decisions.json',
  contours: 'contours.geojson',
  summits: 'summits.geojson',
  places: 'places.geojson',
  roads: 'roads.geojson',
  water: 'water.geojson',
  canyonRims: 'canyon-rims.geojson',
  transportStops: 'transport-stops.geojson'
};

// Read every input once. A caller may point at a reviewed fixture directory; the CLI guards data/sources.
export function readSeedSources(sourceDirectory) {
  return Object.fromEntries(Object.entries(sourceNames).map(([key, filename]) =>
    [key, readJson(sourceDirectory, filename)]));
}

// A GeoJSON Feature.id is a copy of entityId in today's sources, so it is left behind with the old files.
export function collectionOf(features) {
  return {entitySchemaVersion: 1, features, type: 'FeatureCollection'};
}

export function copyStoredProperties(sourceProperties, rules, preservedFields = []) {
  const copied = {};
  for (const field of [...identityFields, ...preservedFields]) {
    if (sourceProperties[field] !== undefined) copied[field] = sourceProperties[field];
  }
  for (const field of Object.keys(rules.properties)) {
    const definition = rules.properties[field];
    if (definition.allowedForKinds && !definition.allowedForKinds.includes(copied.kind)) continue;
    const value = sourceProperties[field];
    if (value !== undefined && value !== null) copied[field] = value;
  }
  return copied;
}

// Rebuild the road-owned groups from the same scoped source geometry, then index each identity by scope and folded name.
export function streetIdentityIndex(sources) {
  const roads = Array.isArray(sources.roads) ? sources.roads : sources.roads?.features ?? [];
  const scopeIndex = createStreetScopeIndex(sources.settlementAreas, sources.municipalities);
  const {streetOfRoad, scopeOfRoad} = buildStreets({
    roads,
    settlementAreas: sources.settlementAreas,
    municipalities: sources.municipalities
  });
  const identifiersByScopeAndName = new Map();
  const scopesByFoldedName = new Map();
  for (const [index, feature] of roads.entries()) {
    const name = feature.properties.name;
    const scopeEntityId = scopeOfRoad.get(index);
    const identifier = streetOfRoad.get(index);
    if (typeof name !== 'string' || scopeEntityId === undefined || identifier === undefined) continue;
    const foldedName = foldName(name);
    const scopeNameKey = JSON.stringify([scopeEntityId, foldedName]);
    identifiersByScopeAndName.set(scopeNameKey, identifier);
    if (!scopesByFoldedName.has(foldedName)) scopesByFoldedName.set(foldedName, new Map());
    scopesByFoldedName.get(foldedName).set(scopeEntityId, identifier);
  }
  return {roads, scopeIndex, identifiersByScopeAndName, scopesByFoldedName};
}

// Resolve an address in its own settlement, using municipality scope only when its point is outside settlements.
export function addressStreetLink(index, streetName, point) {
  if (typeof streetName !== 'string') {
    return {reason: 'addr:street is not a string'};
  }
  const foldedName = foldName(streetName);
  const scopeEntityId = scopeEntityIdForPoint(point, index.scopeIndex);
  const scopeNameKey = scopeEntityId === undefined ? undefined : JSON.stringify([scopeEntityId, foldedName]);
  const streetEntityId = scopeNameKey === undefined ? undefined : index.identifiersByScopeAndName.get(scopeNameKey);
  if (streetEntityId !== undefined) return {scopeEntityId, streetEntityId};

  const foundScopes = index.scopesByFoldedName.get(foldedName);
  const scopeName = scopeEntityId === undefined ? 'scope'
    : index.scopeIndex.settlementEntityIds.has(scopeEntityId) ? 'settlement' : 'municipality';
  const reason = foundScopes?.size
    ? 'street name found only elsewhere'
    : `no road with that name in its ${scopeName}`;
  return {scopeEntityId, reason};
}

// A moved POI may link a seeded street object that does not exist as a road entity today. Validation of the seed must
// accept those local identities as well as the road entities that #515 keeps.
export function allStreetEntityIds(sources) {
  const index = streetIdentityIndex(sources);
  const roads = index.roads;
  const identifiers = new Set(roads.map(feature => feature.properties.entityId));
  for (const identifiersByScope of index.scopesByFoldedName.values()) {
    for (const identifier of identifiersByScope.values()) identifiers.add(identifier);
  }
  return identifiers;
}

export function featureId(feature) {
  return feature?.properties?.entityId ?? 'an unnamed feature';
}
