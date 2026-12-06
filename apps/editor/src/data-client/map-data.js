import {archiveFilenamePattern, createCanonicalEntityResolver, parseVisibilityConfig} from '@ivanov-gv/map-core';

const catalogFilename = 'data/map-catalog.json';
const mapMetadataFilename = 'data/map.json';
const visibilityConfigFilename = 'data/place-visibility.json';
const visibilityPolicyFilename = 'data/place-visibility-policy.json';
const editorBundleDirectory = 'data/editor-bundle/';
const editorBundleManifestFilename = 'manifest.json';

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
      manifest = await loadJSON(`${editorBundleDirectory}${editorBundleManifestFilename}`);
      if (manifest.version !== 6 || !Array.isArray(manifest.layers)) {
        throw new Error('Unsupported canonical editor bundle.');
      }
    }
    return manifest;
  }

  async function loadEditorBundle() {
    if (!editorBundle) {
      const manifest = await bundleManifest();
      const documents = await Promise.all(manifest.layers.map(async layer => {
        const document = await loadJSON(`${editorBundleDirectory}${layer.filename}`);
        return [layer.filename, document];
      }));
      editorBundle = {manifest, documents: new Map(documents)};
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
