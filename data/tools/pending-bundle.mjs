// Applies a pending-v6 editor changeset as reviewed facts, then validates the whole candidate before staging writes.
// The v6 rules and v3 contracts are supplied by the caller; this path never edits data/sources. See docs/runbooks/data.md.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {writeStaged} from './staged-directory.mjs';
import {changedFactNames, defaultIdentityFields, mergeOperation, sameValue} from './fact-merge.mjs';
import {
  pendingModel,
  validateEditorChangeset,
  validateEditorCorrections,
  validateEditorMergeReport,
  validatePendingBundle
} from './validate-pending-data.mjs';
import {contractsDirectoryFrom} from './contracts.mjs';

// The protected snapshot is this data package's own sources directory. In the monorepo that is data/sources;
// in a published package it is ../sources, not a monorepo-shaped sibling directory.
const packageSourcesDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../sources');
const ledgerFilename = 'editor-corrections.json';
const localIdPattern = /^local:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const warningCodes = new Map([
  ['editor-wins-over-upstream-change', 'editorWinsOverUpstreamChange'],
  ['editor-wins-over-upstream-deletion', 'editorWinsOverUpstreamDeletion'],
  ['upstream-deleted-object', 'editorWinsOverUpstreamDeletion'],
  ['editor-deletion-wins-over-upstream-change', 'editorWinsOverUpstreamChange'],
  ['editor-object-wins-over-upstream-object', 'editorWinsOverUpstreamChange'],
  ['upstream-object-missing', 'upstreamObjectMissing']
]);

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isFeature = value => value?.type === 'Feature' && isObject(value.properties);
const isFeatureCollection = document => document?.type === 'FeatureCollection' && Array.isArray(document.features);

function refuse(message) {
  return new Error(`Changeset refused: ${message}`);
}

function requireThat(condition, message) {
  if (!condition) throw refuse(message);
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (isObject(value)) {
    return Object.fromEntries(Object.keys(value).sort().map(name => [name, stableValue(value[name])]));
  }
  return value;
}

function valueWithoutVersion(value, feature) {
  if (!feature) {
    const record = {...value};
    delete record.entityVersion;
    return record;
  }
  const properties = {...value.properties};
  delete properties.entityVersion;
  return {...value, properties};
}

function contentVersion(value, feature) {
  return `sha256:${sha256(JSON.stringify(stableValue(valueWithoutVersion(value, feature))))}`;
}

function withoutIdentity(value) {
  return Object.fromEntries(Object.entries(value).filter(([name]) => !defaultIdentityFields.has(name)));
}

function objectFacts(value, feature) {
  return feature ? {geometry: value.geometry, ...withoutIdentity(value.properties)} : withoutIdentity(value);
}

// changedFactNames imported from fact-merge.

function locationsIn(document, model) {
  if (isFeatureCollection(document)) {
    return document.features.map((value, index) => ({
      collection: 'features',
      index,
      locationKey: `features:${index}`,
      value,
      entityId: value?.properties?.entityId,
      entityPart: value?.properties?.entityPart
    }));
  }
  const locations = [];
  for (const collectionName of model.recordCollections.values()) {
    for (const [index, value] of (document[collectionName] ?? []).entries()) {
      locations.push({
        collection: collectionName,
        index,
        locationKey: `${collectionName}:${index}`,
        value,
        entityId: value.entityId,
        entityPart: value.entityPart
      });
    }
  }
  return locations;
}

function sameReference(location, reference) {
  return (location.entityPart ?? undefined) === (reference.entityPart ?? undefined);
}

function findLocation(document, reference, model) {
  const matches = locationsIn(document, model).filter(location =>
    location.entityId === reference.entityId && sameReference(location, reference)
  );
  requireThat(matches.length <= 1, `${reference.entityId} names more than one pending object`);
  return matches[0] ?? null;
}

function normalizeObject(document, value, filename) {
  if (isFeatureCollection(document)) {
    requireThat(isFeature(value), `${filename}: a feature collection holds GeoJSON features`);
    return value;
  }
  requireThat(isObject(value), `${filename}: a normalized record must be an object`);
  return value;
}

function identityProperties(value, feature) {
  return feature ? value.properties : value;
}

function recordKindFor(value, model) {
  const recordKinds = [...model.recordCollections.keys()].filter(kind =>
    model.ajv.validate(`${model.transitSchema.$id}#/$defs/${kind}`, value)
  );
  requireThat(recordKinds.length === 1, `transit-routes record does not match exactly one published record schema`);
  return recordKinds[0];
}

