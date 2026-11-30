import test from 'node:test';
import assert from 'node:assert/strict';
import {mapStyle, parseVisibilityConfig} from '@ivanov-gv/map-core';
import {installPlaceDirectoryLayers} from './public-map-layers.js';

const rawVisibilityConfig = {
  version: 1,
  legacyFallbackLevel: 5,
  levels: [12, 14, 15, 16, 17].map((minZoom, index) => ({level: index + 1, minZoom}))
};
const visibilityConfig = parseVisibilityConfig(rawVisibilityConfig);

function layerRanges(layers) {
  return layers.map(({id, minzoom, maxzoom}) => ({id, minzoom, maxzoom}));
}

test('directory layers use each published visibility threshold and do not cluster places', () => {
  const places = visibilityConfig.levels.map(level => ({
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.26 + level / 1000, 42.44]},
    properties: {
      id: `place-${level}`,
      name: `Place ${level}`,
      category: 'sights',
      visibilityLevel: level
    }
  }));
  const additions = [];
  const map = {
    addLayer(layer, beforeId) {
      additions.push({layer, beforeId});
    }
  };

  const installedLayers = installPlaceDirectoryLayers(map, places, visibilityConfig);
  const expectedIconRanges = [...visibilityConfig.levels]
    .reverse()
    .map(level => ({
      id: `place-icons-${level}-open`,
      minzoom: visibilityConfig.thresholds.get(level),
      maxzoom: undefined
    }));
  const expectedNameRanges = expectedIconRanges.map(({id, minzoom, maxzoom}) => ({
    id: id.replace('place-icons-', 'place-names-'),
    minzoom,
    maxzoom
  }));

  assert.deepEqual(layerRanges(installedLayers.icons), expectedIconRanges);
  assert.deepEqual(layerRanges(installedLayers.names), expectedNameRanges);
  assert.ok(additions.every(({beforeId}) => beforeId === 'road-labels'));
  assert.equal(additions.some(({layer}) => layer.id === 'clusters'), false);
});

test('the basemap keeps footways, paths, cycleways and steps in separate layers', () => {
  const expectedLayerIds = ['footways', 'paths', 'cycleways', 'steps'];
  const mapLayers = mapStyle('pmtiles://archive', 'https://local.test/').layers;
  const mapLayerIds = new Set(mapLayers.map(layer => layer.id));

  assert.deepEqual(expectedLayerIds.filter(layerId => mapLayerIds.has(layerId)), expectedLayerIds);
});