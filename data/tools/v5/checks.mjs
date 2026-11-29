// The one definition of the pending version-5 file checks. The one-time seeders call these layer validators before
// writing, and the importer calls checkVersion5Files over the complete version-5 file set before and after an import.
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {validateTransitNetwork, validateTransitRoutes} from '../check-data.mjs';
import {contractsDirectoryFrom, readContract} from '../contracts.mjs';
import {validateSourceEntities} from '../entity-identity.mjs';
import {identityFields, requireFact} from '../seed-v5/roads-shared.mjs';
import {
  frameGapProblem,
  geometriesOverlap,
  geometryInsideGeometry,
  geometryValidityProblem,
  pointInGeometry,
  pointOnGeometryOutline,
  sharedBorderProblem
} from './geometry.mjs';
import {validateVersion5Roads} from './roads-checks.mjs';
import {validateShadeFeatures} from './shade-checks.mjs';

export {validateShadeFeatures, validateVersion5Roads};

const toolDirectory = path.dirname(fileURLToPath(import.meta.url));
const reliefScript = path.join(toolDirectory, '../seed-v5/relief-checks.py');
const greenKinds = ['park', 'garden', 'woods', 'meadow', 'grass', 'scrub', 'sports', 'cemetery', 'playground'];
const frameKinds = ['municipality', 'context', 'sea'];
const roadRecordKinds = new Set(['street', 'junction', 'restriction']);
const identityCopies = ['id', 'osm_id', 'footprintIndex'];
const linkTargetKinds = new Map([
  ['buildingEntityId', ['building']],
  ['greenAreaEntityId', greenKinds],
  ['settlementEntityId', ['settlement']],
  ['streetEntityId', ['street']],
  ['addr:streetEntityId', ['street']],
  ['startNode', ['junction']],
  ['endNode', ['junction']],
  ['viaNodes', ['junction']]
]);
const roadLinkFields = new Set(['from', 'to', 'viaWays']);
const preservedFieldsByLayer = new Map([
  ['canyon-rims.geojson', ['kind', 'method']]
]);

// Fields a stored version-5 file may carry although its editing rule set does not list them as editable properties.
export const preservedFieldsFor = filename => preservedFieldsByLayer.get(filename) ?? [];

// The layer checks normally stop at the first failure. A collector changes that to a report of every problem, so a
// seed can name all its failures without hiding any of them. The calls are synchronous, so the active collector is
// scoped to one validateV5Layer call.
let activeProblems;
function checkFact(condition, message) {
  if (condition) return;
  if (activeProblems) {
    activeProblems.push(message);
    return;
  }
  throw new Error(message);
}

const listOf = value => (Array.isArray(value) ? value : value === undefined ? [] : [value]);
const kindOf = entry => entry.feature.properties.kind;
const entriesWithKind = (entries, kinds) => entries.filter(entry => kinds.includes(kindOf(entry)));
const isPosition = value => Array.isArray(value) && value.length === 2 &&
  value.every(coordinate => Number.isFinite(coordinate)) &&
  Math.abs(value[0]) <= 180 && Math.abs(value[1]) <= 90;

// Returns problems instead of throwing so a check run can name every bad file in one pass.
function positionProblem(value) {
  if (!isPosition(value)) return 'not a WGS84 position';
  return null;
}

function validatePositions(values, label, field, {closedRing = false, minimum = 2} = {}) {
  checkFact(Array.isArray(values) && values.length >= minimum, `${label}: invalid ${field}`);
  if (!Array.isArray(values) || values.length < minimum) return;
  for (const value of values) {
    checkFact(!positionProblem(value), `${label}: invalid ${field}: ${positionProblem(value)}`);
  }
  if (closedRing) {
    checkFact(
      values.length >= 4 && JSON.stringify(values[0]) === JSON.stringify(values.at(-1)),
      `${label}: unclosed polygon ring`
    );
  }
}

