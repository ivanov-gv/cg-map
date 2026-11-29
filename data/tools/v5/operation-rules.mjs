// What a version-5 editor changeset may do, read from the pending rule set. Version 2 names stored objects by identity;
// a new object keeps its changeset local ID only until the importer assigns the stored local identity.
import {geometryProblem} from '../changeset-geometry.mjs';
import {identityFields} from '../seed-v5/roads-shared.mjs';
import {preservedFieldsFor} from './checks.mjs';

const envelopeFields = new Set(['version', 'id', 'createdAt', 'author', 'reason', 'bases', 'operations', 'fieldItems']);
const operationFields = new Set(['filename', 'operation', 'reference', 'beforeFingerprint', 'before', 'after']);
const hashPattern = /^[a-f0-9]{64}$/;
export const localIdPattern = /^local:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isSameJSON = (first, second) => JSON.stringify(first) === JSON.stringify(second);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function refuse(message) {
  throw new Error(`Changeset refused: ${message}`);
}

function requireThat(condition, message) {
  if (!condition) refuse(message);
}

// The key one operation acts on, used both for duplicate detection and for resolving the stored snapshot.
export function targetKeyOf({operation, reference}) {
  if (operation === 'add') return `local:${reference.localId}`;
  if (reference.entityId !== undefined) return `entity:${reference.entityId}#${reference.entityPart ?? ''}`;
  return `index:${reference.featureIndex}`;
}

function checkReference(operation, filename) {
  const {operation: kind, reference} = operation;
  requireThat(isObject(reference), `${filename}: missing reference`);
  const keys = Object.keys(reference);
  if (kind === 'add') {
    requireThat(keys.length === 1 && keys[0] === 'localId', `${filename}: a new object needs only a local ID`);
    requireThat(localIdPattern.test(reference.localId), `${filename}: invalid local ID ${reference.localId}`);
    return;
  }
  const hasIdentity = keys.includes('entityId');
  const hasIndex = keys.includes('featureIndex');
  requireThat(hasIdentity !== hasIndex, `${filename}: name one existing object by identity or position`);
  const isRecord = filename === 'transit-routes.json';
  requireThat(isRecord ? hasIndex : hasIdentity, `${filename}: this file is named by ${isRecord ? 'position' : 'identity'}`);
  if (hasIdentity) {
    requireThat(keys.every(key => ['entityId', 'entityPart'].includes(key)), `${filename}: invalid identity reference`);
    requireThat(typeof reference.entityId === 'string' && reference.entityId.length > 0, `${filename}: invalid entity ID`);
    const {entityPart} = reference;
    requireThat(entityPart === undefined || (Number.isSafeInteger(entityPart) && entityPart >= 0),
      `${filename}: invalid entity part`);
  } else {
    requireThat(keys.length === 1 && Number.isSafeInteger(reference.featureIndex) && reference.featureIndex >= 0,
      `${filename}: invalid feature index`);
  }
}

// Reads only the envelope fields the version-2 schema allows, before a file or a rule is read.
export function checkV5Envelope(changeset) {
  requireThat(isObject(changeset), 'changeset is not an object');
  requireThat(changeset.version === 2, 'version 2 is required');
  const unknownField = Object.keys(changeset).find(field => !envelopeFields.has(field));
  requireThat(unknownField === undefined, `${unknownField} is not a changeset field`);
  for (const field of ['id', 'author', 'reason']) {
    requireThat(typeof changeset[field] === 'string' && changeset[field].trim().length > 0, `${field} is required`);
  }
  requireThat(Number.isFinite(Date.parse(changeset.createdAt)), 'createdAt is not a date');
  requireThat(Array.isArray(changeset.operations) && changeset.operations.length > 0, 'no operations');
  requireThat(isObject(changeset.bases), 'bases is required');
  requireThat(changeset.fieldItems === undefined || Array.isArray(changeset.fieldItems), 'fieldItems is not a list');
  const targets = new Set();
  for (const operation of changeset.operations) {
    const unknown = Object.keys(operation).find(field => !operationFields.has(field));
    requireThat(unknown === undefined, `${unknown} is not an operation field`);
    const {filename, operation: kind, before, beforeFingerprint, after} = operation;
    requireThat(/^[a-z][a-z-]*\.(geojson|json)$/.test(filename ?? ''), `unsafe source file ${filename}`);
    requireThat(['add', 'modify', 'delete'].includes(kind), `unsupported operation ${kind}`);
    checkReference(operation, filename);
    const isAdd = kind === 'add';
    requireThat(isAdd ? before === null && beforeFingerprint === null : isObject(before) && hashPattern.test(beforeFingerprint ?? ''),
      `${filename}: ${JSON.stringify(operation.reference)} has an invalid before state`);
    requireThat(kind === 'delete' ? after === null : isObject(after),
      `${filename}: ${JSON.stringify(operation.reference)} has an invalid after state`);
    requireThat(hashPattern.test(changeset.bases[filename] ?? ''), `${filename} has no base hash`);
    const target = targetKeyOf(operation);
    requireThat(!targets.has(target), `two operations target ${target}`);
    targets.add(target);
  }
}

