// Applies a version-5 editor changeset to one pending version-5 directory. Every file is checked before the first write,
// writes are staged, and a failed final check restores the reviewed files. It never touches data/sources.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {contractsDirectoryFrom, readContract} from '../contracts.mjs';
import {contentVersion} from '../seed-v5/roads-shared.mjs';
import {checkVersion5Files, loadVersion5Files} from './checks.mjs';
import {checkV5Envelope, checkV5Operation, localIdPattern} from './operation-rules.mjs';

const toolDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(toolDirectory, '../../..');
const sourcesDirectory = path.join(repositoryRoot, 'data/sources');
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const fingerprint = feature => sha256(JSON.stringify(feature));
const isSameJSON = (first, second) => JSON.stringify(first) === JSON.stringify(second);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function refuse(message, cause) {
  return Object.assign(new Error(`Changeset refused: ${message}`, {cause}), {hasUnrestoredFiles: false});
}

function requireThat(condition, message) {
  if (!condition) throw refuse(message);
}

// The routes file stores records, while the rules and fingerprints describe features. Keep its envelope on the side.
function viewOf(filename, data) {
  if (filename !== 'transit-routes.json') return data;
  return {
    ...data,
    features: data.routes.map(properties => ({type: 'Feature', geometry: null, properties}))
  };
}

// A record document has no stored features; only FeatureCollections can hold edited objects.
function featuresOf(view) {
  return Array.isArray(view.features) ? view.features : [];
}

function serializeView(filename, view, original) {
  if (filename !== 'transit-routes.json') return `${JSON.stringify(view, null, 2)}\n`;
  return `${JSON.stringify({...original, routes: view.features.map(feature => feature.properties)}, null, 2)}\n`;
}

// Every pending file is pinned, so a changeset cannot apply to a directory that drifted in an untouched layer.
function checkBases(changeset, rules, bytesByFile) {
  const unknown = Object.keys(changeset.bases).find(filename => !rules.layers[filename]);
  requireThat(unknown === undefined, `${unknown} is not a version-5 file`);
  const missing = Object.keys(rules.layers).find(filename => !Object.hasOwn(changeset.bases, filename));
  requireThat(missing === undefined, `${missing} has no base hash`);
  for (const [filename, expected] of Object.entries(changeset.bases)) {
    requireThat(sha256(bytesByFile.get(filename)) === expected, `${filename} differs from the base of this changeset`);
  }
}

function indexOf(view, reference, filename) {
  const features = featuresOf(view);
  if (reference.featureIndex !== undefined) {
    requireThat(reference.featureIndex < features.length,
      `${filename}: feature ${reference.featureIndex} does not exist in this version`);
    return reference.featureIndex;
  }
  const key = feature => `${feature.properties.entityId}#${feature.properties.entityPart ?? ''}`;
  const wanted = `${reference.entityId}#${reference.entityPart ?? ''}`;
  const matches = features.map((feature, index) => ({feature, index})).filter(entry => key(entry.feature) === wanted);
  requireThat(matches.length === 1,
    `${filename}: ${wanted} does not name exactly one stored object`);
  return matches[0].index;
}

// A full before state and its hash both have to match, so a rename cannot hide a change to another part of the object.
function checkBefore(operation, view, index) {
  const {filename, before, beforeFingerprint, reference} = operation;
  const current = view.features[index];
  const name = JSON.stringify(reference);
  requireThat(isSameJSON(current, before), `${filename}: ${name} differs from its recorded before state`);
  requireThat(fingerprint(current) === beforeFingerprint, `${filename}: ${name} differs from the reviewed fingerprint`);
}

function newIdentities(operations, views) {
  const used = new Set([...views.values()].flatMap(view => featuresOf(view).map(feature => feature.properties.entityId)));
  const assigned = new Map();
  const ids = [];
  for (const operation of operations.filter(item => item.operation === 'add')) {
    const id = operation.newEntityId(operation.after);
    requireThat(localIdPattern.test(id), `invalid assigned entity ID ${id}`);
    requireThat(!used.has(id), `duplicate assigned entity ID ${id}`);
    used.add(id);
    assigned.set(operation.reference.localId, id);
    ids.push(id);
  }
  return {assigned, ids};
}

