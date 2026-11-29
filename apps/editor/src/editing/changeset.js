import {layerIdsForFile} from '../layers/shared/editor-layers.js';
import {fieldItemProblem} from './field-items.js';
import {featureFingerprint} from '../shared/hashing.js';
import {resultProblemForEdits} from '../layers/shared/layer-behaviors.js';
import {operationProblem} from '../layers/shared/layer-rules.js';
import {registerVersion5Behaviors} from '../layers/shared/version5-behaviors.js';

// Import is another entry point to the same result checks Apply and history use. A Node-side import needs the version 5
// hooks too; the app registers them at startup, and registering twice only replaces the same entries.
registerVersion5Behaviors();

const latestVersion = 2;
const readableVersions = [1, latestVersion];
const entityKey = ({entityId, entityPart}) => `${entityId}#${entityPart ?? ''}`;

// An object with source identity is named by it, so the change still applies after others of its file changed. Objects
// without one, such as a route, keep their position in this snapshot.
function exportedReference(reference, before) {
  const {entityId, entityPart} = before?.properties ?? {};
  if (entityId === undefined) return reference;
  return entityPart === undefined ? {entityId} : {entityId, entityPart};
}

// Builds the reviewable export described by the editor-changeset schema, in the version that the importer of these rules
// reads.
export async function buildChangeset(session, sources, {id, createdAt, author, reason}, rules = {version: latestVersion}) {
  const fieldItems = session.fieldItems();
  // Earlier changesets have no field items.
  const version = fieldItems.length > 0 ? latestVersion : Math.min(rules.version, latestVersion);
  const bases = {};
  const operations = [];
  for (const filename of session.changedFiles()) {
    bases[filename] = sources.get(filename).metadata.sha256;
    for (const {operation, reference, before, after} of session.changes(filename)) {
      const beforeFingerprint = before ? await featureFingerprint(before) : null;
      const exported = version === 1 ? reference : exportedReference(reference, before);
      operations.push({filename, operation, reference: exported, beforeFingerprint, before, after});
    }
  }
  const changeset = {version, id, createdAt, author, reason, bases, operations};
  return fieldItems.length > 0 ? {...changeset, fieldItems} : changeset;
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

// A revision-bound reference means nothing unless the feature is still exactly what the changeset recorded.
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
function checkProposedResult(session, sources, rules, levels, edits) {
  const bundleVersion = rules.bundleVersion ?? 3;
  const proposedStateByFile = new Map();
  const proposedEntries = filename => {
    if (!sources.has(filename)) return [];
    if (proposedStateByFile.has(filename)) return proposedStateByFile.get(filename).entries;
    const entries = session.workingEntries(filename).map(entry => ({...entry}));
    const byKey = new Map(entries.map(entry => [entry.key, entry]));
    for (const edit of edits) {
      if (edit.filename !== filename) continue;
      if (edit.after === null) byKey.delete(edit.key);
      else byKey.set(edit.key, {key: edit.key, feature: edit.after});
    }
    const result = [...byKey.values()];
    const byEntityId = new Map();
    for (const entry of result) {
      const entityId = entry.feature.properties.entityId;
      if (entityId !== undefined) {
        const parts = byEntityId.get(entityId);
        if (parts) parts.push(entry);
        else byEntityId.set(entityId, [entry]);
      }
    }
    proposedStateByFile.set(filename, {entries: result, byKey, byEntityId});
    return result;
  };
  const partsById = (filename, entityId) => {
    proposedEntries(filename);
    const state = proposedStateByFile.get(filename);
    if (entityId === undefined || entityId === null || entityId === '') return [];
    // A split part can keep the entity ID as its key; the ID lookup must still return its sibling parts.
    const parts = state?.byEntityId.get(entityId);
    if (parts) return parts;
    // The key lookup only serves a working feature that has no source identity of its own.
    const byKey = state?.byKey.get(entityId);
    return byKey ? [byKey] : [];
  };
  const proposedContext = {
    session,
    rules,
    levels,
    bundleVersion,
    entriesOf: proposedEntries,
    findEntity: (filename, entityId) => partsById(filename, entityId)[0] ?? null,
    findEntities: (filename, entityId) => partsById(filename, entityId)
  };
  const problem = resultProblemForEdits(edits, proposedContext);
  requireImportable(!problem, problem);
}
// Resumes a reviewed changeset on this snapshot, with the same checks as the importer. Everything is checked before the
// first edit is recorded, so a refused file leaves the session untouched. What arrives is one step.
export async function importChangeset(changeset, session, sources, rules, levels) {
  requireImportable(readableVersions.includes(changeset?.version), 'unsupported changeset version');
  const {operations, bases} = changeset;
  const fieldItems = changeset.fieldItems ?? [];
  const hasContent = Array.isArray(operations) && operations.length + fieldItems.length > 0;
  requireImportable(hasContent, 'no operations');
  const boundFiles = new Set(
    operations
      .filter(({reference}) => changeset.version === 1 || reference?.featureIndex !== undefined)
      .map(({filename}) => filename)
  );
  for (const [filename, base] of Object.entries(bases ?? {})) {
    const isSameRevision = sources.get(filename)?.metadata.sha256 === base;
    requireImportable(isSameRevision || !boundFiles.has(filename), `${filename} differs from this snapshot`);
  }
  const entityIndexByFile = new Map();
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
  const bundleVersion = rules.bundleVersion ?? 3;
  checkProposedResult(session, sources, rules, levels, edits);
  const filenames = [...sources.keys()];
  const layerIds = [
    ...new Set(operations.flatMap(({filename}) => layerIdsForFile(filename, bundleVersion, filenames)))
  ];
  if (edits.length > 0) session.recordEdits(layerIds[0], edits, layerIds);
  fieldItems.forEach(item => session.saveFieldItem(item));
}
