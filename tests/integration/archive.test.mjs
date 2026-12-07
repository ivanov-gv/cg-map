import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {PMTiles, TileType} from 'pmtiles';
import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
import {validateStyleMin} from '@maplibre/maplibre-gl-style-spec';
import {mapStyle} from '../../dist/web/map-core/map-style.js';

const webDirectory = path.resolve('dist/web');
const dataDirectory = path.join(webDirectory, 'data');
const manifest = JSON.parse(fs.readFileSync(path.join(dataDirectory, 'manifest.json')));
const archiveBytes = fs.readFileSync(path.join(webDirectory, manifest.archive.path));
const mapCatalog = JSON.parse(fs.readFileSync(path.join(dataDirectory, 'map-catalog.json')));
const locateView = JSON.parse(fs.readFileSync(path.join(dataDirectory, 'locate-view.json')));
const archiveSource = {
  getKey: () => manifest.archive.path,
  getBytes: async (offset, length) => {
    const endOffset = Math.min(offset + length, archiveBytes.length);
    return {
      data: archiveBytes.buffer.slice(archiveBytes.byteOffset + offset, archiveBytes.byteOffset + endOffset)
    };
  }
};
const archive = new PMTiles(archiveSource);

function tileCoordinates(longitude, latitude, zoom) {
  const x = Math.floor(((longitude + 180) / 360) * 2 ** zoom);
  const y = Math.floor(((1 - Math.asinh(Math.tan((latitude * Math.PI) / 180)) / Math.PI) / 2) * 2 ** zoom);
  return [x, y];
}

test('published archive is a valid vector archive with a verified content hash', async () => {
  const header = await archive.getHeader();
  assert.equal(header.tileType, TileType.Mvt);
  assert.equal(header.minZoom, 0);
  assert.equal(header.maxZoom, 16);
  assert.equal(crypto.createHash('sha256').update(archiveBytes).digest('hex'), manifest.archive.sha256);
  assert.equal(archiveBytes.length, manifest.archive.bytes);
  assert.ok(header.numAddressedTiles > 100000);
});

test('dense Podgorica tile decodes canonical roads, buildings and land layers at native zoom', async () => {
  const zoom = 16;
  const [x, y] = tileCoordinates(19.26, 42.437, zoom);
  const tile = await archive.getZxy(zoom, x, y);
  assert.ok(tile);
  const decoded = new VectorTile(new Pbf(tile.data));

  for (const layerName of ['surface', 'green_areas', 'roads', 'buildings']) {
    const layer = decoded.layers[layerName];
    assert.ok(layer?.length > 0, layerName);
    assert.equal(layer.extent, 8192);
  }

  const buildingLayer = decoded.layers.buildings;
  let polygonBuilding;
  for (let featureIndex = 0; featureIndex < buildingLayer.length; featureIndex += 1) {
    const feature = buildingLayer.feature(featureIndex);
    if (feature.type === 3) {
      polygonBuilding = feature;
      break;
    }
  }
  assert.ok(polygonBuilding, 'the dense tile must contain a building polygon');
  assert.ok(polygonBuilding.loadGeometry()[0].length >= 4);
});

test('country overview and coast remain decodable across representative zooms', async () => {
  for (const [longitude, latitude, zoom] of [
    [19.26, 42.437, 7],
    [18.77, 42.424, 14],
    [19.12, 43.15, 16],
    [19.26, 42.437, 18]
  ]) {
    const [x, y] = tileCoordinates(longitude, latitude, zoom);
    const tile = await archive.getZxy(zoom, x, y);
    if (zoom > 16) {
      assert.equal(tile, undefined);
      continue;
    }
    assert.ok(tile, `${zoom}/${x}/${y}`);
    const decoded = new VectorTile(new Pbf(tile.data));
    assert.ok(Object.keys(decoded.layers).length);
  }
});