function transitRuleFor(operation, model) {
  const isAddition = operation.operation === 'add';
  const recordKind = isAddition ? operation.reference.recordKind : recordKindFor(operation.before, model);
  const collectionName = model.recordCollections.get(recordKind);
  requireThat(collectionName !== undefined, `transit-routes has no collection for record kind ${recordKind}`);
  const rule = model.rules.layers['transit-routes.json'].records?.[recordKind];
  requireThat(rule !== undefined, `transit-routes has no editing rule for record kind ${recordKind}`);
  return {recordKind, collectionName, rule};
}

function verifyReferenceIdentity(operation, feature) {
  if (operation.operation === 'add') {
    requireThat(localIdPattern.test(operation.reference.localId), `${operation.filename}: invalid local ID`);
    return;
  }
  requireThat(feature ? isFeature(operation.before) : isObject(operation.before),
    `${operation.filename}: before state has the wrong object shape`);
  const beforeIdentity = identityProperties(operation.before, feature);
  requireThat(beforeIdentity.entityId === operation.reference.entityId, `${operation.filename}: reference does not match before.entityId`);
  requireThat(
    (beforeIdentity.entityPart ?? undefined) === (operation.reference.entityPart ?? undefined),
    `${operation.filename}: reference does not match before.entityPart`
  );
}

function newObjectProperties(value, feature, localId, filename) {
  const properties = feature ? value.properties : value;
  requireThat(properties.entityId === undefined || properties.entityId === localId,
    `${filename}: a new object must keep its local ID`);
  requireThat(properties.entityPart === undefined, `${filename}: a new object cannot claim an entity part`);
  requireThat(properties.sourceMemberships === undefined ||
    (Array.isArray(properties.sourceMemberships) && properties.sourceMemberships.length === 0),
  `${filename}: new object sourceMemberships must be empty`);
}

function withIdentity(value, feature, localId, isNew) {
  let result = value;
  if (isNew) {
    const properties = feature ? {...value.properties} : {...value};
    properties.entityId = localId;
    properties.sourceMemberships = [];
    if (feature) result = {...value, properties};
    else result = properties;
  }
  const properties = feature ? {...result.properties} : result;
  const version = contentVersion(result, feature);
  properties.entityVersion = version;
  return feature ? {...result, properties} : properties;
}

// A split entity has one logical content version across every part. Changing one part must update all parts together,
// but must not alter their source memberships or domain facts.
function allPartsOf(document, entityId, model) {
  return locationsIn(document, model).filter(location => location.entityId === entityId);
}

function setEntityVersion(value, feature, version) {
  if (feature) return {...value, properties: {...value.properties, entityVersion: version}};
  return {...value, entityVersion: version};
}

function updateSplitEntityVersions(document, entityId, editedValue, feature, model) {
  const parts = allPartsOf(document, entityId, model);
  const isSplitEntity = parts.length > 1 || parts.some(part =>
    identityProperties(part.value, feature).entityPart !== undefined
  );
  if (!isSplitEntity) return editedValue;
  const editedPart = editedValue === null
    ? null
    : parts.find(part => sameValue(part.value, editedValue) || part.value === editedValue);
  if (editedValue !== null && editedPart === undefined) return editedValue;
  const partsByKey = new Map(parts.map(part => [part.locationKey, part.value]));
  if (editedPart !== null) partsByKey.set(editedPart.locationKey, editedValue);
  const sortedParts = [...partsByKey.values()].sort((first, second) =>
    (identityProperties(first, feature).entityPart ?? 0) - (identityProperties(second, feature).entityPart ?? 0)
  );
  const logicalVersion = `sha256:${sha256(JSON.stringify(stableValue(sortedParts.map(part =>
    valueWithoutVersion(part, feature)))))}`;
  let result = editedValue;
  for (const part of parts) {
    const updated = setEntityVersion(partsByKey.get(part.locationKey), feature, logicalVersion);
    document[part.collection][part.index] = updated;
    if (editedPart !== null && part.locationKey === editedPart.locationKey) result = updated;
  }
  return result;
}

function withCurrentSourceMemberships(document, value, feature, entityId, model) {
  const survivingPart = allPartsOf(document, entityId, model)[0];
  if (survivingPart === undefined) return value;
  const properties = {
    ...identityProperties(value, feature),
    sourceMemberships: identityProperties(survivingPart.value, feature).sourceMemberships
  };
  return feature ? {...value, properties} : properties;
}

