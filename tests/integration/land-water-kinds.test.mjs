import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {PMTiles} from 'pmtiles';
import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
import {mapStyle, selectableLayerIds} from '../../dist/web/map-core/map-style.js';

const webDirectory = path.resolve('dist/web');
const dataDirectory = path.join(webDirectory, 'data');
const manifest = JSON.parse(fs.readFileSync(path.join(dataDirectory, 'manifest.json')));
const archiveBytes = fs.readFileSync(path.join(webDirectory, manifest.archive.path));
const archive = new PMTiles({
  getKey: () => manifest.archive.path,
  getBytes: async (offset, length) => {
    const endOffset = Math.min(offset + length, archiveBytes.length);
    return {
      data: archiveBytes.buffer.slice(archiveBytes.byteOffset + offset, archiveBytes.byteOffset + endOffset)
    };
  }
});

function tileCoordinates(longitude, latitude, zoom) {
  const x = Math.floor(((longitude + 180) / 360) * 2 ** zoom);
  const y = Math.floor(((1 - Math.asinh(Math.tan((latitude * Math.PI) / 180)) / Math.PI) / 2) * 2 ** zoom);
  return [x, y];
}

function filterHasKind(filter, kind) {
  if (!Array.isArray(filter)) return false;
  if (filter[0] === '==' && filter[1]?.[1] === 'kind') return filter[2] === kind;
  if (filter[0] === 'in' && filter[1]?.[1] === 'kind') return filter[2]?.[1]?.includes(kind) ?? false;
  return filter.some(term => filterHasKind(term, kind));
}

test('canonical land and water kinds use the Web artifact map-core layers', async () => {
  const zoom = 16;
  const [x, y] = tileCoordinates(19.26, 42.437, zoom);
  const tile = await archive.getZxy(zoom, x, y);
  assert.ok(tile, `${zoom}/${x}/${y}`);
  const decoded = new VectorTile(new Pbf(tile.data));
  const style = mapStyle(`pmtiles://${manifest.archive.path}`, 'http://localhost:8080/');
  const selectableIds = new Set(selectableLayerIds([]));

  for (const sourceLayerName of ['surface', 'green_areas']) {
    const sourceLayer = decoded.layers[sourceLayerName];
    assert.ok(sourceLayer?.length, sourceLayerName);

    for (let featureIndex = 0; featureIndex < sourceLayer.length; featureIndex += 1) {
      const feature = sourceLayer.feature(featureIndex);
      const {kind} = feature.properties;
      const styleType = feature.type === 3 ? 'fill' : feature.type === 2 ? 'line' : null;
      assert.equal(typeof kind, 'string', `${sourceLayerName} feature ${featureIndex} must have a kind`);
      assert.ok(styleType, `${sourceLayerName}/${kind}: unsupported geometry type ${feature.type}`);

      const matchingLayers = style.layers.filter(
        layer =>
          layer['source-layer'] === sourceLayerName &&
          layer.type === styleType &&
          filterHasKind(layer.filter, kind)
      );
      assert.ok(matchingLayers.length, `${sourceLayerName}/${kind}: no matching map-core style layer`);

      // The base land fill is a background, not a selectable entity.
      const isBackgroundLand = sourceLayerName === 'surface' && kind === 'land';
      if (!isBackgroundLand) {
        assert.ok(
          matchingLayers.some(layer => selectableIds.has(layer.id)),
          `${sourceLayerName}/${kind}: no selectable map-core layer`
        );
      }
    }
  }
});