// A changeset local ID names the same new object in every file. Nothing else in a feature is rewritten.
function remapLocalLinks(value, assigned) {
  if (typeof value === 'string') return assigned.get(value) ?? value;
  if (Array.isArray(value)) return value.map(item => remapLocalLinks(item, assigned));
  if (isObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([field, item]) => [field, remapLocalLinks(item, assigned)]));
  }
  return value;
}

// A local edit changes the stored facts, so an upstream version no longer describes the object either.
function withContentVersion(feature) {
  const properties = {...feature.properties};
  delete properties.entityVersion;
  return {...feature, properties: {...properties, entityVersion: contentVersion(properties)}};
}

function addedFeature(operation, assigned) {
  const after = remapLocalLinks(operation.after, assigned);
  const properties = {...after.properties, entityId: assigned.get(operation.reference.localId)};
  // A rim's kind and method are derived facts: the rules refuse them in a changeset, so the importer states them.
  if (operation.filename === 'canyon-rims.geojson') {
    properties.kind = 'rim';
    properties.method = 'editor-drawn';
  }
  return withContentVersion({...after, properties});
}

function resolveOperations(changeset, rules, views, newEntityId) {
  const operations = changeset.operations.map(operation => {
    checkV5Operation(operation, rules);
    const view = views.get(operation.filename);
    if (operation.operation === 'add') return {...operation, newEntityId};
    const index = indexOf(view, operation.reference, operation.filename);
    checkBefore(operation, view, index);
    return {...operation, index};
  });
  const targets = operations.filter(operation => operation.index !== undefined)
    .map(operation => `${operation.filename}:${operation.index}`);
  requireThat(new Set(targets).size === targets.length, 'two operations target the same object');
  return operations;
}

function applyOperations(views, operations, assigned) {
  for (const filename of new Set(operations.map(operation => operation.filename))) {
    const view = views.get(filename);
    const features = [...featuresOf(view)];
    for (const operation of operations.filter(item => item.filename === filename)) {
      if (operation.operation === 'add') features.push(addedFeature(operation, assigned));
      else if (operation.operation === 'delete') features[operation.index] = null;
      else features[operation.index] = withContentVersion(remapLocalLinks(operation.after, assigned));
    }
    view.features = features.filter(Boolean);
  }
}

function restoreFile(file, bytes) {
  if (bytes === null) {
    fs.rmSync(file, {force: true});
    return;
  }
  const restoringPath = `${file}.restoring-${process.pid}`;
  try {
    fs.writeFileSync(restoringPath, bytes);
    fs.renameSync(restoringPath, file);
  } finally {
    fs.rmSync(restoringPath, {force: true});
  }
}

function restoreOriginals(originals) {
  const unrestored = [];
  for (const [file, bytes] of originals) {
    try {
      restoreFile(file, bytes);
    } catch {
      unrestored.push(file);
    }
  }
  return unrestored;
}

function writeStaged(writes) {
  const stagedPath = relative => `${relative}.staged-${process.pid}`;
  const originals = writes.map(([file]) => [file, fs.existsSync(file) ? fs.readFileSync(file) : null]);
  let replacedCount = 0;
  try {
    for (const [file, bytes] of writes) fs.writeFileSync(stagedPath(file), bytes);
    for (const [file] of writes) {
      fs.renameSync(stagedPath(file), file);
      replacedCount += 1;
    }
  } catch (error) {
    const unrestored = restoreOriginals(originals.slice(0, replacedCount));
    const note = unrestored.length > 0 ? ` Could not restore: ${unrestored.join(', ')}.` : '';
    const failure = refuse(`not applied: ${error.message}.${note}`, error);
    failure.hasUnrestoredFiles = note !== '';
    throw failure;
  } finally {
    for (const [file] of writes) fs.rmSync(stagedPath(file), {force: true});
  }
  return () => restoreOriginals(originals);
}

