import {layerIdOfFile} from '../layers/shared/editor-layers.js';
import {fieldItemProblem} from './field-items.js';
import {featureFingerprint} from '../shared/hashing.js';
import {operationProblem} from '../layers/shared/layer-rules.js';
import {objectName} from '../layers/shared/object-names.js';

const latestVersion = 3;
const readableVersions = [2, latestVersion];
const entityKey = ({entityId, entityPart}) => `${entityId}#${entityPart ?? ''}`;

function stableReference(filename, operation, reference, before) {
  if (operation === 'add') {
    if (filename === 'transit-routes.json') {
      // shortcut: the UI adds only lines, map each record kind if other transit additions are introduced.
      return {...reference, recordKind: 'line'};
    }
    return reference;
  }
  const {entityId, entityPart} = before?.properties ?? {};
  if (typeof entityId !== 'string') throw new Error(`${filename}: changed source object has no stable entityId`);
  return entityPart === undefined ? {entityId} : {entityId, entityPart};
}

// V3 carries new identity in reference.localId; local place origin is empty source membership.
function exportedAfter(filename, operation, after) {
  if (operation !== 'add' || filename === 'transit-routes.json') return after;
  const properties = {...after.properties};
  delete properties.id;
  if (filename === 'places.geojson') delete properties.source;
  return {...after, properties};
}

// Builds a v3 export: object positions stay private to this session, and field items stay in its local draft.
export async function buildChangeset(session, sources, {id, createdAt, author, reason}, rules, levels) {
  const bases = {};
  const operations = [];
  for (const filename of session.changedFiles()) {
    bases[filename] = sources.get(filename).metadata.sha256;
    for (const {operation, reference, before, after} of session.changes(filename)) {
      const beforeFingerprint = before ? await featureFingerprint(before) : null;
      const changesetReference = stableReference(filename, operation, reference, before);
      const operationForValidation = {
        filename,
        operation,
        reference: changesetReference,
        beforeFingerprint,
        before,
        after
      };
      const problem = rules && operationProblem(operationForValidation, rules, levels);
      if (problem) {
        const name = objectName(after ?? before, filename);
        const target = name === 'Unnamed' ? (reference.entityId ?? reference.localId ?? filename) : name;
        throw new Error(`${target}: ${problem}`);
      }
      operations.push({...operationForValidation, after: exportedAfter(filename, operation, after)});
    }
  }
  return {version: latestVersion, id, createdAt, author, reason, bases, operations};
}

// A plain GeoJSON view of one changed file for GIS inspection. It never replaces a source file.
export function materializedLayer(session, filename) {
  const features = session.workingEntries(filename).map(({feature}) => feature);
  return {type: 'FeatureCollection', features};
}

function requireImportable(condition, message) {
  if (!condition) throw new Error(`Import refused: ${message}`);
}

// Position of every object of a file by its source identity, built once per imported file.
function indexByEntityKey(source) {
  return new Map(source.collection.features.map(({properties}, index) => [entityKey(properties), index]));
}

// The session key of the object an operation names, or null when this snapshot does not have it.
function sessionKey({reference}, entityIndex) {
  if (reference?.localId !== undefined) return reference.localId;
  const index = reference?.entityId === undefined ? reference?.featureIndex : entityIndex.get(entityKey(reference));
  return index === undefined ? null : String(index);
}

// Stable identity does not replace checking that the current target still matches the reviewed state.
async function checkAgainstSnapshot({filename, reference, before, beforeFingerprint}, key, source) {
  const name = reference.entityId ?? `feature ${reference.featureIndex}`;
  const current = source.collection.features[key];
  requireImportable(current, `${filename}: ${name} does not exist in this snapshot`);
  const isSameFeature = JSON.stringify(current) === JSON.stringify(before);
  const isSameFingerprint = (await featureFingerprint(current)) === beforeFingerprint;
  requireImportable(isSameFeature && isSameFingerprint, `${filename}: ${name} has changed`);
}

async function checkOperation(operation, key, sources, rules, levels) {
  const {filename, operation: operationKind, reference} = operation;
  requireImportable(rules.layers[filename], `unknown source file ${filename}`);
  if (operationKind !== 'add') await checkAgainstSnapshot(operation, key, sources.get(filename));
  const problem = operationProblem(operation, rules, levels);
  requireImportable(!problem, `${filename} ${JSON.stringify(reference)}: ${problem}`);
}

// Resumes a reviewed changeset on this snapshot, with the same checks as the importer. Everything is checked before the
// first edit is recorded, so a refused file leaves the session untouched. What arrives is one step.
export async function importChangeset(changeset, session, sources, rules, levels) {
  requireImportable(readableVersions.includes(changeset?.version), 'unsupported changeset version');
  const {operations, bases} = changeset;
  const fieldItems = changeset.fieldItems ?? [];
  const hasContent = Array.isArray(operations) && operations.length + fieldItems.length > 0;
  requireImportable(hasContent, 'no operations');
  const positionalV3Reference = operations.find(
    ({reference}) => changeset.version === latestVersion && reference?.featureIndex !== undefined
  );
  requireImportable(!positionalV3Reference, 'v3 references must use stable entity IDs');
  const entityIndexByFile = new Map();
  const positionBoundFiles = new Set(
    operations.filter(({reference}) => reference?.featureIndex !== undefined).map(({filename}) => filename)
  );
  for (const [filename, base] of Object.entries(bases ?? {})) {
    const sameRevision = sources.get(filename)?.metadata.sha256 === base;
    requireImportable(sameRevision || !positionBoundFiles.has(filename), `${filename} differs from this snapshot`);
  }
  for (const {filename} of operations) {
    requireImportable(bases?.[filename], `${filename} has no base hash`);
    requireImportable(sources.has(filename), `unknown source file ${filename}`);
    if (!entityIndexByFile.has(filename)) entityIndexByFile.set(filename, indexByEntityKey(sources.get(filename)));
  }
  const keys = operations.map(operation => sessionKey(operation, entityIndexByFile.get(operation.filename)));
  const targets = operations.map(({filename}, index) => `${filename}:${keys[index]}`);
  requireImportable(new Set(targets).size === targets.length, 'two operations target the same feature');
  // Work of several devices can come together as long as no object was changed on two of them.
  const touched = operations.find(({filename}, index) => session.isChanged(filename, keys[index]));
  requireImportable(
    !touched,
    `an object of ${touched?.filename} was changed here too; export or discard the current changes first`
  );
  for (const [index, operation] of operations.entries()) {
    await checkOperation(operation, keys[index], sources, rules, levels);
  }
  for (const item of fieldItems) {
    const problem = fieldItemProblem(item, [...sources.keys()]);
    requireImportable(!problem, problem);
  }
  const edits = operations.map(({filename, after}, index) => ({filename, key: keys[index], after}));
  const layerIds = [...new Set(operations.map(({filename}) => layerIdOfFile(filename)))];
  if (edits.length > 0) session.recordEdits(layerIds[0], edits, layerIds);
  fieldItems.forEach(item => session.saveFieldItem(item));
}