test('style is valid and uses vector sources, including unescaped glyph tokens', () => {
  const assetBaseURL = 'http://localhost:8080/';
  const basemapURL = `pmtiles://${assetBaseURL}${manifest.archive.path}`;
  const style = mapStyle(basemapURL, assetBaseURL);
  assert.equal(style.sources.basemap.url, basemapURL);
  const serverStyle = mapStyle(`${assetBaseURL}api/v1/layers`, assetBaseURL);
  assert.deepEqual(validateStyleMin(serverStyle).map(error => error.message), []);
  assert.deepEqual(validateStyleMin(style).map(error => error.message), []);
  assert.ok(style.glyphs.includes('{fontstack}/{range}'));
  assert.ok(Object.values(style.sources).every(source => source.type !== 'raster'));
});

function collectTextGlyphRanges(rangeStarts, text) {
  for (const character of String(text)) {
    const codePoint = character.codePointAt(0);
    if (codePoint > 31) rangeStarts.add(Math.floor(codePoint / 256) * 256);
  }
}

function collectFactGlyphRanges(rangeStarts, facts = {}) {
  for (const [propertyName, propertyValue] of Object.entries(facts)) {
    if (['name', 'name:en', 'name:sr-Latn'].includes(propertyName)) {
      collectTextGlyphRanges(rangeStarts, propertyValue);
    }
  }
}

function namedGlyphRangeStarts(catalog) {
  const rangeStarts = new Set([0]);
  for (const entity of catalog.entities) {
    collectFactGlyphRanges(rangeStarts, entity.facts);
    for (const part of Object.values(entity.parts ?? {})) {
      collectFactGlyphRanges(rangeStarts, part.facts);
    }
  }
  return rangeStarts;
}

test('every required offline asset exists and glyph ranges cover map catalog names', () => {
  for (const shellFile of manifest.shell) {
    const assetPath = path.join(webDirectory, shellFile);
    assert.ok(fs.statSync(assetPath).size > 0, shellFile);
  }

  assert.equal(mapCatalog.version, 1);
  assert.ok(mapCatalog.entities.length > 0, 'the published map catalog must contain entities');
  for (const rangeStart of namedGlyphRangeStarts(mapCatalog)) {
    const fontFile = path.join(webDirectory, 'fonts/Open Sans Semibold', `${rangeStart}-${rangeStart + 255}.pbf`);
    assert.ok(fs.existsSync(fontFile), String(rangeStart));
  }
});

test('public artifact includes the shared runtime and excludes editor source bundles', () => {
  for (const filename of ['index.js', 'map.js', 'map-style.js', 'satellite.js', 'place-visibility.js']) {
    assert.ok(manifest.shell.includes(`map-core/${filename}`), filename);
  }
  assert.ok(manifest.shell.every(filename => !filename.startsWith('sources/') && !filename.includes('editor')));
  assert.equal(fs.existsSync(path.join(webDirectory, 'sources')), false);

  const publishedData = fs.readdirSync(dataDirectory);
  for (const filename of ['locate-view.json', 'map-catalog.json', 'place-visibility.json', 'transit-routes.json']) {
    assert.ok(publishedData.includes(filename), filename);
  }
  const publishedGeoJSON = publishedData.filter(filename => filename.endsWith('.geojson')).sort();
  assert.deepEqual(publishedGeoJSON, ['transport-stops.geojson']);
});

test('numbered address entity IDs resolve to locations in the published locate view', () => {
  const addressEntities = mapCatalog.entities.filter(entity => entity.kind === 'address');
  assert.ok(addressEntities.length > 0, 'the published map catalog must contain address entities');

  for (const address of addressEntities) {
    const location = locateView.entities[address.entityId];
    assert.ok(location, `${address.entityId}: address entity must have a locate entry`);
    assert.ok(Array.isArray(location.point), `${address.entityId}: address location must be a point`);
    assert.equal(location.point.length, 2, `${address.entityId}: address point must have two coordinates`);
    assert.ok(location.point.every(Number.isFinite), `${address.entityId}: address point must be finite`);
  }
});