function guardDirectory(directory) {
  const actual = fs.realpathSync(directory);
  requireThat(
    actual !== sourcesDirectory && !actual.startsWith(`${sourcesDirectory}${path.sep}`),
    'the importer writes a pending version-5 directory, not data/sources'
  );
}

// Returns a summary. A refusal names the problem and leaves every file untouched, including when the final check fails.
export function applyVersion5Changeset(
  changeset,
  directory,
  {
    contractsDirectory,
    python,
    newEntityId = () => `local:${crypto.randomUUID()}`,
    checkFinalFiles
  } = {}
) {
  checkV5Envelope(changeset);
  guardDirectory(directory);
  const rules = readContract(contractsDirectory, 'editor-layers.json').bundleRules['5'];
  requireThat(rules, 'editor-layers.json has no version-5 rule set');
  const bytesByFile = new Map(Object.keys(rules.layers).map(filename => [
    filename,
    fs.readFileSync(path.join(directory, filename))
  ]));
  checkBases(changeset, rules, bytesByFile);
  const sourceFiles = loadVersion5Files(directory, rules);
  const initialProblems = checkVersion5Files(sourceFiles, {
    contractsDirectory,
    python,
    requireAllFiles: true
  });
  requireThat(initialProblems.length === 0, `version-5 files fail checks: ${initialProblems.join('; ')}`);

  const views = new Map(Object.entries(sourceFiles).map(([filename, data]) => [filename, viewOf(filename, data)]));
  const operations = resolveOperations(changeset, rules, views, newEntityId);
  const {assigned, ids} = newIdentities(operations, views);
  applyOperations(views, operations, assigned);

  const changedFilenames = [...new Set(operations.map(operation => operation.filename))];
  const writes = changedFilenames.map(filename => [
    path.join(directory, filename),
    serializeView(filename, views.get(filename), sourceFiles[filename])
  ]);
  const finalCheck = checkFinalFiles ?? ((target, options) =>
    checkVersion5Files(loadVersion5Files(target, rules), {...options, requireAllFiles: true}));
  const restore = writeStaged(writes);
  try {
    finalCheck(directory, {contractsDirectory, python});
  } catch (error) {
    const unrestored = restore();
    const outcome = unrestored.length > 0 ? `reviewed files not fully restored: ${unrestored.join(', ')}` :
      'reviewed files restored';
    const failure = refuse(`${outcome}: ${error.message}`, error);
    failure.hasUnrestoredFiles = unrestored.length > 0;
    throw failure;
  }
  return {
    files: changedFilenames,
    operations: operations.length,
    fieldItems: changeset.fieldItems?.length ?? 0,
    addedEntityIds: ids
  };
}

function main() {
  const argv = process.argv.slice(2);
  const contractsDirectory = contractsDirectoryFrom(
    argv,
    'apply-changeset.mjs <changeset.json> <version-5-directory>'
  );
  const positionals = argv.filter((argument, index) =>
    !argument.startsWith('--') && argv[index - 1] !== '--contracts-directory' && argv[index - 1] !== '--python');
  requireThat(positionals.length === 2,
    'Usage: apply-changeset.mjs <changeset.json> <version-5-directory> --contracts-directory <directory> [--python <path>]');
  const pythonIndex = argv.indexOf('--python');
  const python = pythonIndex < 0 ? undefined : argv[pythonIndex + 1];
  requireThat(pythonIndex < 0 || (python && !python.startsWith('--')), '--python needs a value');
  const summary = applyVersion5Changeset(JSON.parse(fs.readFileSync(positionals[0], 'utf8')), positionals[1], {
    contractsDirectory,
    python
  });
  console.log(`Applied ${summary.operations} operations to ${summary.files.join(', ')}. Review the diff before committing.`);
  if (summary.addedEntityIds.length > 0)
    console.log(`Assigned identities: ${summary.addedEntityIds.join(', ')}`);
  if (summary.fieldItems > 0)
    console.log(`${summary.fieldItems} field items stay in the changeset: finish them in the editor.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