function validateGeometry(geometry, rules, label) {
  const isAllowed = geometry === null
    ? rules.geometries.includes('None')
    : rules.geometries.includes(geometry?.type);
  checkFact(isAllowed, `${label}: geometry type violates layer contract`);
  if (!isAllowed || geometry === null) return;
  if (geometry.type === 'Point') {
    checkFact(!positionProblem(geometry.coordinates), `${label}: invalid geometry: not a WGS84 position`);
    return;
  }
  if (geometry.type === 'LineString') {
    validatePositions(geometry.coordinates, label, 'geometry');
    return;
  }
  if (geometry.type === 'Polygon') {
    if (!Array.isArray(geometry.coordinates)) return;
    for (const ring of geometry.coordinates) validatePositions(ring, label, 'geometry', {closedRing: true});
    const polygonProblem = geometryValidityProblem(geometry);
    checkFact(!polygonProblem, `${label}: invalid geometry: ${polygonProblem}`);
    return;
  }
  checkFact(geometry.type === 'MultiPolygon', `${label}: unsupported geometry`);
  if (geometry.type !== 'MultiPolygon' || !Array.isArray(geometry.coordinates)) return;
  for (const polygon of geometry.coordinates) {
    checkFact(Array.isArray(polygon) && polygon.length > 0, `${label}: invalid geometry coordinates`);
    if (!Array.isArray(polygon)) continue;
    for (const ring of polygon) validatePositions(ring, label, 'geometry', {closedRing: true});
  }
  const polygonProblem = geometryValidityProblem(geometry);
  checkFact(!polygonProblem, `${label}: invalid geometry: ${polygonProblem}`);
}

function validateValue(value, definition, label, field) {
  const problem = reason => `${label}: invalid ${field}: ${reason}`;
  if (definition.enum && !definition.enum.includes(value)) checkFact(false, problem('unsupported value'));
  if (definition.forbiddenValues?.includes(value)) checkFact(false, problem('forbidden value'));
  if (definition.ignoredCharactersPattern && typeof value === 'string') {
    const stripped = value.replace(new RegExp(definition.ignoredCharactersPattern, 'gu'), '');
    if (definition.forbiddenValues?.includes(stripped)) checkFact(false, problem('forbidden value'));
  }
  if (definition.type === 'list' || definition.type === 'identifiers') {
    checkFact(Array.isArray(value), problem('not a list'));
    if (!Array.isArray(value)) return;
    const invalidItem = value.find(item =>
      typeof item !== 'string' || (definition.maxLength && item.length > definition.maxLength));
    checkFact(invalidItem === undefined, problem('not a list of strings'));
  } else if (definition.maxLength && (typeof value !== 'string' || value.length > definition.maxLength)) {
    checkFact(false, problem('wrong length or type'));
  }
  if (definition.type === 'integer' && !Number.isInteger(value)) checkFact(false, problem('not an integer'));
  if (definition.type === 'number' && !Number.isFinite(value)) checkFact(false, problem('not a number'));
  if (definition.type === 'boolean' && typeof value !== 'boolean') checkFact(false, problem('not a boolean'));
  if (definition.type === 'position') checkFact(!positionProblem(value), problem('not a WGS84 position'));
  if (definition.type === 'positions') {
    const isLine = Array.isArray(value) && value.length >= 2 && value.every(item => !positionProblem(item));
    checkFact(isLine, problem('not a WGS84 line'));
    if (!isLine) return;
  }
  if (definition.minimum !== undefined && value < definition.minimum) checkFact(false, problem('below minimum'));
  if (definition.maximum !== undefined && value > definition.maximum) checkFact(false, problem('above maximum'));
  if (definition.exclusiveMaximum !== undefined && value >= definition.exclusiveMaximum) {
    checkFact(false, problem('at or above maximum'));
  }
  if (definition.multipleOf !== undefined && value % definition.multipleOf !== 0) {
    checkFact(false, problem('not a multiple'));
  }
}

// Shared value predicate for seeders: they use the same field and pattern rules as the file checks, while any
// seed-only provenance rule stays beside the seed that needs it.
export function valueAllowedByRule(value, definition) {
  try {
    validateValue(value, definition, 'value', 'value');
    validatePattern(value, definition, 'value', 'value');
    return true;
  } catch {
    return false;
  }
}

function hasAnyField(properties, fields) {
  return fields.some(field => properties[field] !== undefined);
}

function validatePresence(properties, field, definition, label) {
  const {kind} = properties;
  if ((definition.required === true || definition.requiredOnAdd === true ||
    definition.requiredForKinds?.includes(kind)) && properties[field] === undefined) {
    checkFact(false, `${label}: missing ${field}`);
  }
  if (definition.requiredWithAny?.some(other => properties[other] !== undefined) &&
    properties[field] === undefined) {
    checkFact(false, `${label}: ${field} is required with ${definition.requiredWithAny.join(', ')}`);
  }
  const kindRule = definition.requiredWithAnyForKinds;
  if (kindRule?.kinds.includes(kind) && hasAnyField(properties, kindRule.any) && properties[field] === undefined) {
    checkFact(false, `${label}: ${field} is required with a stated ${kindRule.any.join(', ')}`);
  }
}

