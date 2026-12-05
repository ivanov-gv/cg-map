import geojsonvt from 'geojson-vt';

// Builds the shared tile index configuration for both legacy and canonical source projections.
export function buildIndex(collection, options = {}) {
  return geojsonvt(collection, {
    maxZoom: options.maxZoom ?? 17,
    indexMaxZoom: options.indexMaxZoom ?? 5,
    indexMaxPoints: options.indexMaxPoints ?? 50000,
    tolerance: options.tolerance ?? 2,
    extent: options.extent ?? 8192,
    buffer: options.buffer ?? 128,
    generateId: options.generateId ?? false
  });
}
