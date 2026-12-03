import fs from 'node:fs';
import path from 'node:path';
import geojsonvt from 'geojson-vt';
import vtpbf from 'vt-pbf';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {
  CANONICAL_TILE_LAYERS,
  MAX_GENERATED_ZOOM,
  MAX_TILE_ZOOM,
  TILE_LAYERS,
  canonicalTileLayerMetadata,
  tileLayerMetadata
} from './tile-layers.mjs';
import {projectCanonicalTileLayers} from './canonical-tile-layers.mjs';
import {readCanonicalBundle} from './editor-bundle.mjs';
import {contractsDirectoryFrom} from './contracts.mjs';
import {greenAreaTest} from './green-areas.mjs';
import {greenAreaLabelLines} from './green-area-labels.mjs';
import {assertDirectoriesDoNotOverlap, replaceDirectory} from './staged-directory.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const legacyTileDirectory = path.join(root, '.build/tiles');
const legacySourceDirectory = path.join(root, 'data/sources');
const tileExtent = 8192;
const defaultTileBounds = [18.35, 41.75, 20.4, 43.6];
const zoomBands = [[0, 8], [9, 12], [13, 16]];

// Empty strings would make TileJSON fields look present in a style's `has` expressions.
function selectedProperties(properties, fields) {
  const selected = {};
  for (const field of fields) {
    const value = properties[field];
    if (value === undefined || value === null || value === '') continue;
    selected[field] = value;
  }
  return selected;
}

function municipalityLabel(feature, fields) {
  return {
    type: 'Feature',
    geometry: {type: 'Point', coordinates: feature.properties.labelPoint},
    properties: selectedProperties(feature.properties, fields)
  };
}

function readSource(fileName) {
  return JSON.parse(fs.readFileSync(path.join(legacySourceDirectory, fileName), 'utf8'));
}

// The relief build's reviewed list of green land kinds; derived layers use it so all agree on what is green.
function greenKinds() {
  return readSource('provenance.json').relief.buildParameters.greenKinds;
}

// Paths through parks and woods are drawn as park routes.
function roadsWithGreenAreaFlag(roads) {
  const isInGreenArea = greenAreaTest(readSource('land.geojson').features, greenKinds());
  return roads.map(road => {
    if (!isInGreenArea(road)) return road;
    return {...road, properties: {...road.properties, inGreenArea: true}};
  });
}

function layerFeatures(layer, collection) {
  if (layer.name === 'municipalities') {
    return collection.features.map(feature => municipalityLabel(feature, layer.fields));
  }
  if (layer.name === 'green_area_labels') {
    const protectedAreas = readSource('protected-areas.geojson').features;
    return greenAreaLabelLines(collection.features, greenKinds(), protectedAreas).map(line => ({
      ...line,
      properties: selectedProperties(line.properties, layer.fields)
    }));
  }
  const sourceFeatures = layer.name === 'roads' ? roadsWithGreenAreaFlag(collection.features) : collection.features;
  return sourceFeatures.map(feature => ({
    type: 'Feature',
    id: feature.id,
    geometry: feature.geometry,
    properties: selectedProperties(feature.properties, layer.fields)
  }));
}

function buildIndex(layer, features, generateId) {
  const index = geojsonvt({type: 'FeatureCollection', features}, {
    maxZoom: MAX_TILE_ZOOM,
    indexMaxZoom: 5,
    indexMaxPoints: 50000,
    tolerance: 2,
    extent: tileExtent,
    buffer: 128,
    generateId
  });
  console.log(layer.name, features.length);
  return index;
}

function recordLayerBytes(stats, layerName, zoom, bytes) {
  const layerStats = stats.layers[layerName] ??= {bytes: 0, byZoom: {}};
  layerStats.bytes += bytes;
  layerStats.byZoom[zoom] = (layerStats.byZoom[zoom] ?? 0) + bytes;
}

