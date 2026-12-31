// The changeset is the only thing that leaves the Editor: reviewed facts by stable identity, and rough work from the
// field. Positions in a file, session keys and transit wrappers stay in here.
import {layerIdOfObject} from '../layers/shared/editor-layers.js';
import {operationProblem} from '../layers/shared/layer-rules.js';
import {objectName} from '../layers/shared/object-names.js';
import {entityKey} from '../source-data/object-identity.js';
import {featureOfSourceObject, sourceObjectOf, transitFile} from '../source-data/source-records.js';
import {featureFingerprint} from '../shared/hashing.js';
import {fieldItemProblem} from './field-items.js';

const changesetVersion = 3;

// Only a new transit record has to say which list it joins; any other object says so by its file.
const exportedReference = (filename, {operation, reference, after}) =>
  filename === transitFile && operation === 'add' ? {...reference, recordKind: after.recordKind} : reference;

function targetName(filename, {reference, before, after}) {
  const name = objectName(after ?? before, filename);
  return name === 'Unnamed' ? (reference.entityId ?? reference.localId) : name;
}

async function exportedOperation(filename, change, rules) {
  const problem = operationProblem({filename, ...change}, rules);
  if (problem) throw new Error(`${targetName(filename, change)}: ${problem}`);
  const before = sourceObjectOf(change.before);
  return {
    filename,
    operation: change.operation,
    reference: exportedReference(filename, change),
    beforeFingerprint: before ? await featureFingerprint(before) : null,
    before,
    after: sourceObjectOf(change.after)
  };
}

// Builds the reviewed changeset, or names the first object that the importer would refuse.
export async function buildChangeset(session, sources, {id, createdAt, author, reason}, rules) {
  const bases = {};
  const operations = [];
  for (const filename of session.changedFiles()) {
    bases[filename] = sources.get(filename).metadata.sha256;
    for (const change of session.changes(filename)) operations.push(await exportedOperation(filename, change, rules));
  }
  const fieldItems = session.fieldItems();
  const fieldWork = fieldItems.length > 0 ? {fieldItems} : {};
  return {version: changesetVersion, id, createdAt, author, reason, bases, operations, ...fieldWork};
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
const indexByEntityKey = source =>
  new Map(source.collection.features.map(({properties}, index) => [entityKey(properties), index]));

// The session key of the object that an operation names, or null when this snapshot does not have it.
function sessionKey({reference}, entityIndex) {
  if (reference.localId !== undefined) return reference.localId;
  const index = entityIndex.get(entityKey(reference));
  return index === undefined ? null : String(index);
}

// Stable identity does not replace checking that the current target still matches the reviewed state.
async function checkAgainstSnapshot({filename, reference, before, beforeFingerprint}, key, source) {
  const name = reference.entityId;
  requireImportable(key !== null, `${filename}: ${name} does not exist in this snapshot`);
  const current = sourceObjectOf(source.collection.features[Number(key)]);
  const isSameObject = JSON.stringify(current) === JSON.stringify(before);
  const isSameFingerprint = (await featureFingerprint(current)) === beforeFingerprint;
  requireImportable(isSameObject && isSameFingerprint, `${filename}: ${name} has changed`);
}

// The operation in the Editor's own terms: every object is a feature, transit records too.
function importedOperation(operation, key, source) {
  const {filename, reference} = operation;
  const current = operation.operation === 'add' ? null : source.collection.features[Number(key)];
  const recordKind = current?.recordKind ?? reference.recordKind;
  const after = operation.after && featureOfSourceObject(filename, operation.after, recordKind);
  if (operation.operation !== 'add') return {...operation, before: current, after};
  // A new object is found by its own entity ID here, so it carries the local ID that a changeset may leave out.
  const properties = {...after.properties, entityId: after.properties?.entityId ?? reference.localId};
  return {...operation, before: operation.before, after: {...after, properties}};
}

async function checkedOperation(operation, key, sources, rules) {
  const {filename, reference} = operation;
  if (operation.operation !== 'add') await checkAgainstSnapshot(operation, key, sources.get(filename));
  const imported = importedOperation(operation, key, sources.get(filename));
  const problem = operationProblem(imported, rules);
  requireImportable(!problem, `${filename} ${JSON.stringify(reference)}: ${problem}`);
  return imported;
}

function checkChangesetShape({version, operations, bases, fieldItems = []}, sources) {
  requireImportable(version === changesetVersion, 'unsupported changeset version');
  const hasContent = Array.isArray(operations) && operations.length + fieldItems.length > 0;
  requireImportable(hasContent, 'no operations');
  for (const {filename, reference} of operations) {
    requireImportable(sources.has(filename), `unknown source file ${filename}`);
    requireImportable(bases?.[filename], `${filename} has no base hash`);
    const isNamed = typeof (reference?.entityId ?? reference?.localId) === 'string';
    requireImportable(isNamed, `${filename}: an operation must name its object by a stable ID`);
  }
  for (const item of fieldItems) {
    const problem = fieldItemProblem(item, [...sources.keys()]);
    requireImportable(!problem, problem);
  }
}

// Work of several devices can come together as long as no object was changed on two of them.
function checkTargets(operations, keys, session) {
  const targets = operations.map(({filename}, index) => `${filename}:${keys[index]}`);
  requireImportable(new Set(targets).size === targets.length, 'two operations target the same feature');
  const touched = operations.find(({filename}, index) => keys[index] !== null && session.isChanged(filename, keys[index]));
  requireImportable(
    !touched,
    `an object of ${touched?.filename} was changed here too; export or discard the current changes first`
  );
}

// Resumes a reviewed changeset on this snapshot, with the same checks as the importer. Everything is checked before the
// first edit is recorded, so a refused file leaves the session untouched. What arrives is one step.
export async function importChangeset(changeset, session, sources, rules) {
  requireImportable(changeset !== null && typeof changeset === 'object', 'not a changeset');
  checkChangesetShape(changeset, sources);
  const {operations, fieldItems = []} = changeset;
  const filenames = [...new Set(operations.map(({filename}) => filename))];
  const entityIndexes = new Map(filenames.map(filename => [filename, indexByEntityKey(sources.get(filename))]));
  const keys = operations.map(operation => sessionKey(operation, entityIndexes.get(operation.filename)));
  checkTargets(operations, keys, session);
  const imported = [];
  for (const [index, operation] of operations.entries()) {
    imported.push(await checkedOperation(operation, keys[index], sources, rules));
  }
  const edits = imported.map(({filename, after}, index) => ({filename, key: keys[index], after}));
  const layerIds = [...new Set(imported.map(({filename, before, after}) => layerIdOfObject(filename, after ?? before)))];
  if (edits.length > 0) session.recordEdits(layerIds[0], edits, layerIds);
  fieldItems.forEach(item => session.saveFieldItem(item));
}
