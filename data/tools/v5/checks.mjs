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
const waterAreaKinds = ['lake', 'river', 'reservoir', 'pond', 'basin', 'water'];
const waterwayKinds = ['river', 'stream', 'canal', 'ditch', 'drain'];
const frameKinds = ['municipality', 'context', 'sea'];
const roadRecordKinds = new Set(['street', 'junction', 'restriction']);
const identityCopies = ['id', 'osm_id', 'footprintIndex'];
const linkTargetKinds = new Map([
  ['buildingEntityId', ['building']],
  ['greenAreaEntityId', greenKinds],
  ['riverEntityId', ['river']],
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
  requireFact(Array.isArray(values) && values.length >= minimum, `${label}: invalid ${field}`);
  for (const value of values) {
    requireFact(!positionProblem(value), `${label}: invalid ${field}: ${positionProblem(value)}`);
  }
  if (closedRing) {
    requireFact(
      values.length >= 4 && JSON.stringify(values[0]) === JSON.stringify(values.at(-1)),
      `${label}: unclosed polygon ring`
    );
  }
}

function validateGeometry(geometry, rules, label) {
  const isAllowed = geometry === null
    ? rules.geometries.includes('None')
    : rules.geometries.includes(geometry?.type);
  requireFact(isAllowed, `${label}: geometry type violates layer contract`);
  if (geometry === null) return;
  if (geometry.type === 'Point') {
    requireFact(!positionProblem(geometry.coordinates), `${label}: invalid geometry: not a WGS84 position`);
    return;
  }
  if (geometry.type === 'LineString') {
    validatePositions(geometry.coordinates, label, 'geometry');
    return;
  }
  if (geometry.type === 'Polygon') {
    for (const ring of geometry.coordinates) validatePositions(ring, label, 'geometry', {closedRing: true});
    const polygonProblem = geometryValidityProblem(geometry);
    requireFact(!polygonProblem, `${label}: invalid geometry: ${polygonProblem}`);
    return;
  }
  requireFact(geometry.type === 'MultiPolygon', `${label}: unsupported geometry`);
  for (const polygon of geometry.coordinates) {
    requireFact(Array.isArray(polygon) && polygon.length > 0, `${label}: invalid geometry coordinates`);
    for (const ring of polygon) validatePositions(ring, label, 'geometry', {closedRing: true});
  }
  const polygonProblem = geometryValidityProblem(geometry);
  requireFact(!polygonProblem, `${label}: invalid geometry: ${polygonProblem}`);
}

function validateValue(value, definition, label, field) {
  const problem = reason => `${label}: invalid ${field}: ${reason}`;
  if (definition.enum && !definition.enum.includes(value)) throw new Error(problem('unsupported value'));
  if (definition.forbiddenValues?.includes(value)) throw new Error(problem('forbidden value'));
  if (definition.ignoredCharactersPattern && typeof value === 'string') {
    const stripped = value.replace(new RegExp(definition.ignoredCharactersPattern, 'gu'), '');
    if (definition.forbiddenValues?.includes(stripped)) throw new Error(problem('forbidden value'));
  }
  if (definition.type === 'list' || definition.type === 'identifiers') {
    requireFact(Array.isArray(value), problem('not a list'));
    const invalidItem = value.find(item =>
      typeof item !== 'string' || (definition.maxLength && item.length > definition.maxLength));
    requireFact(invalidItem === undefined, problem('not a list of strings'));
  } else if (definition.maxLength && (typeof value !== 'string' || value.length > definition.maxLength)) {
    throw new Error(problem('wrong length or type'));
  }
  if (definition.type === 'integer' && !Number.isInteger(value)) throw new Error(problem('not an integer'));
  if (definition.type === 'number' && !Number.isFinite(value)) throw new Error(problem('not a number'));
  if (definition.type === 'boolean' && typeof value !== 'boolean') throw new Error(problem('not a boolean'));
  if (definition.type === 'position') requireFact(!positionProblem(value), problem('not a WGS84 position'));
  if (definition.type === 'positions') {
    requireFact(
      Array.isArray(value) && value.length >= 2 && value.every(item => !positionProblem(item)),
      problem('not a WGS84 line')
    );
  }
  if (definition.minimum !== undefined && value < definition.minimum) throw new Error(problem('below minimum'));
  if (definition.maximum !== undefined && value > definition.maximum) throw new Error(problem('above maximum'));
  if (definition.exclusiveMaximum !== undefined && value >= definition.exclusiveMaximum) {
    throw new Error(problem('at or above maximum'));
  }
  if (definition.multipleOf !== undefined && value % definition.multipleOf !== 0) {
    throw new Error(problem('not a multiple'));
  }
}

function hasAnyField(properties, fields) {
  return fields.some(field => properties[field] !== undefined);
}

function validatePresence(properties, field, definition, label) {
  const {kind} = properties;
  if ((definition.required === true || definition.requiredOnAdd === true ||
    definition.requiredForKinds?.includes(kind)) && properties[field] === undefined) {
    throw new Error(`${label}: missing ${field}`);
  }
  if (definition.requiredWithAny?.some(other => properties[other] !== undefined) &&
    properties[field] === undefined) {
    throw new Error(`${label}: ${field} is required with ${definition.requiredWithAny.join(', ')}`);
  }
  const kindRule = definition.requiredWithAnyForKinds;
  if (kindRule?.kinds.includes(kind) && hasAnyField(properties, kindRule.any) && properties[field] === undefined) {
    throw new Error(`${label}: ${field} is required with a stated ${kindRule.any.join(', ')}`);
  }
}

function validatePattern(value, definition, label, field) {
  if (!definition.pattern) return;
  if (definition.type === 'identifiers' || definition.type === 'list') {
    for (const item of value) {
      requireFact(typeof item === 'string' && new RegExp(definition.pattern).test(item), `${label}: invalid ${field}`);
    }
    return;
  }
  requireFact(typeof value === 'string' && new RegExp(definition.pattern).test(value), `${label}: invalid ${field}`);
}

function validateProperties(properties, label, filename, rules, preservedFields) {
  const allowed = new Set([...Object.keys(rules.properties), ...identityFields, ...preservedFields]);
  for (const field of Object.keys(properties)) {
    requireFact(allowed.has(field), `${label}: ${field} is not a version-5 ${filename} field`);
  }
  for (const field of identityCopies) {
    requireFact(!Object.hasOwn(properties, field), `${label}: ${field} copies entityId`);
  }
  for (const [field, definition] of Object.entries(rules.properties)) {
    validatePresence(properties, field, definition, label);
    const value = properties[field];
    if (value === undefined) continue;
    if (definition.allowedForKinds && !definition.allowedForKinds.includes(properties.kind)) {
      throw new Error(`${label}: ${field} belongs to another kind`);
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
    requireFact(allowed.has(field), `${label}: ${field} belongs to another kind`);
  }
}

function targetIdentifiers(reference, allIds, linkTargets) {
  if (reference === linkTargets.filename) return linkTargets.files?.[reference] ?? allIds;
  return linkTargets.files?.[reference] ?? linkTargets[reference];
}

function validateLinkTarget(field, value, label, linkTargets) {
  const targets = targetIdentifiers(linkTargets.reference, linkTargets.allIds, linkTargets);
  requireFact(targets?.has(value), `${label}: unresolved ${field} ${value} in ${linkTargets.reference}`);
  const targetKinds = linkTargets.kinds?.[linkTargets.reference];
  const namedKinds = linkTargetKinds.get(field);
  if (targetKinds?.has(value)) {
    const kind = targetKinds.get(value);
    if (namedKinds) {
      requireFact(namedKinds.includes(kind), `${label}: ${field} ${value} is not a ${namedKinds.join(' or ')}`);
    }
    if (roadLinkFields.has(field)) {
      requireFact(!roadRecordKinds.has(kind), `${label}: ${field} ${value} is not a road`);
    }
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
  const addGeometry = (kind, type) => kinds.set(kind, [...new Set([...(kinds.get(kind) ?? []), type])]);
  for (const kind of [...frameKinds, ...greenKinds, ...waterAreaKinds, 'protected-area']) {
    addGeometry(kind, 'Polygon');
    addGeometry(kind, 'MultiPolygon');
  }
  for (const kind of waterwayKinds) addGeometry(kind, 'LineString');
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
    requireFact(definition.enum?.includes(kind), `${label}: missing or unsupported kind`);
  }
  if (definition?.required === true && kind === undefined) {
    throw new Error(`${label}: missing or unsupported kind`);
  }
  if (rules.editableKinds && kind !== undefined && !rules.limitedKinds?.[kind] &&
    !rules.editableKinds.includes(kind)) {
    throw new Error(`${label}: ${kind} is not an editable kind`);
  }
  const allowedGeometry = kindGeometryByFilename(filename, rules)?.[kind];
  if (allowedGeometry) {
    requireFact(allowedGeometry.includes(geometry?.type), `${label}: ${kind} has the wrong geometry`);
  }
}

// Validate one pending layer: identity, geometry, every field rule, links and the within-file rules that need no other
// file. checkVersion5Files adds the cross-file and relief checks over the complete file set.
export function validateV5Layer(collection, filename, contractsDirectory, options = {}) {
  requireFact(contractsDirectory, `A contracts directory is required to validate ${filename}`);
  const rules = readContract(contractsDirectory, 'editor-layers.json').bundleRules['5'].layers[filename];
  requireFact(rules, `${filename} has no version-5 rules`);
  requireFact(collection?.entitySchemaVersion === 1, `${filename}: missing entitySchemaVersion`);
  validateSourceEntities(collection, {label: `version-5 ${filename}`, contractsDirectory});

  const allIds = new Set(collection.features.map(feature => feature.properties.entityId));
  const linkTargets = {...options.linkTargets, filename};
  const preservedFields = options.preservedFields ?? preservedFieldsByLayer.get(filename) ?? [];
  const entries = collection.features.map((feature, index) => {
    const label = `version-5 ${filename} feature ${index}`;
    requireFact(feature?.type === 'Feature', `${label}: invalid feature`);
    requireFact(feature.id === undefined, `${label}: Feature.id copies entityId`);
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
  validateBuiltInRules(filename, entries, linkTargets);
  return {
    status: 'passed',
    checkedFeatures: entries.length,
    rules: `editor-layers.json bundleRules.5 ${filename}`
  };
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
      requireFact(!seen.has(value), `version-5 feature ${feature.properties.entityId}: duplicate ${field} ${value}`);
      seen.set(value, true);
    }
  }
}

function checkOneAreaPerSettlement(entries, linkTargets) {
  const owners = new Map();
  for (const entry of entriesWithKind(entries, ['settlement-area'])) {
    const owner = entry.feature.properties.settlementEntityId;
    const ownerKinds = linkTargets.kinds?.['settlements.geojson'];
    requireFact(!ownerKinds || ownerKinds.get(owner) === 'settlement',
      `${entry.label}: settlementEntityId ${owner} is not a settlement`);
    requireFact(!owners.has(owner), `${entry.label}: a settlement has more than one area`);
    owners.set(owner, true);
  }
}

function checkSurface(entries, linkTargets) {
  const byId = new Map();
  for (const entry of entries) {
    const id = entry.feature.properties.entityId;
    byId.set(id, [...(byId.get(id) ?? []), entry]);
  }
  const greenIds = new Set(entriesWithKind(entries, greenKinds).map(entry =>
    entry.feature.properties.entityId));
  const shades = new Set();
  for (const entry of entries) checkSurfaceFeature(entry, byId, greenIds, shades, linkTargets);
  const frame = entriesWithKind(entries, frameKinds);
  for (let first = 0; first < frame.length; first += 1) {
    for (let second = first + 1; second < frame.length; second += 1) {
      checkSharedFrameBorder(frame[first], frame[second]);
    }
  }
  if (frame.length > 0) {
    const gapProblem = frameGapProblem(frame.map(entry => entry.feature.geometry));
    requireFact(!gapProblem, `${frame[0].label}: ${gapProblem}`);
  }
}

function checkSurfaceFeature(entry, byId, greenIds, shades, linkTargets) {
  const {properties, geometry, label} = entry.feature;
  if (properties.kind === 'shade') checkShade(entry, byId, greenIds, shades);
  if (waterAreaKinds.includes(properties.kind) && properties.riverEntityId !== undefined) {
    checkRiverLink(entry, byId, linkTargets);
  }
  if (waterwayKinds.includes(properties.kind)) {
    requireFact(geometry.type === 'LineString', `${label}: a waterway needs a LineString`);
  }
  if (properties.iconPoint !== undefined && properties.kind === 'lake') {
    requireFact(pointInGeometry(properties.iconPoint, geometry), `${label}: iconPoint is outside the lake`);
  }
  if (properties.kind === 'municipality') checkMunicipalityLabel(entry);
  if ([...greenKinds, 'protected-area'].includes(properties.kind)) checkLabelLine(entry);
}

function checkRiverLink(entry, byId, linkTargets) {
  const {properties, label} = entry.feature;
  const targetKinds = linkTargets.kinds?.['surface.geojson'];
  const isRiver = (byId.get(properties.riverEntityId) ?? []).some(target => kindOf(target) === 'river') ||
    targetKinds?.get(properties.riverEntityId) === 'river';
  requireFact(isRiver, `${label}: riverEntityId ${properties.riverEntityId} is not a river line`);
}

function checkMunicipalityLabel(entry) {
  const {properties, geometry, label} = entry.feature;
  requireFact(properties.labelPoint !== undefined, `${label}: a municipality needs a labelPoint`);
  requireFact(pointInGeometry(properties.labelPoint, geometry), `${label}: labelPoint is outside the municipality`);
}

function checkLabelLine(entry) {
  const {properties, geometry, label} = entry.feature;
  requireFact(Array.isArray(properties.labelLine) && properties.labelLine.length >= 2,
    `${label}: ${properties.kind} needs a stored labelLine`);
  requireFact(properties.labelLine.some(position => pointInGeometry(position, geometry)),
    `${label}: labelLine is outside ${properties.kind}`);
}

function checkShade(entry, byId, greenIds, shades) {
  const {properties, geometry, label} = entry.feature;
  requireFact(geometry.type === 'MultiPolygon', `${label}: a shade needs a MultiPolygon`);
  const areaId = properties.greenAreaEntityId;
  requireFact(greenIds.has(areaId), `${label}: greenAreaEntityId ${areaId} is not a green area`);
  requireFact(!shades.has(areaId), `${label}: at most one shade per green area: ${areaId}`);
  shades.add(areaId);
  for (const areaEntry of byId.get(areaId) ?? []) {
    requireFact(geometryInsideGeometry(geometry, areaEntry.feature.geometry),
      `${label}: shade is outside greenAreaEntityId ${areaId}`);
  }
}

function checkSharedFrameBorder(first, second) {
  requireFact(!geometriesOverlap(first.feature.geometry, second.feature.geometry),
    `${first.label}: shared borders overlap ${second.label}`);
  requireFact(!sharedBorderProblem(first.feature.geometry, second.feature.geometry),
    `${first.label}: shared borders differ from ${second.label}`);
}

function checkBuildings(entries) {
  const buildings = new Map(entriesWithKind(entries, ['building']).map(entry =>
    [entry.feature.properties.entityId, entry]));
  for (const entry of entries) checkBuildingFeature(entry, buildings);
}

function checkBuildingFeature(entry, buildings) {
  const {properties, geometry, label} = entry.feature;
  if (properties.kind === 'entrance') {
    const building = buildings.get(properties.buildingEntityId);
    requireFact(building !== undefined, `${label}: buildingEntityId ${properties.buildingEntityId} is not a building`);
    requireFact(pointOnGeometryOutline(geometry.coordinates, building.feature.geometry),
      `${label}: an entrance must lie on its building outline`);
  }
  if (geometry.type !== 'Polygon') return;
  if (properties.labelPoint !== undefined) {
    requireFact(pointInGeometry(properties.labelPoint, geometry), `${label}: labelPoint is outside the building`);
  }
  if (properties.iconPoint !== undefined) {
    requireFact(pointInGeometry(properties.iconPoint, geometry), `${label}: iconPoint is outside the building`);
  }
}

function checkBridges(entries) {
  for (let first = 0; first < entries.length; first += 1) {
    for (let second = first + 1; second < entries.length; second += 1) {
      requireFact(!geometriesOverlap(entries[first].feature.geometry, entries[second].feature.geometry),
        `${entries[first].label}: bridge decks overlap ${entries[second].label}`);
    }
  }
}

function validateBuiltInRules(filename, entries, linkTargets) {
  if (filename === 'surface.geojson') checkSurface(entries, linkTargets);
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