function encodeLayer(layer, index, tileX, tileY, zoom, stats) {
  if (zoom < layer.minZoom) return null;
  const tile = index.getTile(zoom, tileX, tileY);
  if (!tile?.features.length) return null;
  const features = layer.keep ? tile.features.filter(feature => layer.keep(feature.tags, zoom)) : tile.features;
  if (!features.length) return null;
  const buffer = vtpbf.fromGeojsonVt({[layer.name]: {...tile, features}}, {extent: tileExtent});
  recordLayerBytes(stats, layer.name, zoom, buffer.length);
  return buffer;
}

function longitudeTile(longitude, zoom) {
  return Math.floor((longitude + 180) / 360 * 2 ** zoom);
}

function latitudeTile(latitude, zoom) {
  const latitudeRadians = latitude * Math.PI / 180;
  return Math.floor((1 - Math.asinh(Math.tan(latitudeRadians)) / Math.PI) / 2 * 2 ** zoom);
}

function printLayerBytes(stats, layers) {
  console.log('Encoded layer bytes by zoom band (0-8, 9-12, 13-16, total):');
  for (const layer of layers) {
    const layerStats = stats.layers[layer.name] ?? {byZoom: {}, bytes: 0};
    const cells = zoomBands.map(([firstZoom, lastZoom]) => {
      let bandBytes = 0;
      for (let zoom = firstZoom; zoom <= lastZoom; zoom++) bandBytes += layerStats.byZoom[zoom] ?? 0;
      return bandBytes;
    });
    console.log(layer.name.padEnd(15), ...cells.map(bytes => String(bytes).padStart(9)), String(layerStats.bytes).padStart(10));
  }
}

