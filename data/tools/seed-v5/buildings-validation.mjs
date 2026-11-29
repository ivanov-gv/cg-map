// Version-5 buildings checks read the pending rule set from the shared contracts. Geometry checks stay here: a stored
// label or icon point must lie in its building, and an entrance must lie on that building's outline.
import fs from 'node:fs';
import path from 'node:path';
import {readContract} from '../contracts.mjs';
import {validateSourceEntities} from '../entity-identity.mjs';
import {isInsideRing} from '../ring-geometry.mjs';

export const identityFields = new Set(['entityId', 'entityVersion', 'entityPart']);
export const outlineToleranceMetres = 1;
const metresPerDegreeLatitude = 111320;

export function requireRule(condition, message) {
  if (!condition) throw new Error(`seedBuildings: ${message}`);
}

export function loadBuildingRules(contractsDirectory) {
  const rules = readContract(contractsDirectory, 'editor-layers.json').bundleRules?.['5']?.layers?.['buildings.geojson'];
  requireRule(rules, 'editor-layers.json has no version-5 buildings rules');
  requireRule(rules.geometries?.includes('Polygon') && rules.geometries.includes('Point'),
    'version-5 buildings rules need Polygon and Point geometry');
  for (const field of ['kind', 'building', 'entrance', 'labelPoint', 'iconPoint', 'poiKind',
    'addr:streetEntityId', 'buildingEntityId', 'labelBearing']) {
    requireRule(rules.properties?.[field], `version-5 buildings rules have no ${field} rule`);
  }
  return rules;
}

// A rejected value names the rule that refuses it, so a reviewer can find the contract line without guessing. The line
// is read from the selected contracts directory, not copied from an earlier contract revision.
export function contractRuleLocation(contractsDirectory, field, ruleName = 'enum') {
  requireRule(contractsDirectory, 'a contracts directory is required for a contract rule location');
  const filename = 'editor-layers.json';
  const lines = fs.readFileSync(path.join(contractsDirectory, filename), 'utf8').split(/\r?\n/u);
  const keyLine = key => line => line.trim().startsWith(`"${key}":`);
  const versionIndex = lines.findIndex(keyLine('5'));
  requireRule(versionIndex >= 0, 'editor-layers.json has no version-5 rules');
  const layerIndex = lines.findIndex((line, index) => index > versionIndex && keyLine('buildings.geojson')(line));
  requireRule(layerIndex >= 0, 'editor-layers.json has no version-5 buildings rules');
  const fieldIndex = lines.findIndex((line, index) => index > layerIndex && keyLine(field)(line));
  requireRule(fieldIndex >= 0, `version-5 buildings rules have no ${field} rule`);
  const ruleIndex = lines.findIndex((line, index) => index > fieldIndex && keyLine(ruleName)(line));
  requireRule(ruleIndex >= 0, `${field} has no ${ruleName} rule`);
  return `${filename}:${ruleIndex + 1}`;
}

export function polygonRings(geometry) {
  return geometry?.type === 'Polygon' ? geometry.coordinates : [];
}

function pointOnEdge(point, start, end) {
  const eastSpan = end[0] - start[0];
  const northSpan = end[1] - start[1];
  const lengthSquared = eastSpan ** 2 + northSpan ** 2;
  if (lengthSquared === 0) return false;
  const cross = eastSpan * (point[1] - start[1]) - northSpan * (point[0] - start[0]);
  if (cross !== 0) return false;
  const along = (point[0] - start[0]) * eastSpan + (point[1] - start[1]) * northSpan;
  return along >= 0 && along <= lengthSquared;
}

// An outline point counts as inside; a point in a courtyard hole does not.
export function pointInsideRings(point, rings) {
  if (rings.length === 0) return false;
  const onOutline = rings.some(ring => ring.some((vertex, index) =>
    pointOnEdge(point, vertex, ring[(index + 1) % ring.length])));
  if (onOutline) return true;
  return isInsideRing(point, rings[0]) && rings.slice(1).every(hole => !isInsideRing(point, hole));
}

// A local plane in metres keeps the outline tolerance independent of latitude.
export function metricOffset(coordinate, origin) {
  const eastScale = metresPerDegreeLatitude * Math.cos((origin[1] * Math.PI) / 180);
  return [
    (coordinate[0] - origin[0]) * eastScale,
    (coordinate[1] - origin[1]) * metresPerDegreeLatitude
  ];
}

export function distanceToOutlineMetres(point, rings) {
  let nearest = Infinity;
  for (const ring of rings) {
    for (let index = 1; index < ring.length; index += 1) {
      const start = metricOffset(ring[index - 1], point);
      const end = metricOffset(ring[index], point);
      const eastSpan = end[0] - start[0];
      const northSpan = end[1] - start[1];
      const squaredLength = eastSpan ** 2 + northSpan ** 2;
      if (squaredLength === 0) continue;
      const fraction = Math.max(0, Math.min(1, -(start[0] * eastSpan + start[1] * northSpan) / squaredLength));
      nearest = Math.min(nearest, Math.hypot(start[0] + fraction * eastSpan, start[1] + fraction * northSpan));
    }
  }
  return nearest;
}