function positionProblem(value) {
  if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isFinite)) {
    return 'must be a two-coordinate position';
  }
  if (Math.abs(value[0]) > 180 || Math.abs(value[1]) > 90) return 'must be a WGS84 position';
  return null;
}

function propertyValueProblem(value, rule) {
  if (value === null && rule.allowsNull) return null;
  const type = rule.type;
  if (type === 'integer' || type === 'number') {
    const isValidNumber = type === 'integer' ? Number.isSafeInteger(value) : Number.isFinite(value);
    if (!isValidNumber) return `must be ${type === 'integer' ? 'a safe integer' : 'a number'}`;
    if (value < (rule.minimum ?? -Infinity)) return `is below ${rule.minimum}`;
    if (value > (rule.maximum ?? Infinity)) return `is above ${rule.maximum}`;
    if (rule.exclusiveMaximum !== undefined && value >= rule.exclusiveMaximum) return `must be below ${rule.exclusiveMaximum}`;
    if (rule.multipleOf && value % rule.multipleOf !== 0) return `must be a multiple of ${rule.multipleOf}`;
  } else if (type === 'boolean') {
    if (typeof value !== 'boolean') return 'must be true or false';
  } else if (type === 'position') {
    return positionProblem(value);
  } else if (type === 'positions') {
    if (!Array.isArray(value) || value.length < 2) return 'must contain at least two positions';
    const invalidPosition = value.map(positionProblem).find(Boolean);
    if (invalidPosition) return invalidPosition;
  } else if (type === 'list' || type === 'identifiers') {
    if (!Array.isArray(value)) return 'must be a list';
    const hasInvalidEntry = value.some(entry => typeof entry !== 'string' || entry.trim().length === 0 ||
      (rule.maxLength !== undefined && entry.length > rule.maxLength) ||
      (rule.pattern !== undefined && !new RegExp(rule.pattern).test(entry)));
    if (hasInvalidEntry) return 'contains an invalid list item';
  } else if (type === 'routeStops') {
    if (!Array.isArray(value) || value.length < 2) return 'must contain at least two route stops';
    const invalidStop = value.find(stop => {
      if (typeof stop === 'string') return stop.length === 0;
      return !isObject(stop) || !Object.hasOwn(stop, 'turn') || positionProblem(stop.turn) !== null;
    });
    if (invalidStop !== undefined) return 'contains an invalid route stop';
  } else if (typeof value !== 'string' || value.trim().length === 0) {
    return 'must be nonempty text';
  }

  if (typeof value === 'string' && rule.maxLength !== undefined && value.length > rule.maxLength) {
    return `is longer than ${rule.maxLength} characters`;
  }
  if (rule.enum && !rule.enum.includes(value)) return 'is not an allowed value';
  if (rule.pattern && typeof value === 'string' && !new RegExp(rule.pattern).test(value)) return 'has an unsupported format';
  if (rule.forbiddenValues && typeof value === 'string') {
    const ignoredCharacters = new RegExp(rule.ignoredCharactersPattern ?? '', 'g');
    const normalized = value.toLowerCase().replace(ignoredCharacters, '');
    if (rule.forbiddenValues.includes(normalized)) return 'is a placeholder, not a value';
  }
  return null;
}

function geometryRole(feature, layerRules) {
  const geometryType = feature.geometry?.type;
  for (const [role, types] of Object.entries(layerRules.geometriesForKinds?.[feature.properties?.kind] ?? {})) {
    if (types.includes(geometryType)) return role;
  }
  return undefined;
}

