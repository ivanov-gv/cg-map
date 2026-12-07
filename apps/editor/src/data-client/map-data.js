import {archiveFilenamePattern, createCanonicalEntityResolver, parseVisibilityConfig} from '@ivanov-gv/map-core';
import {decodeSource, bundleFilesByVersion, validateBundleManifest} from '../source-data/source-bundle.js';
import {featureFingerprint} from '../shared/hashing.js';

const catalogFilename = 'data/map-catalog.json';
const mapMetadataFilename = 'data/map.json';
const visibilityConfigFilename = 'data/place-visibility.json';
const visibilityPolicyFilename = 'data/place-visibility-policy.json';
const editorBundleDirectory = 'data/editor-bundle/';
const editorBundleManifestFilename = 'manifest.json';
const editingRulesFilename = 'data/editing-rules.json';
const canonicalEditorFiles = new Set(bundleFilesByVersion[6]);
const changesetFields = ['version', 'id', 'createdAt', 'author', 'reason', 'bases', 'operations', 'fieldItems'];
const requiredChangesetFields = ['version', 'id', 'createdAt', 'author', 'reason', 'bases', 'operations'];
const operationFields = ['filename', 'operation', 'reference', 'beforeFingerprint', 'before', 'after'];
const referenceFields = ['localId', 'entityId', 'entityPart', 'recordKind'];
const fingerprintPattern = /^[a-f0-9]{64}$/;
const recordKinds = new Set(['line', 'direction', 'variant', 'timingProfile']);