// A copied value is kept only when the pending contract can name it; a missing value stays absent.
export function isAllowedValue(value, definition = {}) {
  if (value === undefined) return true;
  if (definition.enum && !definition.enum.includes(value)) return false;
  if (definition.type === 'position') {
    return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
  }
  if (definition.type === 'number' && !(typeof value === 'number' && Number.isFinite(value))) return false;
  if (definition.type === 'integer' && !Number.isInteger(value)) return false;
  if (definition.maxLength !== undefined && (typeof value !== 'string' || value.length > definition.maxLength)) {
    return false;
  }
  if (definition.forbiddenValues?.includes(value)) return false;
  if (typeof value === 'string' && definition.ignoredCharactersPattern) {
    const ignored = new RegExp(definition.ignoredCharactersPattern, 'g');
    if (definition.forbiddenValues?.includes(value.toLowerCase().replace(ignored, ''))) return false;
  }
  if (definition.pattern && !new RegExp(definition.pattern).test(String(value))) return false;
  if (definition.minimum !== undefined && value < definition.minimum) return false;
  if (definition.maximum !== undefined && value > definition.maximum) return false;
  if (definition.exclusiveMaximum !== undefined && value >= definition.exclusiveMaximum) return false;
  return true;
}

function validateProperties(properties, kind, rules, label) {
  for (const [field, definition] of Object.entries(rules.properties)) {
    const value = properties[field];
    const required = definition.requiredForKinds?.includes(kind) ||
      (definition.requiredWithAnyForKinds?.kinds.includes(kind) &&
        definition.requiredWithAnyForKinds.any.some(name => properties[name] !== undefined));
    requireRule(!required || value !== undefined, `${label}: ${field} is required`);
    requireRule(value === undefined || !definition.allowedForKinds ||
      definition.allowedForKinds.includes(kind), `${label}: ${field} is not allowed for ${kind}`);
    requireRule(isAllowedValue(value, definition), `${label}: invalid ${field}`);
  }
  for (const field of Object.keys(properties)) {
    requireRule(rules.properties[field] !== undefined || identityFields.has(field),
      `${label}: ${field} is not in the version-5 buildings rules`);
  }
}

function validateEntrance(feature, buildings, linkPattern, label) {
  const {properties, geometry} = feature;
  requireRule(geometry?.type === 'Point', `${label}: an entrance needs a Point`);
  requireRule(typeof properties.buildingEntityId === 'string' && linkPattern.test(properties.buildingEntityId),
    `${label}: invalid buildingEntityId`);
  const rings = polygonRings(buildings.get(properties.buildingEntityId)?.geometry);
  requireRule(rings.length > 0, `${label}: buildingEntityId ${properties.buildingEntityId} has no building in buildings.geojson`);
  requireRule(distanceToOutlineMetres(geometry.coordinates, rings) <= outlineToleranceMetres,
    `${label}: entrance is not on its building outline`);
}

function validateBuilding(feature, label) {
  const rings = polygonRings(feature.geometry);
  requireRule(rings.length > 0, `${label}: a building needs a polygon`);
  for (const field of ['labelPoint', 'iconPoint']) {
    const point = feature.properties[field];
    requireRule(point === undefined || pointInsideRings(point, rings), `${label}: ${field} is not inside the building`);
  }
}

// The cross-file street check is existence-only: the caller supplies the street IDs the roads seeder will write.
export function validateBuildingFeatures(features, {
  contractsDirectory,
  rules = contractsDirectory ? loadBuildingRules(contractsDirectory) : undefined,
  streetEntityIds = new Set(),
  seededRoadStreetIds = undefined
} = {}) {
  requireRule(rules, 'buildings rules or a contracts directory are required');
  validateSourceEntities({type: 'FeatureCollection', entitySchemaVersion: 1, features}, {
    label: 'buildings.geojson', contractsDirectory
  });
  const buildings = new Map(features
    .filter(feature => feature.properties?.kind === 'building')
    .map(feature => [feature.properties.entityId, feature]));
  const streetPattern = new RegExp(rules.properties['addr:streetEntityId'].pattern);
  const linkPattern = new RegExp(rules.properties.buildingEntityId.pattern);
  let checkedStreetLinks = 0;
  let checkedBuildingLinks = 0;

  for (const [index, feature] of features.entries()) {
    const properties = feature?.properties ?? {};
    const label = `${properties.kind ?? 'unknown'} ${properties.entityId ?? index}`;
    requireRule(feature?.type === 'Feature', `${label}: expected a Feature`);
    requireRule(rules.properties.kind.enum.includes(properties.kind), `${label}: unsupported kind`);
    requireRule(rules.geometries.includes(feature.geometry?.type), `${label}: unsupported geometry`);
    validateProperties(properties, properties.kind, rules, label);
    if (properties.kind === 'building') validateBuilding(feature, label);
    if (properties.kind === 'entrance') {
      validateEntrance(feature, buildings, linkPattern, label);
      checkedBuildingLinks += 1;
    }
    const streetId = properties['addr:streetEntityId'];
    if (streetId !== undefined) {
      requireRule(streetPattern.test(streetId), `${label}: invalid addr:streetEntityId`);
      const knownIds = seededRoadStreetIds ?? streetEntityIds;
      requireRule(knownIds.has(streetId), `${label}: addr:streetEntityId ${streetId} has no street in roads.geojson`);
      checkedStreetLinks += 1;
    }
  }
  return {
    status: 'passed',
    checkedFeatures: features.length,
    checkedStreetLinks,
    checkedBuildingLinks,
    rules: 'editor-layers.json bundleRules.5 buildings.geojson, source entity identity and stored point geometry'
  };
}
