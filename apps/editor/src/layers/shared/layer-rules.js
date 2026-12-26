import {changedGeometryProblem} from '../../geometry/changed-geometry.js';
import {geometryProblem, isValidCoordinate} from '../../geometry/geometry-validation.js';
import {kindOf} from '../../source-data/source-records.js';
import {identityFields} from '../../source-data/object-identity.js';
import {isSameJSON} from '../../shared/json.js';

// Local checks use the projected pinned rules, so an edit that the importer would refuse is refused here by name first.
// They mirror tools/pending-bundle.mjs of the pinned map-data; the importer stays final.
const newFeatureFields = ['type', 'recordKind', 'properties', 'geometry'];
const inspectOnlyReason = 'This object is inspect-only.';

// Reads the projected editing rules. A file without rules could never be exported, so fail at startup.
export function validateLayerRules(rules, sourceFiles) {
  if (rules?.version !== 3 || !rules.layers) throw new Error('Unsupported editing rules.');
  for (const filename of sourceFiles) {
    if (!rules.layers[filename]) throw new Error(`Editing rules do not cover ${filename}.`);
  }
  return rules;
}

function isForbiddenValue(value, propertyRule) {
  if (!propertyRule.forbiddenValues) return false;
  const ignoredCharacters = new RegExp(propertyRule.ignoredCharactersPattern ?? '', 'g');
  return propertyRule.forbiddenValues.includes(value.toLowerCase().replace(ignoredCharacters, ''));
}

function textProblem(name, value, propertyRule) {
  if (typeof value !== 'string' || value.trim().length === 0) return `${name} must be nonempty text`;
  if (propertyRule.maxLength && value.length > propertyRule.maxLength) return `${name} is too long`;
  if (propertyRule.enum && !propertyRule.enum.includes(value)) return `${name} is not an allowed value`;
  if (propertyRule.pattern && !new RegExp(propertyRule.pattern).test(value)) return `${name} has an unsupported format`;
  return isForbiddenValue(value, propertyRule) ? `${name} is a placeholder, not a value` : null;
}

function numberProblem(name, value, propertyRule) {
  const isRightType = propertyRule.type === 'integer' ? Number.isSafeInteger(value) : Number.isFinite(value);
  if (!isRightType) return `${name} must be ${propertyRule.type === 'integer' ? 'a whole number' : 'a number'}`;
  if (value < (propertyRule.minimum ?? -Infinity)) return `${name} is below ${propertyRule.minimum}`;
  if (value > (propertyRule.maximum ?? Infinity)) return `${name} is above ${propertyRule.maximum}`;
  if (value >= (propertyRule.exclusiveMaximum ?? Infinity)) return `${name} must be below ${propertyRule.exclusiveMaximum}`;
  const isOnStep = !propertyRule.multipleOf || value % propertyRule.multipleOf === 0;
  return isOnStep ? null : `${name} must be a multiple of ${propertyRule.multipleOf}`;
}

function listProblem(name, value, propertyRule) {
  const isAllowedEntry = entry => textProblem(name, entry, propertyRule) === null;
  return Array.isArray(value) && value.every(isAllowedEntry) ? null : `${name} must be a list of nonempty texts`;
}

function identifiersProblem(name, value, propertyRule) {
  const isIdentifier = entry => typeof entry === 'string' && new RegExp(propertyRule.pattern).test(entry);
  return Array.isArray(value) && value.every(isIdentifier) ? null : `${name} must be a list of object IDs`;
}

function positionsProblem(name, value) {
  const isLine = Array.isArray(value) && value.length >= 2 && value.every(isValidCoordinate);
  return isLine ? null : `${name} needs at least two positions`;
}

export const isTurnPoint = stop => typeof stop === 'object' && stop !== null && Object.hasOwn(stop, 'turn');

// A route passes stops, named by the ID of their place, and turn points that force it along a street.
function routeStopsProblem(name, value) {
  const isRouteStop = stop =>
    isTurnPoint(stop) ? isValidCoordinate(stop.turn) : typeof stop === 'string' && stop.length > 0;
  if (!Array.isArray(value) || !value.every(isRouteStop)) return `${name} has an invalid stop`;
  const servedStops = value.filter(stop => !isTurnPoint(stop));
  return servedStops.length < 2 ? `${name} needs at least two stops` : null;
}

const problemByType = {
  integer: numberProblem,
  number: numberProblem,
  boolean: (name, value) => (typeof value === 'boolean' ? null : `${name} must be yes or no`),
  list: listProblem,
  identifiers: identifiersProblem,
  position: (name, value) => (isValidCoordinate(value) ? null : `${name} must be a position on the map`),
  positions: positionsProblem,
  routeStops: routeStopsProblem
};

export const propertyValueProblem = (name, value, propertyRule) =>
  (problemByType[propertyRule.type] ?? textProblem)(name, value, propertyRule);