function assertObject(value, label, allowedFields, requiredFields = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label}: expected an object`);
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
  const dateTime = typeof changeset.createdAt === 'string' && /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(changeset.createdAt);
  if (!dateTime || Number.isNaN(Date.parse(changeset.createdAt))) throw new Error('changeset.createdAt: expected a date-time');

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

async function validateChangesetOperation(operation, index, bases) {
  const label = `changeset.operations[${index}]`;
  assertObject(operation, label, operationFields, operationFields);
  if (!canonicalEditorFiles.has(operation.filename)) throw new Error(`${label}.filename: unsupported source file`);
  if (!Object.hasOwn(bases, operation.filename)) throw new Error(`${label}.filename: no base hash`);
  if (!['add', 'modify', 'delete'].includes(operation.operation)) throw new Error(`${label}.operation: unsupported operation`);
  assertObject(operation.reference, `${label}.reference`, referenceFields);

  const isTransitAdd = operation.filename === 'transit-routes.json' && operation.operation === 'add';
  if (operation.operation === 'add') {
    if (typeof operation.reference.localId !== 'string' || !operation.reference.localId.startsWith('local:')) {
      throw new Error(`${label}.reference: add operations need a local ID`);
    }
    if (operation.reference.entityId !== undefined || operation.reference.entityPart !== undefined) {
      throw new Error(`${label}.reference: add operations cannot name an existing entity`);
    }
    if (isTransitAdd && !recordKinds.has(operation.reference.recordKind)) {
      throw new Error(`${label}.reference: transit additions need a record kind`);
    }
    if (!isTransitAdd && operation.reference.recordKind !== undefined) {
      throw new Error(`${label}.reference: record kind is only valid for transit additions`);
    }
    if (operation.before !== null || operation.beforeFingerprint !== null) {
      throw new Error(`${label}: add operations cannot have a before value`);
    }
    if (!operation.after || typeof operation.after !== 'object' || Array.isArray(operation.after)) {
      throw new Error(`${label}.after: add operations need an object`);
    }
    return;
  }

  if (typeof operation.reference.entityId !== 'string' || operation.reference.entityId.length === 0) {
    throw new Error(`${label}.reference: existing objects need an entity ID`);
  }
  if (operation.reference.localId !== undefined || operation.reference.recordKind !== undefined) {
    throw new Error(`${label}.reference: existing objects cannot carry add-only fields`);
  }
  if (operation.reference.entityPart !== undefined
    && (!Number.isInteger(operation.reference.entityPart) || operation.reference.entityPart < 0)) {
    throw new Error(`${label}.reference.entityPart: expected a nonnegative integer`);
  }
  if (!operation.before || typeof operation.before !== 'object' || Array.isArray(operation.before)) {
    throw new Error(`${label}.before: existing objects need an object`);
  }
  const beforeProperties = operation.before.properties ?? operation.before;
  if (beforeProperties.entityId !== operation.reference.entityId
    || beforeProperties.entityPart !== operation.reference.entityPart) {
    throw new Error(`${label}.reference: does not match the reviewed object`);
  }
  if (!fingerprintPattern.test(operation.beforeFingerprint)) {
    throw new Error(`${label}.beforeFingerprint: expected a SHA-256 hash`);
  }
  if (await featureFingerprint(operation.before) !== operation.beforeFingerprint) {
    throw new Error(`${operation.filename}: reviewed before fingerprint does not match`);
  }
  if (operation.operation === 'modify') {
    if (!operation.after || typeof operation.after !== 'object' || Array.isArray(operation.after)) {
      throw new Error(`${label}.after: modify operations need an object`);
    }
  } else if (operation.after !== null) {
    throw new Error(`${label}.after: delete operations must have a null after value`);
  }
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

// Reads the immutable map-data artifact and exposes the Editor's canonical runtime views.
export function createMapDataClient({baseURL = location.href, request = fetch} = {}) {
  let catalog;
  let resolver;
  let parsedVisibilityConfig;
  let manifest;
  let editorBundle;

  async function loadJSON(pathname) {
    const response = await request(new URL(pathname, baseURL));
    if (!response.ok) throw new Error(`${pathname}: HTTP ${response.status}`);
    return response.json();
  }

  async function loadCatalog() {
    catalog ??= await loadJSON(catalogFilename);
    return catalog;
  }

  async function visibilityConfig() {
    if (!parsedVisibilityConfig) {
      const [config, policy] = await Promise.all([
        loadJSON(visibilityConfigFilename),
        loadJSON(visibilityPolicyFilename)
      ]);
      parsedVisibilityConfig = parseVisibilityConfig(config, policy);
    }
    return parsedVisibilityConfig;
  }

  // Selection resolves a whole hit list synchronously, so callers get the resolver itself rather than one entity.
  async function entityResolver() {
    if (!resolver) {
      const [currentCatalog, config] = await Promise.all([loadCatalog(), visibilityConfig()]);
      resolver = createCanonicalEntityResolver(currentCatalog, config);
    }
    return resolver;
  }

  async function resolveEntity(entityId, entityPart) {
    const currentResolver = await entityResolver();
    return currentResolver.resolve(entityId, entityPart);
  }

  async function mapAssets() {
    const metadata = await loadJSON(mapMetadataFilename);
    if (!archiveFilenamePattern.test(metadata.archive)) throw new Error('Invalid map archive metadata.');
    return {
      archiveURL: new URL(`data/${metadata.archive}`, baseURL).href,
      catalogURL: new URL(catalogFilename, baseURL).href,
      satelliteURL: new URL('data/satellite/', baseURL).href
    };
  }

  async function bundleManifest() {
    if (!manifest) {
      manifest = validateBundleManifest(await loadJSON(`${editorBundleDirectory}${editorBundleManifestFilename}`));
    }
    return manifest;
  }

  async function loadEditorBundle() {
    if (!editorBundle) {
      const [manifest, rules] = await Promise.all([bundleManifest(), loadJSON(editingRulesFilename)]);
      const manifestFilenames = manifest.layers.map(({filename}) => filename).sort();
      const rulesFilenames = Object.keys(rules?.layers ?? {}).sort();
      const rulesMatchBundle =
        rules?.version === 3 &&
        rules.bundleVersion === manifest.version &&
        JSON.stringify(rulesFilenames) === JSON.stringify(manifestFilenames);
      if (!rulesMatchBundle) throw new Error('Editing rules do not match the canonical editor bundle.');

      const collections = await loadCanonicalCollections(manifest, baseURL, request);
      editorBundle = {manifest, rules, collections};
    }
    return editorBundle;
  }

  return {
    loadCatalog,
    entityResolver,
    resolveEntity,
    mapAssets,
    visibilityConfig,
    loadEditorBundle,
    bundleManifest,
    validateEditorChangeset
  };
}