function validatePattern(value, definition, label, field) {
  if (!definition.pattern) return;
  if (definition.type === 'identifiers' || definition.type === 'list') {
    if (!Array.isArray(value)) return;
    for (const item of value) {
      checkFact(typeof item === 'string' && new RegExp(definition.pattern).test(item), `${label}: invalid ${field}`);
    }
    return;
  }
  checkFact(typeof value === 'string' && new RegExp(definition.pattern).test(value), `${label}: invalid ${field}`);
}

function validateProperties(properties, label, filename, rules, preservedFields) {
  const allowed = new Set([...Object.keys(rules.properties), ...identityFields, ...preservedFields]);
  for (const field of Object.keys(properties)) {
    checkFact(allowed.has(field), `${label}: ${field} is not a version-5 ${filename} field`);
  }
  for (const field of identityCopies) {
    checkFact(!Object.hasOwn(properties, field), `${label}: ${field} copies entityId`);
  }
  for (const [field, definition] of Object.entries(rules.properties)) {
    validatePresence(properties, field, definition, label);
    const value = properties[field];
    if (value === undefined) continue;
    if (definition.allowedForKinds && !definition.allowedForKinds.includes(properties.kind)) {
      checkFact(false, `${label}: ${field} belongs to another kind`);
    }
    validateValue(value, definition, label, field);
    validatePattern(value, definition, label, field);
  }
}

// A limited kind may only change its named properties. The importer narrows edits with this; a stored file still keeps
// the kind field and its identity fields.
export function validateLimitedKind(properties, label, rules) {
  const limited = rules.limitedKinds?.[properties.kind];
  if (!limited) return;
  const allowed = new Set([...limited.properties, ...identityFields, 'kind']);
  for (const field of Object.keys(properties)) {
    checkFact(allowed.has(field), `${label}: ${field} belongs to another kind`);
  }
}

// The geometry in 0.3.0 is one list per file; 0.3.1 adds roles per kind. A reader that prefers the contract's keys
// lets the pinned release take over without a second copy of the rule in this checker.
function geometryRoleOf(kind, geometry, rules) {
  const kindGeometries = rules.geometriesForKinds?.[kind];
  if (!kindGeometries) return null;
  for (const [role, types] of Object.entries(kindGeometries)) {
    if (types.includes(geometry?.type)) return role;
  }
  return null;
}

function allowedGeometryForKind(kind, rules) {
  const perKind = rules.geometriesForKinds?.[kind];
  if (!perKind) return null;
  return [...new Set(Object.values(perKind).flat())];
}

function targetIdentifiers(reference, allIds, linkTargets) {
  if (reference === linkTargets.filename) return linkTargets.files?.[reference] ?? allIds;
  return linkTargets.files?.[reference] ?? linkTargets[reference];
}

function validateLinkTarget(field, value, label, linkTargets) {
  const targets = targetIdentifiers(linkTargets.reference, linkTargets.allIds, linkTargets);
  checkFact(targets?.has(value), `${label}: unresolved ${field} ${value} in ${linkTargets.reference}`);
  const targetKinds = linkTargets.kinds?.[linkTargets.reference];
  const namedKinds = linkTargetKinds.get(field);
  if (!targetKinds?.has(value)) return;
  const kind = targetKinds.get(value);
  if (namedKinds) {
    checkFact(namedKinds.includes(kind), `${label}: ${field} ${value} is not a ${namedKinds.join(' or ')}`);
  }
  if (roadLinkFields.has(field)) {
    checkFact(!roadRecordKinds.has(kind), `${label}: ${field} ${value} is not a road`);
  }
}

function validateLinks(properties, label, rules, allIds, linkTargets) {
  for (const [field, definition] of Object.entries(rules.properties)) {
    if (!definition.reference) continue;
    const targets = {
      filename: linkTargets.filename,
      reference: definition.reference,
      allIds,
      ...linkTargets
    };
    for (const value of listOf(properties[field])) validateLinkTarget(field, value, label, targets);
  }
}