function checkFeatureProperties(operation, layerRules, beforeFeature, afterFeature) {
  const isAddition = operation.operation === 'add';
  const beforeProperties = beforeFeature?.properties ?? {};
  const afterProperties = afterFeature.properties;
  const kind = afterProperties.kind;
  const limitedRules = layerRules.limitedKinds?.[kind];
  const allowedProperties = new Set(limitedRules?.properties ?? Object.keys(layerRules.properties));
  const hasEditableKind = layerRules.editableKinds === undefined || layerRules.editableKinds.includes(kind) ||
    limitedRules !== undefined;
  requireThat(hasEditableKind,
    `${operation.filename}: ${kind} is not editable`);

  if (isAddition) {
    for (const name of Object.keys(afterProperties)) {
      requireThat(allowedProperties.has(name) || defaultIdentityFields.has(name),
        `${operation.filename}: ${name} is not editable`);
    }
  }

  const propertyNames = new Set([...Object.keys(beforeProperties), ...Object.keys(afterProperties)]);
  for (const name of propertyNames) {
    const changed = isAddition || !sameValue(beforeProperties[name], afterProperties[name]) ||
      beforeProperties.kind !== afterProperties.kind;
    if (!changed || defaultIdentityFields.has(name)) continue;
    const rule = layerRules.properties[name];
    requireThat(allowedProperties.has(name) && rule !== undefined && !rule.addOnly,
      `${operation.filename}: ${name} is not editable`);
    if (rule.allowedForKinds) {
      requireThat(rule.allowedForKinds.includes(kind), `${operation.filename}: ${name} is not allowed for ${kind}`);
    }
    if (rule.allowedGeometryRole) {
      requireThat(geometryRole(afterFeature, layerRules) === rule.allowedGeometryRole,
        `${operation.filename}: ${name} is not allowed for this geometry role`);
    }
    if (afterProperties[name] === undefined) continue;
    const valueProblem = propertyValueProblem(afterProperties[name], rule);
    requireThat(valueProblem === null, `${operation.filename}: ${name} ${valueProblem}`);
  }

  for (const [name, rule] of Object.entries(layerRules.properties)) {
    if (!allowedProperties.has(name)) continue;
    const value = afterProperties[name];
    const isRequiredForKind = rule.requiredForKinds?.includes(kind) ?? false;
    requireThat(!(rule.required || (isAddition && rule.requiredOnAdd) || isRequiredForKind) || value !== undefined,
      `${operation.filename}: ${name} is required`);
    const anyProperties = rule.requiredWithAny ?? [];
    const requiredForKinds = rule.requiredWithAnyForKinds;
    const isRequiredWithAny = anyProperties.some(property => afterProperties[property] !== undefined);
    const isRequiredForKindWithAny = requiredForKinds?.kinds.includes(kind) &&
      requiredForKinds.any.some(property => afterProperties[property] !== undefined);
    requireThat(!(isRequiredWithAny || isRequiredForKindWithAny) || value !== undefined,
      `${operation.filename}: ${name} is required with the related property`);
  }
  if (layerRules.requiredAny) {
    requireThat(layerRules.requiredAny.some(name => afterProperties[name] !== undefined),
      `${operation.filename}: one of ${layerRules.requiredAny.join(', ')} is required`);
  }
}

function checkFeatureOperation(operation, layerRules) {
  const feature = operation.operation !== 'add' ? operation.before : operation.after;
  requireThat(isFeature(feature), `${operation.filename}: before state is not a GeoJSON Feature`);
  const beforeFeature = operation.operation === 'modify' ? operation.before : null;
  const afterFeature = operation.operation === 'delete' ? null : operation.after;
  const kind = feature.properties?.kind;
  const limitedRules = layerRules.limitedKinds?.[kind];
  const allowedOperations = limitedRules?.operations ?? layerRules.operations;
  requireThat(allowedOperations.includes(operation.operation),
    `${operation.filename}: ${operation.operation} is not allowed for ${kind}`);
  if (operation.operation === 'delete') return;

  requireThat(isFeature(afterFeature), `${operation.filename}: an edited source object must be a GeoJSON Feature`);
  if (operation.operation === 'add') {
    const extraFeatureField = Object.keys(afterFeature).find(name => !['type', 'properties', 'geometry'].includes(name));
    requireThat(extraFeatureField === undefined, `${operation.filename}: a new feature cannot claim ${extraFeatureField}`);
  } else {
    const featureFields = new Set([...Object.keys(beforeFeature), ...Object.keys(afterFeature)]);
    for (const name of featureFields) {
      if (name === 'properties' || name === 'geometry') continue;
      requireThat(sameValue(beforeFeature[name], afterFeature[name]), `${operation.filename}: feature ${name} is not editable`);
    }
  }
  if (operation.operation === 'modify') {
    for (const field of defaultIdentityFields) {
      requireThat(sameValue(beforeFeature.properties[field], afterFeature.properties[field]),
        `${operation.filename}: ${field} is not editable`);
    }
  }
  if (limitedRules && !limitedRules.geometry) {
    requireThat(sameValue(beforeFeature?.geometry, afterFeature.geometry), `${operation.filename}: geometry is not editable for ${kind}`);
  }
  if (operation.operation === 'add') newObjectProperties(afterFeature, true, operation.reference.localId, operation.filename);
  checkFeatureProperties(operation, layerRules, beforeFeature, afterFeature);
  if (operation.operation === 'modify') {
    requireThat(changedFactNames(beforeFeature, afterFeature, true).length > 0,
      `${operation.filename}: a modify must change at least one domain fact`);
  }
}