// What the rules allow for one object: the rule of its file, narrowed to its transit record list or its limited kind.
export function objectRule(fileRule, feature) {
  const record = fileRule.records?.[feature.recordKind];
  if (record) return {...fileRule, operations: record.operations, properties: record.properties};
  const limits = fileRule.limitedKinds?.[kindOf(feature)];
  if (!limits) return fileRule;
  const listedProperties = Object.entries(fileRule.properties).filter(([name]) => limits.properties.includes(name));
  return {
    ...fileRule,
    operations: limits.operations,
    isShapeLocked: !limits.geometry,
    properties: Object.fromEntries(listedProperties)
  };
}

// Which part an object plays by its shape: a river is an area where it is wide, and a line elsewhere.
export function geometryRoleOf(feature, rule) {
  const typesByRole = rule.geometriesForKinds?.[kindOf(feature)] ?? {};
  const geometryType = feature.geometry?.type ?? 'None';
  return Object.keys(typesByRole).find(role => typesByRole[role].includes(geometryType));
}

// Whether an object like this one may have a property at all.
export function isPropertyAllowed(propertyRule, feature, rule) {
  const isAllowedKind = !propertyRule.allowedForKinds || propertyRule.allowedForKinds.includes(kindOf(feature));
  const isAllowedRole =
    !propertyRule.allowedGeometryRole || geometryRoleOf(feature, rule) === propertyRule.allowedGeometryRole;
  return isAllowedKind && isAllowedRole;
}

export function isPropertyRequired(propertyRule, feature, isNew = false) {
  const isRequiredForKind = propertyRule.requiredForKinds?.includes(kindOf(feature)) ?? false;
  return Boolean(propertyRule.required) || isRequiredForKind || (isNew && Boolean(propertyRule.requiredOnAdd));
}

// The rules of the facts that this object may have, by name, each with whether it must be stated.
export function propertyRulesOf(feature, fileRule, isNew) {
  const rule = objectRule(fileRule, feature);
  const allowedRules = Object.entries(rule.properties).filter(([, propertyRule]) =>
    isPropertyAllowed(propertyRule, feature, rule)
  );
  return Object.fromEntries(
    allowedRules.map(([name, propertyRule]) => [
      name,
      {...propertyRule, required: isPropertyRequired(propertyRule, feature, isNew)}
    ])
  );
}

// An object without the facts that its kind does not have, for when its kind was changed.
export function withFactsOfItsKind(feature, fileRule) {
  const rule = objectRule(fileRule, feature);
  const isKept = ([name]) => !rule.properties[name] || isPropertyAllowed(rule.properties[name], feature, rule);
  return {...feature, properties: Object.fromEntries(Object.entries(feature.properties).filter(isKept))};
}

// Why the source of an object keeps it from having another kind, or null. The importer asks of a new kind whether it may
// have every fact that the source states, and refuses one that it may not have even where the edit takes it out.
function newKindProblem(feature, rule, before) {
  if (before === null || kindOf(before) === kindOf(feature)) return null;
  const isAccepted = name => {
    if (identityFields.includes(name)) return true;
    const propertyRule = rule.properties[name];
    return Boolean(propertyRule) && !propertyRule.addOnly && isPropertyAllowed(propertyRule, feature, rule);
  };
  const refusedName = Object.keys(before.properties).find(name => !isAccepted(name));
  return refusedName ? `the source has ${refusedName}, which is not allowed for ${kindOf(feature)}, so the kind must stay` : null;
}

// Returns why the properties of this feature cannot be recorded, or null. A value equal to the source's stands as it is,
// unless the kind that it depends on changed.
export function propertyProblem(feature, rule, before = null) {
  const kindProblem = newKindProblem(feature, rule, before);
  if (kindProblem) return kindProblem;
  const isSameKind = before !== null && kindOf(before) === kindOf(feature);
  for (const [name, propertyRule] of Object.entries(rule.properties)) {
    const value = feature.properties[name];
    if (value === undefined) {
      if (isPropertyRequired(propertyRule, feature, before === null)) return `${name} is required`;
      continue;
    }
    if (isSameKind && isSameJSON(value, before.properties[name])) continue;
    if (!isPropertyAllowed(propertyRule, feature, rule)) return `${name} is not allowed for ${kindOf(feature)}`;
    const problem = propertyValueProblem(name, value, propertyRule);
    if (problem) return problem;
  }
  const hasRequiredAny = !rule.requiredAny || rule.requiredAny.some(name => feature.properties[name] !== undefined);
  return hasRequiredAny ? null : `Say what it is: one of ${rule.requiredAny.join(', ')} is required`;
}

const isListedKind = (feature, rule) => rule.editableKinds.includes(kindOf(feature));

function geometriesForFeature(feature, rule) {
  const typesByRole = rule.geometriesForKinds?.[kindOf(feature)];
  return typesByRole ? Object.values(typesByRole).flat() : rule.geometries;
}