function surfaceKindGeometry() {
  const kinds = new Map();
  const add = (kind, type) => kinds.set(kind, [...new Set([...(kinds.get(kind) ?? []), type])]);
  const areaKinds = [...frameKinds, ...greenKinds, 'protected-area',
    'lake', 'river', 'reservoir', 'pond', 'basin', 'water', 'canal', 'stream'];
  for (const kind of areaKinds) {
    add(kind, 'Polygon');
    add(kind, 'MultiPolygon');
  }
  for (const kind of ['river', 'stream', 'canal', 'ditch', 'drain']) add(kind, 'LineString');
  return Object.fromEntries(kinds);
}

function kindGeometryByFilename(filename, rules) {
  if (filename === 'railways.geojson') return {
    rail: ['LineString'], disused_rail: ['LineString'], platform: ['Polygon', 'MultiPolygon'],
    halt: ['Point'], station: ['Point', 'Polygon']
  };
  if (filename === 'settlements.geojson') return {
    settlement: ['Point'], 'settlement-area': ['Polygon', 'MultiPolygon']
  };
  if (filename === 'buildings.geojson') return {building: ['Polygon'], entrance: ['Point']};
  if (filename === 'relief.geojson') return {contour: ['LineString'], summit: ['Point']};
  if (filename === 'canyon-rims.geojson') return {rim: ['LineString']};
  if (filename === 'bridges.geojson') return {bridge: ['Polygon']};
  if (filename === 'places.geojson') return Object.fromEntries(
    (rules.properties.kind?.enum ?? []).map(kind => [kind, ['Point']])
  );
  if (filename === 'surface.geojson') return surfaceKindGeometry();
  return null;
}

function validateKind(properties, geometry, label, rules, filename) {
  const {kind} = properties;
  const definition = rules.properties.kind;
  if (definition && kind !== undefined) {
    checkFact(definition.enum?.includes(kind), `${label}: missing or unsupported kind`);
  }
  if (definition?.required === true && kind === undefined) {
    checkFact(false, `${label}: missing or unsupported kind`);
  }
  if (rules.editableKinds && kind !== undefined && !rules.limitedKinds?.[kind] &&
    !rules.editableKinds.includes(kind)) {
    checkFact(false, `${label}: ${kind} is not an editable kind`);
  }
  const allowedGeometry = allowedGeometryForKind(kind, rules) ?? kindGeometryByFilename(filename, rules)?.[kind];
  if (allowedGeometry) {
    checkFact(allowedGeometry.includes(geometry?.type), `${label}: ${kind} has the wrong geometry`);
  }
  const roleField = surfaceRoleField(filename);
  const roleRule = roleField ? rules.properties[roleField] : undefined;
  const isRoleOwner = roleRule?.allowedForKinds?.includes(kind) &&
    geometryRoleOf(kind, geometry, rules) === roleRule.allowedGeometryRole;
  if (roleRule?.allowedGeometryRole && properties[roleField] !== undefined && !isRoleOwner) {
    checkFact(false, `${label}: ${roleField} belongs on a ${roleRule.allowedGeometryRole}`);
  }
}

function surfaceRoleField(filename) {
  return filename === 'surface.geojson' ? 'riverEntityId' : undefined;
}

