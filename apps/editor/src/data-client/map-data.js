import {archiveFilenamePattern, createCanonicalEntityResolver, parseVisibilityConfig} from '@ivanov-gv/map-core';
import {decodeSource, validateBundleManifest} from '../source-data/source-bundle.js';

const catalogFilename = 'data/map-catalog.json';
const mapMetadataFilename = 'data/map.json';
const visibilityConfigFilename = 'data/place-visibility.json';
const visibilityPolicyFilename = 'data/place-visibility-policy.json';
const editorBundleDirectory = 'data/editor-bundle/';
const editorBundleManifestFilename = 'manifest.json';
const editingRulesFilename = 'data/editing-rules.json';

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
    bundleManifest
  };
}