function checkTransitOperation(operation, model) {
  const {recordKind, collectionName, rule} = transitRuleFor(operation, model);
  requireThat(rule.operations.includes(operation.operation),
    `${operation.filename}: ${operation.operation} is not allowed for ${recordKind}`);
  if (operation.operation === 'delete') return {recordKind, collectionName};

  const before = operation.operation === 'modify' ? operation.before : null;
  const after = operation.after;
  if (operation.operation === 'add') {
    newObjectProperties(after, false, operation.reference.localId, operation.filename);
    for (const name of Object.keys(after)) {
      requireThat(rule.properties[name] !== undefined || defaultIdentityFields.has(name),
        `${operation.filename}: ${name} is not editable for ${recordKind}`);
    }
  } else {
    for (const field of defaultIdentityFields) {
      requireThat(sameValue(before[field], after[field]), `${operation.filename}: ${field} is not editable`);
    }
    const names = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const name of names) {
      if (defaultIdentityFields.has(name) || sameValue(before[name], after[name])) continue;
      requireThat(rule.properties[name] !== undefined, `${operation.filename}: ${name} is not editable for ${recordKind}`);
    }
    requireThat(recordKindFor(after, model) === recordKind,
      `${operation.filename}: an edit cannot change a transit record kind`);
    requireThat(changedFactNames(before, after, false).length > 0,
      `${operation.filename}: a modify must change at least one domain fact`);
  }
  return {recordKind, collectionName};
}

function checkOperation(operation, model) {
  const {filename} = operation;
  const layerRules = model.rules.layers[filename];
  requireThat(layerRules !== undefined, `${filename}: not part of the pending v6 model`);
  if (filename === 'transit-routes.json') {
    const result = checkTransitOperation(operation, model);
    verifyReferenceIdentity(operation, false);
    return result;
  }
  requireThat(layerRules.operations.includes(operation.operation), `${operation.operation} is not allowed in ${filename}`);
  const feature = operation.operation !== 'add';
  verifyReferenceIdentity(operation, feature);
  checkFeatureOperation(operation, layerRules);
  return {recordKind: null, collectionName: 'features'};
}

function checkChangeset(changeset, contractsDirectory, allowRepeatedTargets) {
  validateEditorChangeset(changeset, {contractsDirectory});
  const model = pendingModel(contractsDirectory);
  requireThat(changeset.id !== 'pending-sources', 'changeset ID is reserved for pending sources');
  for (const filename of Object.keys(changeset.bases)) {
    requireThat(Object.hasOwn(model.rules.layers, filename), `${filename}: not part of the pending v6 model`);
  }
  const targets = new Set();
  const operationRules = new Map();
  for (const operation of changeset.operations) {
    requireThat(Object.hasOwn(changeset.bases, operation.filename), `${operation.filename} has no base hash`);
    const target = operation.operation === 'add'
      ? `${operation.filename}:add:${operation.reference.localId}`
      : `${operation.filename}:${operation.reference.entityId}#${operation.reference.entityPart ?? ''}`;
    requireThat(allowRepeatedTargets || !targets.has(target), `two operations target ${target}`);
    targets.add(target);
    operationRules.set(operation, checkOperation(operation, model));
  }
  return {model, operationRules};
}

function addToDocument(document, value, collectionName) {
  if (isFeatureCollection(document)) document.features.push(value);
  else {
    requireThat(Array.isArray(document[collectionName]), `${collectionName} is not a record collection`);
    document[collectionName].push(value);
  }
}

function replaceAt(document, location, value) {
  document[location.collection][location.index] = value;
}

function removeAt(document, location) {
  document[location.collection].splice(location.index, 1);
}