// Encodes one layer table into deterministic PBF tiles and writes its manifest and metadata.
function writeTileDirectory(layers, indexes, outputDirectory, metadata, bounds, maxGeneratedZoom) {
  const manifest = [];
  const stats = {layers: {}, tiles: 0};
  for (let zoom = 0; zoom <= maxGeneratedZoom; zoom++) {
    const [west, south, east, north] = bounds;
    for (let tileX = longitudeTile(west, zoom); tileX <= longitudeTile(east, zoom); tileX++) {
      for (let tileY = latitudeTile(north, zoom); tileY <= latitudeTile(south, zoom); tileY++) {
        const encodedLayers = layers
          .map(layer => encodeLayer(layer, indexes.get(layer.name), tileX, tileY, zoom, stats))
          .filter(Boolean);
        if (!encodedLayers.length) continue;
        const fileName = `${zoom}-${tileX}-${tileY}.pbf`;
        fs.writeFileSync(path.join(outputDirectory, fileName), Buffer.concat(encodedLayers));
        manifest.push({z: zoom, x: tileX, y: tileY, file: fileName});
      }
    }
    console.log('zoom', zoom, 'total tiles', manifest.length);
  }

  stats.tiles = manifest.length;
  fs.writeFileSync(path.join(outputDirectory, 'tiles.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(outputDirectory, 'layer-metadata.json'), JSON.stringify(metadata, null, 2));
  fs.writeFileSync(path.join(outputDirectory, 'layer-stats.json'), JSON.stringify(stats, null, 2));
  printLayerBytes(stats, layers);
}

// Builds the unchanged legacy tile set used by the default pack/finalize pipeline.
export function buildLegacyTiles() {
  fs.mkdirSync(legacyTileDirectory, {recursive: true});
  const indexes = new Map(TILE_LAYERS.map(layer => {
    const collection = readSource(layer.sourceFile);
    const features = layerFeatures(layer, collection);
    return [layer.name, buildIndex(layer, features, true)];
  }));
  writeTileDirectory(TILE_LAYERS, indexes, legacyTileDirectory, tileLayerMetadata(), defaultTileBounds, MAX_GENERATED_ZOOM);
}

// Rejects malformed bounds and zooms outside the existing tile builder's supported range.
function assertCanonicalTileOptions(bounds, maxGeneratedZoom) {
  const isFourFiniteBounds = Array.isArray(bounds) && bounds.length === 4 && bounds.every(Number.isFinite);
  if (!isFourFiniteBounds) {
    throw new Error('buildCanonicalTiles: tileBounds must contain four finite coordinates');
  }
  const [west, south, east, north] = bounds;
  if (west >= east || south >= north) {
    throw new Error('buildCanonicalTiles: tileBounds must be ordered west, south, east, north');
  }
  const isSupportedZoom = Number.isInteger(maxGeneratedZoom) && maxGeneratedZoom >= 0
    && maxGeneratedZoom <= MAX_GENERATED_ZOOM;
  if (!isSupportedZoom) {
    throw new Error(`buildCanonicalTiles: maxGeneratedZoom must be between 0 and ${MAX_GENERATED_ZOOM}`);
  }
}

// Fails if the existing owner projection grows a field that the tile metadata does not advertise.
function assertProjectedPropertiesMatchMetadata(layer, collection) {
  const metadataFields = new Set(layer.fields);
  const projectedFields = new Set();
  for (const feature of collection.features) {
    for (const field of Object.keys(feature.properties)) projectedFields.add(field);
  }
  const missingFields = [...projectedFields].filter(field => !metadataFields.has(field));
  if (missingFields.length) {
    throw new Error(`Canonical tile layer ${layer.name} metadata is missing ${missingFields.join(', ')}`);
  }
}

// Builds a separate canonical tile set from validated owner projections without generating IDs or source geometry.
export function buildCanonicalTiles(sourceDirectory, outputDirectory, options = {}) {
  const {contractsDirectory, tileBounds = defaultTileBounds, maxGeneratedZoom = MAX_GENERATED_ZOOM} = options;
  if (!contractsDirectory) {
    throw new Error('buildCanonicalTiles: a contracts directory is required');
  }
  if (!sourceDirectory || !outputDirectory) {
    throw new Error('buildCanonicalTiles: source and output directories are required');
  }
  assertCanonicalTileOptions(tileBounds, maxGeneratedZoom);
  assertDirectoriesDoNotOverlap(sourceDirectory, outputDirectory, 'Canonical tile build');

  const {documents} = readCanonicalBundle(sourceDirectory, contractsDirectory);
  const collections = projectCanonicalTileLayers(documents);
  const indexes = new Map(CANONICAL_TILE_LAYERS.map(layer => {
    const collection = collections.get(layer.name);
    if (!collection) throw new Error(`Canonical tile projection is missing ${layer.name}`);
    assertProjectedPropertiesMatchMetadata(layer, collection);
    return [layer.name, buildIndex(layer, collection.features, false)];
  }));

  replaceDirectory(outputDirectory, stagedDirectory => {
    writeTileDirectory(
      CANONICAL_TILE_LAYERS,
      indexes,
      stagedDirectory,
      canonicalTileLayerMetadata(),
      tileBounds,
      maxGeneratedZoom
    );
  });
}

function optionValue(argv, option) {
  const optionIndex = argv.indexOf(option);
  return optionIndex < 0 ? undefined : argv[optionIndex + 1];
}

function runBuild(argv) {
  if (argv.length === 0) {
    buildLegacyTiles();
    return;
  }

  const sourceDirectory = optionValue(argv, '--canonical-bundle');
  const outputDirectory = optionValue(argv, '--output-directory');
  if (!sourceDirectory || !outputDirectory) {
    throw new Error(
      'Usage: node tools/build-tiles.mjs --canonical-bundle <directory> --output-directory <directory> '
      + '--contracts-directory <directory>'
    );
  }
  const contractsDirectory = contractsDirectoryFrom(argv, 'node tools/build-tiles.mjs --canonical-bundle');
  buildCanonicalTiles(sourceDirectory, outputDirectory, {contractsDirectory});
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    runBuild(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
