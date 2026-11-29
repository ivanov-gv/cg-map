// Version-5 places checks read the pending rule set through data/tools/contracts.mjs. Links leave the file by ID, so
// the caller supplies the seeded buildings and roads identities; this module only checks that a stated target exists.
import {readContract} from '../contracts.mjs';
import {validateSourceEntities} from '../entity-identity.mjs';
import {isAllowedValue} from './buildings-validation.mjs';

const filename = 'places.geojson';
const identityFields = new Set(['entityId', 'entityVersion', 'entityPart']);

function requireRule(condition, message) {
  if (!condition) throw new Error(`validatePlaces: ${message}`);
}

export function loadPlacesRules(contractsDirectory) {
  const rules = readContract(contractsDirectory, 'editor-layers.json').bundleRules?.['5']?.layers?.[filename];
  requireRule(rules, `editor-layers.json has no version-5 ${filename} rules`);
  requireRule(rules.geometries?.includes('Point'), 'version-5 places rules need Point geometry');
  for (const field of ['name', 'kind', 'buildingEntityId', 'addr:streetEntityId', 'visibilityOverride']) {
    requireRule(rules.properties?.[field], `version-5 places rules have no ${field} rule`);
  }
  return rules;
}

function isPosition(value) {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite) &&
    Math.abs(value[0]) <= 180 && Math.abs(value[1]) <= 90;
}

function validateProperties(properties, rules, label) {
  const allowed = new Set([...Object.keys(rules.properties), ...identityFields]);
  for (const field of Object.keys(properties)) {
    requireRule(allowed.has(field), `${label}: ${field} is not in the version-5 places rules`);
  }
  for (const [field, definition] of Object.entries(rules.properties)) {
    const value = properties[field];
    requireRule(definition.required !== true || value !== undefined, `${label}: ${field} is required`);
    requireRule(value === undefined || isAllowedValue(value, definition), `${label}: invalid ${field}`);
  }
}

function validateLink(properties, field, targets, label) {
  const value = properties[field];
  if (value === undefined) return 0;
  requireRule(targets !== undefined, `${label}: no target identities supplied for ${field}`);
  requireRule(targets.has(value), `${label}: ${field} ${value} has no target in the named file`);
  return 1;
}

// The two cross-file checks are existence-only. A POI never copies a building or street fact into its own properties.
export function validatePlacesFeatures(features, {
  contractsDirectory,
  rules = contractsDirectory ? loadPlacesRules(contractsDirectory) : undefined,
  buildingEntityIds = new Set(),
  streetEntityIds = new Set()
} = {}) {
  requireRule(rules, 'places rules or a contracts directory are required');
  validateSourceEntities({entitySchemaVersion: 1, features, type: 'FeatureCollection'}, {
    label: filename, contractsDirectory
  });
  let checkedBuildingLinks = 0;
  let checkedStreetLinks = 0;
  const seenIds = new Set();

  for (const [index, feature] of features.entries()) {
    const properties = feature?.properties ?? {};
    const label = `${properties.kind ?? 'unknown'} ${properties.entityId ?? index}`;
    requireRule(feature?.type === 'Feature', `${label}: expected a Feature`);
    requireRule(rules.geometries.includes(feature.geometry?.type), `${label}: unsupported geometry`);
    requireRule(isPosition(feature.geometry?.coordinates), `${label}: geometry is not a WGS84 position`);
    requireRule(!seenIds.has(properties.entityId), `${label}: duplicate entityId`);
    seenIds.add(properties.entityId);
    validateProperties(properties, rules, label);
    checkedBuildingLinks += validateLink(properties, 'buildingEntityId', buildingEntityIds, label);
    checkedStreetLinks += validateLink(properties, 'addr:streetEntityId', streetEntityIds, label);
  }
  return {
    status: 'passed',
    checkedFeatures: features.length,
    checkedBuildingLinks,
    checkedStreetLinks,
    rules: 'editor-layers.json bundleRules.5 places.geojson and source entity identity'
  };
}