// Whether an object like this one has a place on the map at all. A street and a transport record have none.
export const needsShape = (feature, fileRule) =>
  !geometriesForFeature(feature, objectRule(fileRule, feature)).includes('None');

// Returns why the shape of a working feature cannot be recorded, or null. before is its source state, if it has one: only
// what an edit changed is judged, so an outline of thousands of points stays quick to check.
export function shapeProblem(feature, fileRule, before = null) {
  const allowedTypes = geometriesForFeature(feature, objectRule(fileRule, feature));
  // A shape that the edit left alone can still be wrong for the kind that the object has now.
  const isAllowedType = allowedTypes.includes(feature.geometry?.type ?? 'None');
  return before && isAllowedType
    ? changedGeometryProblem(before.geometry, feature.geometry, allowedTypes)
    : geometryProblem(feature.geometry, allowedTypes);
}

// Returns why a working feature cannot be recorded, or null.
export const featureProblem = (feature, fileRule, before = null) =>
  shapeProblem(feature, fileRule, before) ?? propertyProblem(feature, objectRule(fileRule, feature), before);

// Only listed properties and the geometry may differ, so unknown fields, attribution and identity survive.
function lockedFieldProblem(before, after, fileRule) {
  const rule = objectRule(fileRule, before);
  const featureFields = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const name of featureFields) {
    const isEditable = name === 'properties' || (name === 'geometry' && !rule.isShapeLocked);
    if (!isEditable && !isSameJSON(before[name], after[name])) return `feature ${name} is not editable`;
  }
  const names = new Set([...Object.keys(before.properties), ...Object.keys(after.properties)]);
  for (const name of names) {
    const propertyRule = Object.hasOwn(rule.properties, name) ? rule.properties[name] : null;
    const isEditable = propertyRule && !propertyRule.addOnly;
    if (!isEditable && !isSameJSON(before.properties[name], after.properties[name])) return `${name} is not editable`;
  }
  return isListedKind(before, fileRule) ? null : 'this kind is inspect-only';
}

// A new feature claims nothing beyond what the rules list, so it can never pass for an imported upstream fact.
function addedFeatureProblem({reference, before, after}, fileRule) {
  const {localId} = reference;
  if (typeof localId !== 'string' || !localId.startsWith('local:')) return 'a new feature needs a local ID';
  if (before !== null) return 'a new feature has no before state';
  if (after.properties.entityId !== localId) return 'a new feature must use its local ID as its entity ID';
  const unlistedField = Object.keys(after).find(name => !newFeatureFields.includes(name));
  if (unlistedField) return `a new feature must not claim a feature ${unlistedField}`;
  if (!isListedKind(after, fileRule)) return 'this kind is inspect-only';
  const {properties} = objectRule(fileRule, after);
  // The importer takes a fact that only an import may state from no one else, a new object included.
  const isClaimable = name => name === 'entityId' || (Object.hasOwn(properties, name) && !properties[name].addOnly);
  const unlistedName = Object.keys(after.properties).find(name => !isClaimable(name));
  return unlistedName ? `a new feature must not claim ${unlistedName}` : null;
}

// Returns why one changeset operation is not allowed by the rules of its file, or null. before and after are features.
export function operationProblem(operation, rules) {
  const {filename, operation: operationKind, before, after} = operation;
  const fileRule = rules.layers[filename];
  if (!fileRule) return 'unknown source file';
  const {operations} = objectRule(fileRule, before ?? after);
  if (!operations.includes(operationKind)) return `${operationKind} is not allowed`;
  if (operationKind === 'delete') return after === null ? null : 'a deletion has no after state';
  if (after?.type !== 'Feature' || !after.properties) return 'invalid feature';
  const identityProblem =
    operationKind === 'add' ? addedFeatureProblem(operation, fileRule) : lockedFieldProblem(before, after, fileRule);
  return identityProblem ?? featureProblem(after, fileRule, before);
}

// Whether this file allows any edit at all, and if not, why. The reason is shown to the editor.
export function layerLockReason(rule) {
  return rule.operations.length ? null : (rule.readOnlyReason ?? inspectOnlyReason);
}

// What an existing feature allows. Kinds and geometries outside the rules stay inspect-only.
export function featureCapabilities(feature, fileRule) {
  const rule = objectRule(fileRule, feature);
  const isListedShape = geometriesForFeature(feature, rule).includes(feature.geometry?.type ?? 'None');
  const isAllowed = isListedShape && isListedKind(feature, fileRule);
  const canModify = isAllowed && rule.operations.includes('modify');
  return {
    canModify,
    canReshape: canModify && !rule.isShapeLocked && feature.geometry !== null,
    canDelete: isAllowed && rule.operations.includes('delete'),
    lockReason: canModify ? null : (rule.inspectOnlyReason ?? rule.readOnlyReason ?? inspectOnlyReason)
  };
}