// Validate one pending layer: identity, geometry, every field rule, links and the within-file rules that need no other
// file. checkVersion5Files adds the cross-file and relief checks over the complete file set.
export function validateV5Layer(collection, filename, contractsDirectory, options = {}) {
  const previousProblems = activeProblems;
  activeProblems = options.problems;
  try {
    checkFact(contractsDirectory, `A contracts directory is required to validate ${filename}`);
    const rules = readContract(contractsDirectory, 'editor-layers.json').bundleRules['5'].layers[filename];
    checkFact(rules, `${filename} has no version-5 rules`);
    checkFact(collection?.entitySchemaVersion === 1, `${filename}: missing entitySchemaVersion`);
    if (!rules || collection?.entitySchemaVersion !== 1) {
      return {
        status: 'problems', checkedFeatures: 0, problems: options.problems,
        rules: `editor-layers.json bundleRules.5 ${filename}`
      };
    }
    if (options.problems) {
      try {
        validateSourceEntities(collection, {label: `version-5 ${filename}`, contractsDirectory});
      } catch (error) {
        options.problems.push(error.message);
      }
    } else {
      validateSourceEntities(collection, {label: `version-5 ${filename}`, contractsDirectory});
    }

    const allIds = new Set(collection.features.map(feature => feature.properties.entityId));
    const linkTargets = {...options.linkTargets, filename};
    const preservedFields = options.preservedFields ?? preservedFieldsByLayer.get(filename) ?? [];
    const entries = collection.features.map((feature, index) => {
      // A finding names the object, not its position in the file: rows move when a seed is regenerated.
      const label = `version-5 ${filename} ${feature?.properties?.entityId ?? `feature ${index}`}`;
      checkFact(feature?.type === 'Feature', `${label}: invalid feature`);
      checkFact(feature.id === undefined, `${label}: Feature.id copies entityId`);
      validateGeometry(feature.geometry, rules, label);
      validateProperties(feature.properties, label, filename, rules, preservedFields);
      validateLimitedKind(feature.properties, label, rules);
      validateLinks(feature.properties, label, rules, allIds, linkTargets);
      validateKind(feature.properties, feature.geometry, label, rules, filename);
      const entry = {feature, index, label};
      options.checkFeature?.(entry, {allIds, rules});
      return entry;
    });
    validateUniqueFields(entries, uniquenessFields(filename, options));
    options.checkCollection?.(entries, {allIds, rules});
    validateBuiltInRules(filename, entries, rules, linkTargets);
    return {
      status: options.problems?.length ? 'problems' : 'passed',
      checkedFeatures: entries.length,
      problems: options.problems,
      rules: `editor-layers.json bundleRules.5 ${filename}`
    };
  } finally {
    activeProblems = previousProblems;
  }
}

// A seeder's audit needs every problem from one layer, not just the first one the gate would report.
export function checkVersion5Layer(filename, collection, contractsDirectory, options = {}) {
  const problems = [];
  validateV5Layer(collection, filename, contractsDirectory, {...options, problems});
  return problems;
}

function uniquenessFields(filename, options) {
  const fields = [...(options.uniqueFields ?? [])];
  if (filename === 'transport-stops.geojson') fields.push('stopId');
  return [...new Set(fields)];
}

function validateUniqueFields(entries, fields) {
  for (const field of fields) {
    const seen = new Map();
    for (const {feature} of entries) {
      const value = feature.properties[field];
      if (value === undefined) continue;
      checkFact(!seen.has(value), `version-5 feature ${feature.properties.entityId}: duplicate ${field} ${value}`);
      seen.set(value, true);
    }
  }
}

function checkOneAreaPerSettlement(entries, linkTargets) {
  const owners = new Map();
  for (const entry of entriesWithKind(entries, ['settlement-area'])) {
    const owner = entry.feature.properties.settlementEntityId;
    const ownerKinds = linkTargets.kinds?.['settlements.geojson'];
    checkFact(!ownerKinds || ownerKinds.get(owner) === 'settlement',
      `${entry.label}: settlementEntityId ${owner} is not a settlement`);
    checkFact(!owners.has(owner), `${entry.label}: a settlement has more than one area`);
    owners.set(owner, true);
  }
}

function checkSurface(entries, rules, linkTargets) {
  const byId = new Map();
  for (const entry of entries) {
    const id = entry.feature.properties.entityId;
    byId.set(id, [...(byId.get(id) ?? []), entry]);
  }
  const greenIds = new Set(entriesWithKind(entries, greenKinds).map(entry =>
    entry.feature.properties.entityId));
  const shades = new Set();
  for (const entry of entries) checkSurfaceFeature(entry, byId, greenIds, shades, rules, linkTargets);
  const frame = entriesWithKind(entries, frameKinds);
  for (let first = 0; first < frame.length; first += 1) {
    for (let second = first + 1; second < frame.length; second += 1) {
      checkSharedFrameBorder(frame[first], frame[second]);
    }
  }
  if (frame.length > 0) {
    const gapProblem = frameGapProblem(frame.map(entry => entry.feature.geometry));
    checkFact(!gapProblem, `${frame[0].label}: ${gapProblem}`);
  }
}