function changedNames(before, after) {
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...names].filter(name => !isSameJSON(before[name], after[name]));
}

function checkAddedProperties(filename, rule, properties) {
  requireThat(isObject(properties), `${filename}: a new object needs properties`);
  const claimedIdentity = [...identityFields].find(field => Object.hasOwn(properties, field));
  requireThat(claimedIdentity === undefined, `${filename}: a new object must not claim ${claimedIdentity}`);
  if (filename === 'canyon-rims.geojson') {
    const derivedField = ['kind', 'method'].find(field => Object.hasOwn(properties, field));
    requireThat(derivedField === undefined, `${filename}: a new rim must not claim ${derivedField}`);
  }
  const allowed = new Set(Object.keys(rule.properties));
  const unknown = Object.keys(properties).find(field => !allowed.has(field));
  requireThat(unknown === undefined, `${filename}: ${unknown} is not a version-5 field`);
  for (const [field, definition] of Object.entries(rule.properties)) {
    requireThat((definition.required === true || definition.requiredOnAdd === true) ?
      properties[field] !== undefined : true, `${filename}: a new object needs ${field}`);
  }
}

function checkModifiedProperties(filename, rule, before, after, limits) {
  const changed = changedNames(before, after);
  requireThat(isSameJSON(before.kind, after.kind), `${filename}: kind is not editable`);
  for (const field of changed) {
    requireThat(!identityFields.has(field), `${filename}: ${field} is not editable`);
    const definition = rule.properties[field];
    requireThat(definition === undefined || definition.addOnly !== true, `${filename}: ${field} is add-only`);
    requireThat(definition !== undefined || preservedFieldsFor(filename).includes(field),
      `${filename}: ${field} is not editable`);
    requireThat(limits === undefined || limits.properties.includes(field),
      `${filename}: ${field} belongs to another kind`);
  }
}

function checkOperationShape(operation, rule) {
  const {filename, operation: kind, before, after} = operation;
  const beforeKind = before?.properties?.kind;
  const afterKind = after?.properties?.kind;
  const limited = rule.limitedKinds?.[beforeKind ?? afterKind];
  const allowedOperations = limited?.operations ?? rule.operations;
  requireThat(allowedOperations.includes(kind), `${kind} is not allowed in ${filename}`);
  const hasEditableKind = !rule.editableKinds ||
    rule.editableKinds.includes(beforeKind ?? afterKind) || limited !== undefined;
  requireThat(hasEditableKind, `${filename}: ${beforeKind ?? afterKind} is inspect-only`);
  if (kind === 'delete') {
    requireThat(after === null, `${filename}: a deletion has no after state`);
    return {limited};
  }
  requireThat(after.type === 'Feature', `${filename}: invalid feature`);
  const isRecord = filename === 'transit-routes.json';
  requireThat(isRecord || isObject(after.geometry), `${filename}: a feature needs a geometry field`);
  if (isSameJSON(before?.geometry, after.geometry)) return {limited};
  requireThat(limited === undefined || limited.geometry === true, `${filename}: geometry belongs to another kind`);
  const geometryIssue = geometryProblem(after.geometry, rule.geometries);
  requireThat(geometryIssue === null, `${filename}: ${geometryIssue}`);
  return {limited};
}

// Checks one operation against the pending rule set. Values and links are checked again over the complete written files.
export function checkV5Operation(operation, rules) {
  const {filename, operation: kind, before, after} = operation;
  const rule = rules.layers[filename];
  requireThat(rule !== undefined, `unknown source file ${filename}`);
  const {limited} = checkOperationShape(operation, rule);
  if (kind === 'delete') return;
  if (kind === 'add') {
    requireThat(after.id === undefined, `${filename}: a new feature must not claim a feature ID`);
    checkAddedProperties(filename, rule, after.properties);
    const derivedKind = rule.limitedKinds?.[after.properties.kind];
    requireThat(derivedKind === undefined, `${filename}: ${after.properties.kind} cannot be added`);
    return;
  }
  requireThat(isObject(before?.properties), `${filename}: missing before properties`);
  const changedFeatureFields = changedNames(before, after)
    .filter(field => !['geometry', 'properties'].includes(field));
  requireThat(changedFeatureFields.length === 0, `${filename}: ${changedFeatureFields[0]} is not editable`);
  checkModifiedProperties(filename, rule, before.properties, after.properties, limited);
}
