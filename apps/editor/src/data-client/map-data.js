import {archiveFilenamePattern, createCanonicalEntityResolver, parseVisibilityConfig} from '@ivanov-gv/map-core';
import {decodeSource, sourceFiles, validateBundleManifest} from '../source-data/source-bundle.js';
import {isDateTime} from '../shared/date-time.js';
import {featureFingerprint} from '../shared/hashing.js';
import {isSameJSON} from '../shared/json.js';

const catalogFilename = 'data/map-catalog.json';
const mapMetadataFilename = 'data/map.json';
const visibilityConfigFilename = 'data/place-visibility.json';
const visibilityPolicyFilename = 'data/place-visibility-policy.json';
const editorBundleDirectory = 'data/editor-bundle/';
const editorBundleManifestFilename = 'manifest.json';
const editingRulesFilename = 'data/editing-rules.json';
const canonicalEditorFiles = new Set(sourceFiles);
const changesetFields = ['version', 'id', 'createdAt', 'author', 'reason', 'bases', 'operations', 'fieldItems'];
const requiredChangesetFields = ['version', 'id', 'createdAt', 'author', 'reason', 'bases', 'operations'];
const operationFields = ['filename', 'operation', 'reference', 'beforeFingerprint', 'before', 'after'];
const referenceFields = ['localId', 'entityId', 'entityPart', 'recordKind'];
const fingerprintPattern = /^[a-f0-9]{64}$/;
const recordKinds = new Set(['line', 'direction', 'variant', 'timingProfile']);

const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function assertObject(value, label, allowedFields, requiredFields = []) {
  if (!isRecord(value)) throw new Error(`${label}: expected an object`);
  for (const field of requiredFields) {
    if (!Object.hasOwn(value, field)) throw new Error(`${label}: missing required property ${field}`);
  }
  for (const field of Object.keys(value)) {
    if (!allowedFields.includes(field)) throw new Error(`${label}: additional property ${field}`);
  }
}