function checkSurfaceFeature(entry, byId, greenIds, shades, rules, linkTargets) {
  const {properties, geometry} = entry.feature;
  const {label} = entry;
  if (properties.kind === 'shade') checkShade(entry, byId, greenIds, shades);
  if (properties.riverEntityId !== undefined) checkRiverLink(entry, byId, rules, linkTargets);
  if (properties.iconPoint !== undefined && properties.kind === 'lake') {
    checkFact(pointInGeometry(properties.iconPoint, geometry), `${label}: iconPoint is outside the lake`);
  }
  if (properties.kind === 'municipality') checkMunicipalityLabel(entry);
  if ([...greenKinds, 'protected-area'].includes(properties.kind)) checkLabelLine(entry);
}

// 0.3.0 names only a river line in prose; 0.3.1 states the owner and target kinds in the rule itself. Read the rule
// first and fall back to a river LineString only while the pinned contract has no riverEntityId link rule.
function checkRiverLink(entry, byId, rules, linkTargets) {
  const {properties} = entry.feature;
  const {label} = entry;
  const rule = rules.properties.riverEntityId ?? {};
  const targets = byId.get(properties.riverEntityId) ?? [];
  const targetKind = targets[0]?.feature.properties.kind ??
    linkTargets.kinds?.['surface.geojson']?.get(properties.riverEntityId);
  const targetGeometry = targets[0]?.feature.geometry;
  const targetRole = geometryRoleOf(targetKind, targetGeometry, rules) ??
    (targetGeometry?.type === 'LineString' ? 'line' : 'area');
  const acceptedKinds = rule.referenceKinds?.[targetRole] ??
    (rule.referenceKinds ? [] : ['river', 'stream', 'canal']);
  // A rule that states the owner's geometry role gets a line target from referenceKinds. The released rule says
  // "river line" in prose, so its fallback kinds still require a LineString target.
  const needsLineTarget = rule.allowedGeometryRole === 'area' || !rule.referenceKinds;
  const isAccepted = acceptedKinds.includes(targetKind) &&
    (!needsLineTarget || targetGeometry?.type === 'LineString');
  checkFact(isAccepted, `${label}: riverEntityId ${properties.riverEntityId} is not a river, stream or canal line`);
}

function checkMunicipalityLabel(entry) {
  const {properties, geometry} = entry.feature;
  const {label} = entry;
  checkFact(properties.labelPoint !== undefined, `${label}: a municipality needs a labelPoint`);
  if (properties.labelPoint === undefined) return;
  checkFact(pointInGeometry(properties.labelPoint, geometry), `${label}: labelPoint is outside the municipality`);
}

function checkLabelLine(entry) {
  const {properties, geometry} = entry.feature;
  const {label} = entry;
  const hasLine = Array.isArray(properties.labelLine) && properties.labelLine.length >= 2;
  if (!hasLine) return;
  checkFact(properties.labelLine.some(position => pointInGeometry(position, geometry)),
    `${label}: labelLine is outside ${properties.kind}`);
}

function checkShade(entry, byId, greenIds, shades) {
  const {properties, geometry} = entry.feature;
  const {label} = entry;
  checkFact(geometry.type === 'MultiPolygon', `${label}: a shade needs a MultiPolygon`);
  if (geometry.type !== 'MultiPolygon') return;
  const areaId = properties.greenAreaEntityId;
  checkFact(greenIds.has(areaId), `${label}: greenAreaEntityId ${areaId} is not a green area`);
  checkFact(!shades.has(areaId), `${label}: at most one shade per green area: ${areaId}`);
  shades.add(areaId);
  for (const areaEntry of byId.get(areaId) ?? []) {
    checkFact(geometryInsideGeometry(geometry, areaEntry.feature.geometry),
      `${label}: shade is outside greenAreaEntityId ${areaId}`);
  }
}

function checkSharedFrameBorder(first, second) {
  checkFact(!geometriesOverlap(first.feature.geometry, second.feature.geometry),
    `${first.label}: shared borders overlap ${second.label}`);
  checkFact(!sharedBorderProblem(first.feature.geometry, second.feature.geometry),
    `${first.label}: shared borders differ from ${second.label}`);
}

function checkBuildings(entries) {
  const buildings = new Map(entriesWithKind(entries, ['building']).map(entry =>
    [entry.feature.properties.entityId, entry]));
  for (const entry of entries) checkBuildingFeature(entry, buildings);
}