function applyModify(document, operation, {mode, filename, model, collectionName}) {
  const feature = isFeatureCollection(document);
  const currentLocation = findLocation(document, operation.reference, model);
  if (currentLocation && !feature) {
    requireThat(currentLocation.collection === collectionName, `${operation.reference.entityId} changed transit record kind`);
  }
  const current = currentLocation?.value ?? null;
  const before = normalizeObject(document, operation.before, filename);
  const after = normalizeObject(document, operation.after, filename);
  const merged = mergeOperation({operation: 'modify', before, after, current, mode, identityFields: defaultIdentityFields});
  if (merged.conflicts.length > 0 || merged.feature === null || sameValue(merged.feature, current)) {
    return {merged, current, applied: false, location: currentLocation};
  }
  const mergedValue = currentLocation === null
    ? withCurrentSourceMemberships(document, merged.feature, feature, operation.reference.entityId, model)
    : merged.feature;
  let value = withIdentity(mergedValue, feature, operation.reference.entityId, false);
  if (currentLocation === null) {
    const recordKind = feature ? null : recordKindFor(after, model);
    const collectionName = feature ? 'features' : model.recordCollections.get(recordKind);
    addToDocument(document, value, collectionName);
  } else {
    replaceAt(document, currentLocation, value);
  }
  // A restored split part and an edited existing part both need the same logical version across every part.
  value = updateSplitEntityVersions(document, operation.reference.entityId, value, feature, model);
  return {merged: {...merged, feature: value}, current, applied: true, location: currentLocation};
}

function applyAdd(document, operation, {mode, filename, model, collectionName}) {
  const feature = isFeatureCollection(document);
  const localId = operation.reference.localId;
  const currentLocation = findLocation(document, {entityId: localId}, model);
  if (currentLocation && !feature) {
    requireThat(currentLocation.collection === collectionName, `${localId} already exists in another transit record collection`);
  }
  const after = normalizeObject(document, operation.after, filename);
  const current = currentLocation?.value ?? null;
  const isNewObject = current === null;
  // A replayed addition over an existing local entity keeps that entity's upstream lineage; only new objects start
  // with empty memberships.
  const reviewedValue = isNewObject ? withIdentity(after, feature, localId, true) : after;
  const merged = mergeOperation({
    operation: 'add',
    after: reviewedValue,
    current,
    mode,
    identityFields: defaultIdentityFields
  });
  if (merged.conflicts.length > 0 || !merged.applied) {
    return {merged, current, applied: false, location: currentLocation};
  }
  // The version must describe the merged object: current lineage plus reviewed domain facts.
  let value = withIdentity(merged.feature, feature, localId, isNewObject);
  if (currentLocation) replaceAt(document, currentLocation, value);
  else addToDocument(document, value, feature ? 'features' : collectionName);
  value = updateSplitEntityVersions(document, localId, value, feature, model);
  return {merged: {...merged, feature: value}, current, applied: true, location: currentLocation};
}

function applyDelete(document, operation, {mode, filename, model, collectionName}) {
  const feature = isFeatureCollection(document);
  const location = findLocation(document, operation.reference, model);
  if (location && !feature) {
    requireThat(location.collection === collectionName, `${operation.reference.entityId} changed transit record kind`);
  }
  const current = location?.value ?? null;
  const before = normalizeObject(document, operation.before, filename);
  const merged = mergeOperation({operation: 'delete', before, current, mode, identityFields: defaultIdentityFields});
  if (merged.conflicts.length > 0 || !merged.applied) return {merged, current, applied: false, location};
  removeAt(document, location);
  updateSplitEntityVersions(document, operation.reference.entityId, null, feature, model);
  return {merged, current, applied: true, location};
}

function applyOperation(document, operation, options) {
  if (operation.operation === 'add') return applyAdd(document, operation, options);
  if (operation.operation === 'delete') return applyDelete(document, operation, options);
  return applyModify(document, operation, options);
}

function reportIdentity(operation) {
  return operation.operation === 'add'
    ? {entityId: operation.reference.localId}
    : operation.reference;
}

function conflictRecords(report, operation, changesetId) {
  const identity = reportIdentity(operation);
  return report.conflicts.map(conflict => ({
    filename: operation.filename,
    ...identity,
    fact: conflict.path,
    changesets: [changesetId, 'pending-sources'],
    message: `${conflict.path} changed since this review`
  }));
}

