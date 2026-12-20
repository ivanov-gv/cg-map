import test from 'node:test';
import assert from 'node:assert/strict';
import {featureFilter, validateStyleMin} from '@maplibre/maplibre-gl-style-spec';
import {mapStyle} from './map-style.js';
import {basemapColors as colors} from './basemap-palette.js';

const polygon = 3;
const line = 2;
const point = 1;

// Each entry specifies the complete drawing order and an independently chosen matching owner.
const groundRoads = [
  ['road-casing', 'primary', null, colors.majorStreetCasing, 0],
  ['minor-casing', 'residential', null, colors.minorStreetCasing, 13],
  ['minor-roads', 'residential', null, colors.minorStreet, 11],
  ['pedestrian-streets', 'pedestrian', null, colors.pedestrianStreet, 13],
  ['major-roads', 'primary', null, colors.majorStreet, 0],
  ['paths', 'footway', 'trail', colors.trail, 13],
  ['footways', 'footway', 'city', colors.cityFootpath, 13],
  ['park-route-casing', 'footway', 'park', colors.parkRouteCasing, 13],
  ['park-routes', 'footway', 'park', colors.parkRoute, 13],
  ['cycleways', 'cycleway', null, colors.cycleway, 13],
  ['steps', 'steps', null, colors.stairway, 13]
];

function roadCase([id, kind, pathClass, color, minzoom], raised = false) {
  const properties = {kind, ...(pathClass && {pathClass}), ...(raised && {bridge: 'yes'})};
  return {
    id: raised ? `${id}-on-bridge` : id, source: 'roads', type: line, properties,
    colorProperty: 'line-color', color, minzoom
  };
}

function ownerCase(id, source, type, kind, colorProperty, color, minzoom, properties = {}) {
  return {id, source, type, properties: {kind, ...properties}, colorProperty, color, minzoom};
}

const canyonCases = Array.from({length: 10}, (_, index) =>
  ownerCase(`canyon-wall-${index}`, 'canyon_rims', line, 'canyon-rim', 'line-color', null, 13)
);

const cases = [
  ownerCase('surface-land', 'surface', polygon, 'land', 'fill-color', colors.land),
  ownerCase('protected-areas', 'green_areas', polygon, 'protected-area', 'fill-color', colors.land, 10),
  ownerCase('land', 'green_areas', polygon, 'park', 'fill-color', null),
  ownerCase('shades', 'green_areas', polygon, 'shade', 'fill-color', colors.shadedSlope, 12),
  ...canyonCases,
  ownerCase('canyon-rims', 'canyon_rims', line, 'canyon-rim', 'line-color', colors.canyonRim, 13),
  ownerCase('water', 'surface', polygon, 'sea', 'fill-color', colors.water),
  ownerCase('rivers', 'surface', line, 'river', 'line-color', colors.water),
  ownerCase('buildings', 'buildings', polygon, 'building', 'fill-color', colors.building, 13),
  ownerCase('meadows', 'green_areas', polygon, 'meadow', 'fill-color', colors.meadow, 13, {destination: true}),
  ownerCase('contour-lines', 'relief', line, 'contour', 'line-color', colors.contour, 15),
  ownerCase('platform-areas', 'railways', polygon, 'platform', 'fill-color', colors.railwayPlatform, 12),
  ownerCase('platform-lines', 'railways', line, 'platform', 'line-color', colors.railwayPlatform, 12),
  ownerCase('rail-casing', 'railways', line, 'rail', 'line-color', colors.railwayTrack, 12),
  ownerCase('rail-ties', 'railways', line, 'rail', 'line-color', colors.railwayTie, 12),
  ownerCase('disused-rail', 'railways', line, 'disused_rail', 'line-color', colors.railwayTrack, 12),
  ...groundRoads.map(road => roadCase(road)),
  ownerCase('bridge-decks', 'bridges', polygon, 'bridge', 'fill-color', colors.bridgeDeck, 12),
  ownerCase('bridge-deck-edges', 'bridges', polygon, 'bridge', 'line-color', colors.bridgeDeckEdge, 12),
  // Raised railways (bridge=yes or positive layer, not tunnel, not negative layer) draw in bridge-railways group
  ownerCase('platform-areas-on-bridge', 'railways', polygon, 'platform', 'fill-color', colors.railwayPlatform, 12, {bridge: 'yes'}),
  ownerCase('platform-lines-on-bridge', 'railways', line, 'platform', 'line-color', colors.railwayPlatform, 12, {bridge: 'yes'}),
  ownerCase('rail-casing-on-bridge', 'railways', line, 'rail', 'line-color', colors.railwayTrack, 12, {bridge: 'yes'}),
  ownerCase('rail-ties-on-bridge', 'railways', line, 'rail', 'line-color', colors.railwayTie, 12, {bridge: 'yes'}),
  ownerCase('disused-rail-on-bridge', 'railways', line, 'disused_rail', 'line-color', colors.railwayTrack, 12, {bridge: 'yes'}),
  ...groundRoads.map(road => roadCase(road, true)),
  ownerCase('contour-labels', 'relief', line, 'contour', 'text-color', colors.contour, 15),
  // Water name layers first in the labels group so other labels (roads, POIs, parks, railways, hills, entrances)
  // win collisions. In MapLibre, later layers are placed first and win; water names should yield.
  ownerCase('river-names', 'surface', line, 'river', 'text-color', colors.waterName, 10, {name: 'River'}),
  ownerCase('stream-canal-names', 'surface', line, 'stream', 'text-color', colors.waterName, 12, {name: 'Stream'}),
  ownerCase('water-large-names', 'label_points', point, 'lake', 'text-color', colors.waterName, 10, {name: 'Lake'}),
  ownerCase('pond-names', 'label_points', point, 'pond', 'text-color', colors.waterName, 14, {name: 'Pond'}),
  ownerCase('road-labels', 'roads', line, 'residential', 'text-color', colors.streetLabel, 13, {name: 'Street'}),
  ownerCase('building-numbers', 'label_points', point, 'building', 'text-color', colors.houseNumber, 14.81),
  ownerCase('railway-halts', 'railways', point, 'halt', 'text-color', colors.streetLabel, 12),
  ownerCase('railway-stations', 'railways', point, 'station', 'text-color', colors.streetLabel, 12),
  ownerCase('park-names', 'label_lines', line, 'park', 'text-color', colors.parkName, 14),
  ownerCase('summits', 'relief', point, 'summit', 'text-color', colors.summit, 12, {name: 'Hill'}),
  // Entrance layers in the labels drawing group (at the top per wiki order)
  ownerCase('building-entrances', 'buildings', point, 'entrance', 'circle-color', colors.houseNumber, 18),
  ownerCase('building-entrance-numbers', 'buildings', point, 'entrance', 'text-color', colors.houseNumber, 18)
];