function checkBuildingFeature(entry, buildings) {
  const {properties, geometry} = entry.feature;
  const {label} = entry;
  if (properties.kind === 'entrance') {
    const building = buildings.get(properties.buildingEntityId);
    checkFact(building !== undefined, `${label}: buildingEntityId ${properties.buildingEntityId} is not a building`);
    if (building === undefined) return;
    checkFact(pointOnGeometryOutline(geometry.coordinates, building.feature.geometry),
      `${label}: an entrance must lie on its building outline`);
  }
  if (geometry.type !== 'Polygon') return;
  if (properties.labelPoint !== undefined) {
    checkFact(pointInGeometry(properties.labelPoint, geometry), `${label}: labelPoint is outside the building`);
  }
  if (properties.iconPoint !== undefined) {
    checkFact(pointInGeometry(properties.iconPoint, geometry), `${label}: iconPoint is outside the building`);
  }
}

function checkBridges(entries) {
  for (let first = 0; first < entries.length; first += 1) {
    for (let second = first + 1; second < entries.length; second += 1) {
      checkFact(!geometriesOverlap(entries[first].feature.geometry, entries[second].feature.geometry),
        `${entries[first].label}: bridge decks overlap ${entries[second].label}`);
    }
  }
}

function validateBuiltInRules(filename, entries, rules, linkTargets) {
  if (filename === 'surface.geojson') checkSurface(entries, rules, linkTargets);
  if (filename === 'settlements.geojson') checkOneAreaPerSettlement(entries, linkTargets);
  if (filename === 'buildings.geojson') checkBuildings(entries);
  if (filename === 'bridges.geojson') checkBridges(entries);
}

function readReliefFindings(collection, python) {
  let stdout;
  try {
    stdout = execFileSync(python || process.env.PYTHON || 'python3', [reliefScript], {
      input: JSON.stringify({collection}),
      encoding: 'utf8',
      maxBuffer: 128 * 1024 * 1024
    });
  } catch (error) {
    const detail = error.stderr ? `\n${error.stderr}` : '';
    throw new Error(`version-5 relief checks failed: ${error.message}${detail}`, {cause: error});
  }
  return JSON.parse(stdout);
}

// Reuses the relief builder's contour geometry: no height is edited to make a finding disappear.
export function checkRelief(collection, {python} = {}) {
  const findings = readReliefFindings(collection, python);
  for (const violation of findings.violations) {
    throw new Error(`summit ${violation.name} (${violation.ele} m) is below enclosing contour ` +
      `${violation.enclosingContourElevation} m`);
  }
  for (const crossing of findings.crossings) {
    throw new Error(`contours ${crossing.first} and ${crossing.second} cross`);
  }
  return findings;
}

function idsIn(collection) {
  if (!collection) return new Set();
  if (collection.type !== 'FeatureCollection') {
    return new Set((collection.routes ?? collection.restrictions ?? [])
      .flatMap(record => [record.entityId, ...(record.directions ?? []).map(direction => direction.entityId)])
      .filter(Boolean));
  }
  return new Set(collection.features.map(feature => feature.properties.entityId));
}

function kindsIn(collection) {
  if (collection?.type !== 'FeatureCollection') return new Map();
  return new Map(collection.features.map(feature => [feature.properties.entityId, feature.properties.kind]));
}

function validateRouteProperties(route, rules, stopIds) {
  const label = `route ${route.number ?? ''}`;
  const allowed = new Set(Object.keys(rules.properties));
  for (const field of Object.keys(route)) {
    requireFact(allowed.has(field), `${label}: ${field} is not a version-5 transit-routes field`);
  }
  for (const [field, definition] of Object.entries(rules.properties)) {
    const value = route[field];
    if (value === undefined) {
      requireFact(definition.required !== true, `${label}: missing ${field}`);
      continue;
    }
    if (definition.type === 'directions') {
      validateRouteDirections(value, label, stopIds);
      continue;
    }
    validateValue(value, definition, label, field);
    validatePattern(value, definition, label, field);
  }
}

function validateRouteDirections(directions, label, stopIds) {
  requireFact(Array.isArray(directions) && directions.length > 0, `${label}: missing directions`);
  for (const direction of directions) {
    requireFact(typeof direction?.headsign === 'string', `${label}: direction missing headsign`);
    requireFact(Array.isArray(direction.stops) && direction.stops.length >= 2, `${label}: invalid stops`);
    for (const stop of direction.stops.filter(item => typeof item === 'string')) {
      requireFact(stopIds.has(stop), `${label}: unresolved stopId ${stop}`);
    }
    if (direction.variants === undefined) continue;
    requireFact(Array.isArray(direction.variants), `${label}: invalid variants`);
    for (const variant of direction.variants) {
      requireFact(typeof variant?.headsign === 'string', `${label}: variant missing headsign`);
      requireFact(Array.isArray(variant.stops) && variant.stops.length >= 2, `${label}: invalid variant stops`);
      for (const stop of variant.stops) {
        requireFact(typeof stop === 'string' && stopIds.has(stop), `${label}: unresolved stopId ${stop}`);
      }
    }
  }
}