function warningRecords(report, operation) {
  const identity = reportIdentity(operation);
  return report.warnings.map(warning => {
    const isMissingUpstreamObject = warning.code === 'upstream-object-missing';
    const subject = warning.path === 'object' ? 'the object' : warning.path;
    const message = isMissingUpstreamObject
      ? 'The patch names an object that the current source does not hold.'
      : `${subject} keeps the editor's reviewed value`;
    return {
      filename: operation.filename,
      ...identity,
      code: warningCodes.get(warning.code),
      facts: warning.path === 'object' ? [] : [warning.path],
      message,
      blocking: false
    };
  });
}

function factsApplied(operation, result, document) {
  const feature = isFeatureCollection(document);
  if (operation.operation === 'delete') {
    const before = normalizeObject(document, operation.before, operation.filename);
    return Object.keys(objectFacts(before, feature));
  }
  if (operation.operation === 'add') {
    const value = withIdentity(normalizeObject(document, operation.after, operation.filename), feature, operation.reference.localId, true);
    return Object.keys(objectFacts(value, feature));
  }
  if (result.current === null) {
    return changedFactNames(operation.before, operation.after, feature);
  }
  return changedFactNames(result.current, result.merged.feature, feature);
}

function ledgerEntry(changeset, operation, appliedAt, appliedValue) {
  const after = operation.operation === 'add' ? appliedValue : operation.after;
  return {
    changeset: changeset.id,
    appliedAt,
    author: changeset.author,
    reason: changeset.reason,
    filename: operation.filename,
    operation: operation.operation,
    reference: operation.reference,
    beforeFingerprint: operation.beforeFingerprint,
    afterFingerprint: after === null ? null : sha256(JSON.stringify(after)),
    before: operation.before,
    after
  };
}

function readLedger(directory, contractsDirectory) {
  const file = path.join(directory, ledgerFilename);
  const ledger = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, 'utf8'))
    : {version: 1, corrections: []};
  requireThat(isObject(ledger) && ledger.version === 1 && Array.isArray(ledger.corrections),
    `${ledgerFilename} has an invalid shape`);
  return validateEditorCorrections(ledger, {contractsDirectory});
}

function ledgerWrite(directory, changeset, appliedOperations, appliedAt, contractsDirectory) {
  const ledger = readLedger(directory, contractsDirectory);
  requireThat(!ledger.corrections.some(correction => correction.changeset === changeset.id),
    `${changeset.id} is already in ${ledgerFilename}`);
  ledger.corrections.push(...appliedOperations.map(({operation, value}) =>
    ledgerEntry(changeset, operation, appliedAt, value)
  ));
  return [ledgerFilename, `${JSON.stringify(ledger, null, 2)}\n`];
}

function guardDirectory(directory) {
  const actual = fs.realpathSync(directory);
  const protectedSources = fs.realpathSync(packageSourcesDirectory);
  const isProtected = actual === protectedSources || actual.startsWith(`${protectedSources}${path.sep}`);
  requireThat(!isProtected, 'a pending-bundle changeset writes a pending directory, not the current source snapshot');
}

function reportFrom(applied, conflicts, warnings, contractsDirectory) {
  const report = {version: 1, applied, conflicts, warnings};
  validateEditorMergeReport(report, {contractsDirectory});
  return report;
}

function conflictFailure(conflicts, warnings, changesetId, contractsDirectory) {
  const report = reportFrom([], conflicts, warnings, contractsDirectory);
  const failure = refuse(`competing edits need review: ${conflicts.map(({filename, entityId, fact}) =>
    `${filename} ${entityId}: ${fact}`).join('; ')}`);
  failure.report = report;
  failure.hasUnrestoredFiles = false;
  return failure;
}

function readChangeset(filename) {
  return JSON.parse(fs.readFileSync(filename, 'utf8'));
}

function readChangesetDocuments(directory, filenames) {
  const documents = new Map();
  const originalText = new Map();
  for (const filename of filenames) {
    const file = path.join(directory, filename);
    requireThat(fs.existsSync(file), `${filename} does not exist in the pending bundle`);
    const text = fs.readFileSync(file, 'utf8');
    originalText.set(filename, text);
    try {
      const document = JSON.parse(text);
      requireThat(isObject(document), `${filename} is not a JSON object`);
      documents.set(filename, document);
    } catch (error) {
      if (error.message.startsWith('Changeset refused:')) throw error;
      throw refuse(`${filename} is not valid JSON: ${error.message}`);
    }
  }
  return {documents, originalText};
}