function assertNonemptyText(value, label) {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${label}: expected nonempty text`);
}

function validateChangesetEnvelope(changeset) {
  assertObject(changeset, 'changeset', changesetFields, requiredChangesetFields);
  if (changeset.version !== 3) throw new Error('changeset: version must be 3');
  for (const field of ['id', 'author', 'reason']) assertNonemptyText(changeset[field], `changeset.${field}`);
  if (!isDateTime(changeset.createdAt)) throw new Error('changeset.createdAt: expected a date-time');

  assertObject(changeset.bases, 'changeset.bases', [...canonicalEditorFiles]);
  for (const [filename, hash] of Object.entries(changeset.bases)) {
    if (!fingerprintPattern.test(hash)) throw new Error(`changeset.bases.${filename}: expected a SHA-256 hash`);
  }
  if (!Array.isArray(changeset.operations)) throw new Error('changeset.operations: expected an array');
  if (changeset.fieldItems !== undefined && !Array.isArray(changeset.fieldItems)) {
    throw new Error('changeset.fieldItems: expected an array');
  }
  if (changeset.operations.length === 0 && !changeset.fieldItems?.length) {
    throw new Error('changeset: expected operations or field items');
  }
}

function validateNewObject({filename, reference, before, beforeFingerprint, after}, label) {
  if (typeof reference.localId !== 'string' || !reference.localId.startsWith('local:')) {
    throw new Error(`${label}.reference: add operations need a local ID`);
  }
  if (reference.entityId !== undefined || reference.entityPart !== undefined) {
    throw new Error(`${label}.reference: add operations cannot name an existing entity`);
  }
  const isTransitAdd = filename === 'transit-routes.json';
  if (isTransitAdd && !recordKinds.has(reference.recordKind)) {
    throw new Error(`${label}.reference: transit additions need a record kind`);
  }
  if (!isTransitAdd && reference.recordKind !== undefined) {
    throw new Error(`${label}.reference: record kind is only valid for transit additions`);
  }
  if (before !== null || beforeFingerprint !== null) {
    throw new Error(`${label}: add operations cannot have a before value`);
  }
  if (!isRecord(after)) throw new Error(`${label}.after: add operations need an object`);
}

function validateExistingReference({reference}, label) {
  assertNonemptyText(reference.entityId, `${label}.reference.entityId`);
  if (reference.localId !== undefined || reference.recordKind !== undefined) {
    throw new Error(`${label}.reference: existing objects cannot carry add-only fields`);
  }
  const {entityPart} = reference;
  if (entityPart !== undefined && (!Number.isInteger(entityPart) || entityPart < 0)) {
    throw new Error(`${label}.reference.entityPart: expected a nonnegative integer`);
  }
}

async function validateReviewedObject({filename, reference, before, beforeFingerprint}, label) {
  if (!isRecord(before)) throw new Error(`${label}.before: existing objects need an object`);
  const {entityId, entityPart} = before.properties ?? before;
  if (entityId !== reference.entityId || entityPart !== reference.entityPart) {
    throw new Error(`${label}.reference: does not match the reviewed object`);
  }
  if (!fingerprintPattern.test(beforeFingerprint)) {
    throw new Error(`${label}.beforeFingerprint: expected a SHA-256 hash`);
  }
  if ((await featureFingerprint(before)) !== beforeFingerprint) {
    throw new Error(`${filename}: reviewed before fingerprint does not match`);
  }
}

function validateResult({operation, after}, label) {
  if (operation === 'modify' && !isRecord(after)) throw new Error(`${label}.after: modify operations need an object`);
  if (operation === 'delete' && after !== null) {
    throw new Error(`${label}.after: delete operations must have a null after value`);
  }
}

async function validateChangesetOperation(operation, index, bases) {
  const label = `changeset.operations[${index}]`;
  assertObject(operation, label, operationFields, operationFields);
  if (!canonicalEditorFiles.has(operation.filename)) throw new Error(`${label}.filename: unsupported source file`);
  if (!Object.hasOwn(bases, operation.filename)) throw new Error(`${label}.filename: no base hash`);
  if (!['add', 'modify', 'delete'].includes(operation.operation)) throw new Error(`${label}.operation: unsupported operation`);
  assertObject(operation.reference, `${label}.reference`, referenceFields);
  if (operation.operation === 'add') {
    validateNewObject(operation, label);
    return;
  }
  validateExistingReference(operation, label);
  await validateReviewedObject(operation, label);
  validateResult(operation, label);
}

// Checks the exportable v3 envelope and fingerprints without Node-only validation tools.
async function validateEditorChangeset(changeset) {
  validateChangesetEnvelope(changeset);
  for (const [index, operation] of changeset.operations.entries()) {
    await validateChangesetOperation(operation, index, changeset.bases);
  }
  return changeset;
}

async function loadCanonicalCollections(manifest, baseURL, request) {
  const collections = await Promise.all(manifest.layers.map(async metadata => {
    const pathname = `${editorBundleDirectory}${metadata.filename}`;
    const response = await request(new URL(pathname, baseURL));
    if (!response.ok) throw new Error(`${pathname}: HTTP ${response.status}`);
    const sourceBytes = await response.arrayBuffer();
    const collection = await decodeSource(sourceBytes, metadata);
    return [metadata.filename, collection];
  }));
  return new Map(collections);
}

// Keeps what a loader returns, so callers that ask at the same time share one request. A failure is not kept: the next
// call tries again.
function loadedOnce(load) {
  let loading = null;
  return () => {
    loading ??= load().catch(error => {
      loading = null;
      throw error;
    });
    return loading;
  };
}

// Refuses rules that were projected for another bundle than the one they came with.
function requireMatchingRules(rules, manifest) {
  const bundleFilenames = manifest.layers.map(({filename}) => filename).sort();
  const rulesFilenames = Object.keys(rules?.layers ?? {}).sort();
  const isMatch =
    rules?.version === 3 && rules.bundleVersion === manifest.version && isSameJSON(rulesFilenames, bundleFilenames);
  if (!isMatch) throw new Error('Editing rules do not match the canonical editor bundle.');
}

// Reads the immutable map-data artifact and exposes the Editor's canonical runtime views.
export function createMapDataClient({baseURL = location.href, request = fetch} = {}) {
  async function loadJSON(pathname) {
    const response = await request(new URL(pathname, baseURL));
    if (!response.ok) throw new Error(`${pathname}: HTTP ${response.status}`);
    return response.json();
  }

  const loadCatalog = loadedOnce(() => loadJSON(catalogFilename));

  const visibilityConfig = loadedOnce(async () => {
    const [config, policy] = await Promise.all([loadJSON(visibilityConfigFilename), loadJSON(visibilityPolicyFilename)]);
    return parseVisibilityConfig(config, policy);
  });

  // Selection resolves a whole hit list synchronously, so callers get the resolver itself rather than one entity.
  const entityResolver = loadedOnce(async () => {
    const [catalog, config] = await Promise.all([loadCatalog(), visibilityConfig()]);
    return createCanonicalEntityResolver(catalog, config);
  });

  async function mapAssets() {
    const metadata = await loadJSON(mapMetadataFilename);
    if (!archiveFilenamePattern.test(metadata.archive)) throw new Error('Invalid map archive metadata.');
    return {archiveURL: new URL(`data/${metadata.archive}`, baseURL).href};
  }

  const loadEditorBundle = loadedOnce(async () => {
    const [manifestDocument, rules] = await Promise.all([
      loadJSON(`${editorBundleDirectory}${editorBundleManifestFilename}`),
      loadJSON(editingRulesFilename)
    ]);
    const manifest = validateBundleManifest(manifestDocument);
    requireMatchingRules(rules, manifest);
    const collections = await loadCanonicalCollections(manifest, baseURL, request);
    return {manifest, rules, collections};
  });

  return {loadCatalog, entityResolver, mapAssets, visibilityConfig, loadEditorBundle, validateEditorChangeset};
}
