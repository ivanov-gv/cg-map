// Version-5 buildings checks read the pending rule set from the shared contracts. The shared file checks own the
// field, geometry, link and containment rules; this module keeps only the seed's provenance helpers and its entrance
// tolerance.
import fs from 'node:fs';
import path from 'node:path';
import {readContract} from '../contracts.mjs';
import {valueAllowedByRule} from '../v5/checks.mjs';
import {pointInGeometry, polygonRings as ringsOf} from '../v5/geometry.mjs';
import {auditVersion5Layer} from './merged-validation.mjs';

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
  return ringsOf(geometry)[0] ?? [];
}

// The shared geometry treats a point on an outline as inside. The seed uses that for labels and POI icons before the
// final shared audit runs, so both pass or fail on the same stored coordinates.
export function pointInsideRings(point, rings) {
  return point !== undefined && pointInGeometry(point, {type: 'Polygon', coordinates: rings});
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

// The shared predicate owns the contract rules. This extra case-fold is seed-only: an upstream placeholder such as
// "B.B." must not become a published house number just because the pending contract lists lower-case placeholders.
export function isAllowedValue(value, definition = {}) {
  if (!valueAllowedByRule(value, definition)) return false;
  if (typeof value === 'string' && definition.ignoredCharactersPattern) {
    const ignored = new RegExp(definition.ignoredCharactersPattern, 'g');
    const folded = value.toLowerCase().replace(ignored, '');
    if (definition.forbiddenValues?.includes(folded)) return false;
  }
  return true;
}

// The street IDs the roads seeder will write are supplied by the caller. The shared checker resolves every link with
// its own rules; this function only counts the links it was asked to check.
export function validateBuildingFeatures(features, {
  contractsDirectory,
  rules = contractsDirectory ? loadBuildingRules(contractsDirectory) : undefined,
  streetEntityIds = new Set(),
  seededRoadStreetIds = undefined
} = {}) {
  requireRule(rules, 'buildings rules or a contracts directory are required');
  requireRule(contractsDirectory, 'a contracts directory is required to audit buildings');
  const audit = auditVersion5Layer('buildings.geojson', {
    type: 'FeatureCollection', entitySchemaVersion: 1, features
  }, contractsDirectory, {
    linkTargets: {files: {'roads.geojson': seededRoadStreetIds ?? streetEntityIds}}
  });
  return {
    status: audit.status,
    checkedFeatures: features.length,
    checkedStreetLinks: features.filter(feature =>
      feature.properties?.['addr:streetEntityId'] !== undefined).length,
    checkedBuildingLinks: features.filter(feature => feature.properties?.kind === 'entrance').length,
    rules: 'editor-layers.json bundleRules.5 buildings.geojson, shared version-5 file checks',
    audit
  };
}