function mergeChangesetOperations(changeset, documents, operationRules, mode, model) {
  const applied = [];
  const conflicts = [];
  const warnings = [];
  const appliedOperations = [];
  for (const operation of changeset.operations) {
    const {filename} = operation;
    const document = documents.get(filename);
    const operationRule = operationRules.get(operation);
    const result = applyOperation(document, operation, {mode, filename, model, ...operationRule});
    conflicts.push(...conflictRecords(result.merged, operation, changeset.id));
    warnings.push(...warningRecords(result.merged, operation));
    if (!result.applied) continue;
    const facts = factsApplied(operation, result, document);
    applied.push({filename, ...reportIdentity(operation), facts: [...new Set(facts)]});
    appliedOperations.push({operation, value: result.merged.feature});
  }
  return {applied, conflicts, warnings, appliedOperations};
}

function prepareChangesetWrites({
  directory,
  changeset,
  filenames,
  documents,
  originalText,
  appliedOperations,
  now,
  recordCorrections,
  contractsDirectory
}) {
  const writes = [];
  const changedFiles = [];
  for (const filename of filenames) {
    const bytes = `${JSON.stringify(documents.get(filename), null, 2)}\n`;
    if (bytes === originalText.get(filename)) continue;
    writes.push([filename, bytes]);
    changedFiles.push(filename);
  }
  if (recordCorrections && appliedOperations.length > 0) {
    const ledgerFile = ledgerWrite(directory, changeset, appliedOperations, now, contractsDirectory);
    writes.push(ledgerFile);
    documents.set(ledgerFile[0], JSON.parse(ledgerFile[1]));
  }
  return {writes, changedFiles};
}

function writeChangesetAndCheck(directory, writes, contractsDirectory, checkFinalData) {
  const restore = writeStaged(directory, writes);
  try {
    const finalCheck = checkFinalData ?? ((target, options) =>
      validatePendingBundle(target, {contractsDirectory: options.contractsDirectory}));
    finalCheck(directory, {contractsDirectory});
  } catch (error) {
    const restoreNote = restore();
    const outcome = restoreNote ? 'reviewed files not fully restored' : 'reviewed files restored';
    const failure = refuse(`${outcome}: ${error.message}`, error);
    failure.hasUnrestoredFiles = Boolean(restoreNote);
    throw failure;
  }
}

// A changeset is fully validated in memory before the first staged write; final disk validation remains a rollback guard.
export function applyPendingChangeset(
  changeset,
  directory,
  {
    mode = 'local',
    now = new Date().toISOString(),
    contractsDirectory,
    checkFinalData,
    recordCorrections = true,
    allowRepeatedTargets = false
  } = {}
) {
  requireThat(mode === 'local' || mode === 'upstream', `unknown merge mode ${mode}`);
  const {model, operationRules} = checkChangeset(changeset, contractsDirectory, allowRepeatedTargets);
  guardDirectory(directory);
  const filenames = [...new Set(changeset.operations.map(({filename}) => filename))];
  const {documents, originalText} = readChangesetDocuments(directory, filenames);
  const merged = mergeChangesetOperations(changeset, documents, operationRules, mode, model);
  const {applied, conflicts, warnings, appliedOperations} = merged;
  if (conflicts.length > 0) throw conflictFailure(conflicts, warnings, changeset.id, contractsDirectory);

  const report = reportFrom(applied, conflicts, warnings, contractsDirectory);
  const {writes, changedFiles} = prepareChangesetWrites({
    directory,
    changeset,
    filenames,
    documents,
    originalText,
    appliedOperations,
    now,
    recordCorrections,
    contractsDirectory
  });
  validatePendingBundle(directory, {contractsDirectory, documents});
  if (writes.length > 0) writeChangesetAndCheck(directory, writes, contractsDirectory, checkFinalData);
  return {
    files: changedFiles,
    operations: changeset.operations.length,
    fieldItems: changeset.fieldItems?.length ?? 0,
    report
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const contractsDirectory = contractsDirectoryFrom(argv, 'pending-bundle.mjs');
  const positional = argv.filter((argument, index) =>
    argument !== '--contracts-directory' && argv[index - 1] !== '--contracts-directory'
  );
  if (positional.length !== 2) {
    throw new Error('Usage: pending-bundle.mjs <changeset.json> <pending-directory> --contracts-directory <directory>');
  }
  const summary = applyPendingChangeset(readChangeset(positional[0]), positional[1], {contractsDirectory});
  console.log(JSON.stringify(summary, null, 2));
}