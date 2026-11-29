// Shared reading and copying for the one-time version-5 seeders that merge today's split files. Every copied field is
// either named by the pending layer rules or kept as source identity/provenance; nothing here supplies a missing fact.
import {foldName, identityFields, readJson} from './roads-shared.mjs';
import {buildStreets} from './roads-streets.mjs';

const sourceNames = {
  settlements: 'settlements.geojson',
  settlementAreas: 'settlement-areas.geojson',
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

function roadEndsOf(feature) {
  const {geometry, properties} = feature;
  const ends = [];
  if (properties.startNode !== undefined) {
    ends.push({nodeId: String(properties.startNode), level: properties.startLevel, coordinate: geometry.coordinates[0]});
  }
  if (properties.endNode !== undefined) {
    ends.push({nodeId: String(properties.endNode), level: properties.endLevel, coordinate: geometry.coordinates.at(-1)});
  }
  return ends;
}

function streetSource(roads) {
  return {
    roads,
    endsByRoadIndex: new Map(roads.map((feature, index) => [index, roadEndsOf(feature)]))
  };
}

// The roads seeder owns the street identity. Rebuilding its index from the same source keeps a moved POI's address link
// identical to the street object seeded for the road ways, including the deterministic local:<uuid>.
export function streetIdsByName(roadsSource) {
  const roads = Array.isArray(roadsSource) ? roadsSource : roadsSource.features;
  const {streetOfRoad} = buildStreets(streetSource(roads));
  const identifiersByFoldedName = new Map();
  for (const [index, feature] of roads.entries()) {
    const name = feature.properties.name;
    if (typeof name !== 'string' || name.trim().length === 0) continue;
    const identifier = streetOfRoad.get(index);
    if (identifier === undefined) continue;
    const key = foldName(name);
    identifiersByFoldedName.set(key, [...(identifiersByFoldedName.get(key) ?? []), identifier]);
  }
  return identifiersByFoldedName;
}

// An address names one street only when one connected group has that folded name, as in today's extractor.
export function uniqueStreetId(identifiersByFoldedName, streetName) {
  if (typeof streetName !== 'string') return undefined;
  const identifiers = new Set(identifiersByFoldedName.get(foldName(streetName)) ?? []);
  return identifiers.size === 1 ? [...identifiers][0] : undefined;
}

// A moved POI may link a seeded street object that does not exist as a road entity today. Validation of the seed must
// accept those local identities as well as the road entities that #515 keeps.
export function allStreetEntityIds(roadsSource) {
  const roads = Array.isArray(roadsSource) ? roadsSource : roadsSource.features;
  const identifiers = new Set(roads.map(feature => feature.properties.entityId));
  for (const streetIds of streetIdsByName(roads).values()) {
    for (const identifier of streetIds) identifiers.add(identifier);
  }
  return identifiers;
}

export function featureId(feature) {
  return feature?.properties?.entityId ?? 'an unnamed feature';
}