function checkTransitRoutes(data, stops, contractsDirectory) {
  validateTransitRoutes(data);
  const rules = readContract(contractsDirectory, 'editor-layers.json').bundleRules['5'].layers['transit-routes.json'];
  const stopIds = new Set((stops?.features ?? []).map(feature => feature.properties.stopId));
  for (const route of data.routes) validateRouteProperties(route, rules, stopIds);
}

function checkOneFile(filename, data, {contractsDirectory, python, linkTargets, files}) {
  if (filename === 'transit-network.json') {
    validateTransitNetwork(data);
    return;
  }
  if (filename === 'transit-routes.json') {
    checkTransitRoutes(data, files['transport-stops.geojson'], contractsDirectory);
    return;
  }
  if (filename === 'roads.geojson') {
    validateVersion5Roads(data, contractsDirectory);
    return;
  }
  validateV5Layer(data, filename, contractsDirectory, {linkTargets});
  if (filename === 'relief.geojson') checkRelief(data, {python});
}

function missingFiles(rules, files) {
  return Object.keys(rules.layers)
    .filter(filename => !Object.hasOwn(files, filename))
    .map(filename => `${filename}: missing version-5 file`);
}

// Returns every named problem over the supplied files. An empty result means all version-5 rules hold.
export function checkVersion5Files(files, {contractsDirectory, python, requireAllFiles = false} = {}) {
  requireFact(contractsDirectory, 'A contracts directory is required to check version-5 files');
  const rules = readContract(contractsDirectory, 'editor-layers.json').bundleRules['5'];
  const problems = requireAllFiles ? missingFiles(rules, files) : [];
  for (const filename of Object.keys(files)) {
    if (!rules.layers[filename]) problems.push(`${filename}: not in bundleRules["5"]`);
  }
  const linkTargets = {
    files: Object.fromEntries(Object.entries(files).map(([filename, data]) => [filename, idsIn(data)])),
    kinds: Object.fromEntries(Object.entries(files).map(([filename, data]) => [filename, kindsIn(data)]))
  };
  for (const [filename, data] of Object.entries(files)) {
    if (!rules.layers[filename]) continue;
    try {
      checkOneFile(filename, data, {contractsDirectory, python, linkTargets, files});
    } catch (error) {
      problems.push(`${filename}: ${error.message}`);
    }
  }
  return problems;
}

// Loads only filenames the version-5 rule set names, so an unrelated scratch file cannot enter a check.
export function loadVersion5Files(directory, rules) {
  const files = {};
  for (const filename of Object.keys(rules.layers)) {
    const fullPath = path.join(directory, filename);
    if (fs.existsSync(fullPath)) files[filename] = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
  }
  return files;
}

function optionValue(argv, flag) {
  const index = argv.indexOf(flag);
  if (index < 0) return undefined;
  const value = argv[index + 1];
  requireFact(value && !value.startsWith('--'), `${flag} needs a value`);
  return value;
}

function main() {
  const argv = process.argv.slice(2);
  const contractsDirectory = contractsDirectoryFrom(argv, 'checks.mjs');
  const positionals = argv.filter((argument, index) =>
    !argument.startsWith('--') && argv[index - 1] !== '--contracts-directory' &&
    argv[index - 1] !== '--python');
  requireFact(positionals.length === 1,
    'Usage: checks.mjs <version-5-directory> --contracts-directory <directory> [--python <path>]');
  const rules = readContract(contractsDirectory, 'editor-layers.json').bundleRules['5'];
  const files = loadVersion5Files(positionals[0], rules);
  const problems = checkVersion5Files(files, {
    contractsDirectory,
    python: optionValue(argv, '--python'),
    requireAllFiles: true
  });
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    process.exitCode = 1;
    return;
  }
  console.log(`Version-5 check passed for ${Object.keys(files).length} files.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