test('every basemap layer selects canonical owner geometry in drawing order', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  assert.deepEqual(style.layers.map(layer => layer.id), ['background', ...cases.map(entry => entry.id)]);
  assert.deepEqual(style.layers[0].paint, {'background-color': colors.background});
  for (const [index, entry] of cases.entries()) {
    const layer = style.layers[index + 1];
    assert.equal(layer.source, 'basemap', entry.id);
    assert.equal(layer['source-layer'], entry.source, entry.id);
    const actualMinZoom = entry.id === 'building-numbers' ? Number(layer.minzoom.toFixed(2)) : layer.minzoom;
    assert.equal(actualMinZoom, entry.minzoom, entry.id);
    const expectedType = entry.colorProperty.startsWith('text-') ? 'symbol' : entry.colorProperty.split('-')[0];
    assert.equal(layer.type, expectedType, entry.id);
    const rootKey = `layers[${index + 1}].filter`;
    const matches = featureFilter(layer.filter, rootKey).filter;
    assert.equal(matches({zoom: 16}, {type: entry.type, properties: entry.properties}), true, entry.id);
    assert.equal(matches({zoom: 16}, {type: entry.type, properties: {...entry.properties, kind: 'unrelated'}}), false, entry.id);
    const wrongType = entry.type === polygon ? point : polygon;
    assert.equal(matches({zoom: 16}, {type: wrongType, properties: entry.properties}), false, entry.id);
    if (entry.color !== null) assert.deepEqual(layer.paint[entry.colorProperty], entry.color, entry.id);
    else assert.ok(Array.isArray(layer.paint[entry.colorProperty]), entry.id);
  }
  assert.deepEqual(validateStyleMin(style), []);
});

test('stored building label points retain their display rules', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const numbers = style.layers.find(layer => layer.id === 'building-numbers');
  assert.deepEqual(numbers.layout['text-field'], ['get', 'addr:housenumber']);
  assert.equal(numbers.layout.visibility, undefined);
  const numberLayerIndex = style.layers.indexOf(numbers);
  const numberRootKey = `layers[${numberLayerIndex}].filter`;
  const numberMatches = featureFilter(numbers.filter, numberRootKey).filter;
  for (const kind of ['building', 'entrance', 'address']) {
    assert.equal(numberMatches({zoom: 16}, {type: point, properties: {kind}}), true, kind);
  }
});

test('road strokes keep their widths and dash patterns at both levels', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const serviceWidth = ['match', ['get', 'kind'], 'service', 1.2, 2];
  const serviceWidthAt17 = ['match', ['get', 'kind'], 'service', 5, 8];
  const serviceWidthAt20 = ['match', ['get', 'kind'], 'service', 22, 35];
  const widths = {
    'road-casing': [7, 0.7, 12, 2, 16, 9, 20, 65],
    'minor-casing': [13, 1.6, 14, 3.2, 17, 10, 20, 38],
    'minor-roads': [11, 0.8, 14, serviceWidth, 17, serviceWidthAt17, 20, serviceWidthAt20],
    'pedestrian-streets': [13, 1.5, 14, 2.5, 17, 7, 20, 28],
    'major-roads': [7, 0.5, 12, 1.3, 16, 6, 20, 48],
    paths: [13, 0.6, 14, 1, 17, 1.5, 20, 3],
    footways: [13, 0.72, 14, 1.2, 17, 1.8, 20, 3.5],
    'park-route-casing': [13, 1.44, 14, 2.4, 17, 3.6, 20, 9],
    'park-routes': [13, 0.84, 14, 1.4, 17, 2.2, 20, 6],
    cycleways: [13, 0.72, 14, 1.2, 17, 2, 20, 4],
    steps: [13, 1.44, 14, 2.4, 17, 4, 20, 9]
  };
  const dashes = {paths: [0, 2.2], footways: [0, 2.2], cycleways: [3, 1.5], steps: [0.4, 0.35]};
  for (const [id, stops] of Object.entries(widths)) {
    for (const suffix of ['', '-on-bridge']) {
      const layer = style.layers.find(candidate => candidate.id === id + suffix);
      assert.deepEqual(layer.paint['line-width'], ['interpolate', ['exponential', 1.5], ['zoom'], ...stops], layer.id);
      assert.deepEqual(layer.paint['line-dasharray'], dashes[id], layer.id);
      assert.equal(layer.layout['line-join'], 'round', layer.id);
    }
  }
});
