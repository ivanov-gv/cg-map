import {sha256Hex} from '../shared/hashing.js';
import {collectionOf} from './source-records.js';

// The bundle that the pinned map-data release publishes. Earlier versions had other files and fields; they are not read
// before v1 (docs/decisions/0039-strong-foundation-before-v1.md).
export const bundleVersion = 6;
export const sourceFiles = [
  'administrative.geojson',
  'bridges.geojson',
  'buildings.geojson',
  'canyon-rims.geojson',
  'green-areas.geojson',
  'places.geojson',
  'railways.geojson',
  'relief.geojson',
  'roads.geojson',
  'settlements.geojson',
  'surface.geojson',
  'transit-routes.json'
];

// Whether a list names every source file exactly once, in any order.
export const hasEverySourceOnce = filenames =>
  JSON.stringify([...filenames].sort()) === JSON.stringify([...sourceFiles].sort());

// Reject unknown/duplicate/missing sources rather than silently providing incomplete editing modes.
export function validateBundleManifest(manifest) {
  if (manifest?.version !== bundleVersion || !Array.isArray(manifest.layers)) {
    throw new Error('Unsupported source bundle.');
  }
  if (!hasEverySourceOnce(manifest.layers.map(layer => layer.filename))) {
    throw new Error(`Source bundle must contain exactly the ${sourceFiles.length} supported files.`);
  }
  for (const layer of manifest.layers) {
    const hasValidMetadata =
      /^[a-f0-9]{64}$/.test(layer.sha256) &&
      Number.isSafeInteger(layer.bytes) &&
      layer.bytes > 0 &&
      Number.isSafeInteger(layer.featureCount) &&
      layer.featureCount >= 0;
    if (!hasValidMetadata) throw new Error(`Invalid source metadata: ${layer.filename}`);
  }
  return manifest;
}

// Hash raw bytes before parsing: an edit is made against the exact source text that its base hash names.
export async function decodeSource(bytes, metadata) {
  // Browsers expose crypto.subtle only on HTTPS and localhost; name that instead of a TypeError.
  if (!crypto.subtle) throw new Error('Source verification needs HTTPS or localhost.');
  const sha256 = await sha256Hex(bytes);
  if (bytes.byteLength !== metadata.bytes || sha256 !== metadata.sha256) {
    throw new Error(`Source integrity mismatch: ${metadata.filename}. Rebuild the source bundle.`);
  }
  const collection = collectionOf(metadata.filename, JSON.parse(new TextDecoder().decode(bytes)));
  const hasValidCollection =
    collection?.type === 'FeatureCollection' &&
    Array.isArray(collection.features) &&
    collection.features.length === metadata.featureCount;
  if (!hasValidCollection) throw new Error(`Invalid source collection: ${metadata.filename}`);
  return collection;
}
