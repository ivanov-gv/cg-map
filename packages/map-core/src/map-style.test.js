import test from 'node:test';
import assert from 'node:assert/strict';
import {featureFilter} from '@maplibre/maplibre-gl-style-spec';
import {mapStyle, basemapColors, drawingGroups, drawingGroupKey, roadLayerIds, selectableLayerIds} from './index.js';

const filterStyle = mapStyle('pmtiles://archive', 'https://local.test/');

function featureFilterForLayer(layer) {
  const layerIndex = filterStyle.layers.findIndex(candidate => candidate.id === layer.id);
  const rootKey = `layers[${layerIndex}].filter`;
  return featureFilter(layer.filter, rootKey);
}

test('canonical owner layers separate water, relief and building placements', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const layers = Object.fromEntries(style.layers.map(layer => [layer.id, layer]));
  for (const [id, sourceLayer] of Object.entries({
    water: 'surface',
    rivers: 'surface',
    shades: 'green_areas',
    'contour-lines': 'relief',
    summits: 'relief',
    'building-numbers': 'label_points',
    'building-entrances': 'buildings',
    'building-entrance-numbers': 'buildings'
  })) {
    assert.equal(layers[id]['source-layer'], sourceLayer, id);
  }
  const water = featureFilterForLayer(layers.water).filter;
  assert.equal(water({zoom: 16}, {type: 3, properties: {kind: 'sea'}}), true);
  assert.equal(water({zoom: 16}, {type: 3, properties: {kind: 'land'}}), false);
});

// Building entrance layer draws entrance points from the buildings source layer.
test('building-entrances layer selects kind=entrance points at zoom 18 in labels group', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const entranceLayer = style.layers.find(layer => layer.id === 'building-entrances');
  assert.ok(entranceLayer, 'building-entrances layer is missing');
  assert.equal(entranceLayer.type, 'circle');
  assert.equal(entranceLayer.source, 'basemap');
  assert.equal(entranceLayer['source-layer'], 'buildings');
  assert.equal(entranceLayer.minzoom, 18);
  assert.deepEqual(entranceLayer.filter, [
    'all', ['==', ['geometry-type'], 'Point'], ['==', ['get', 'kind'], 'entrance']
  ]);
  assert.equal(entranceLayer.paint['circle-radius'], 3);
  assert.equal(entranceLayer.paint['circle-color'], basemapColors.houseNumber);
  assert.equal(entranceLayer.paint['circle-stroke-color'], basemapColors.houseNumberHalo);
  assert.equal(entranceLayer.paint['circle-stroke-width'], 1.5);
  assert.equal(entranceLayer.metadata[drawingGroupKey], 'labels');

  const matches = featureFilterForLayer(entranceLayer).filter;
  // Entrance point matches
  assert.equal(matches({zoom: 18}, {type: 1, properties: {kind: 'entrance'}}), true);
  // Building polygon does not match
  assert.equal(matches({zoom: 18}, {type: 3, properties: {kind: 'building'}}), false);
  // Entrance line does not match (wrong geometry type)
  assert.equal(matches({zoom: 18}, {type: 2, properties: {kind: 'entrance'}}), false);
  // Other point kinds do not match
  assert.equal(matches({zoom: 18}, {type: 1, properties: {kind: 'station'}}), false);
});

// Building entrance label layer shows addr:housenumber and optional ref from canonical entrance properties.
test('building-entrance-numbers layer shows entrance labels at zoom 18 in labels group', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const labelLayer = style.layers.find(layer => layer.id === 'building-entrance-numbers');
  assert.ok(labelLayer, 'building-entrance-numbers layer is missing');
  assert.equal(labelLayer.type, 'symbol');
  assert.equal(labelLayer.source, 'basemap');
  assert.equal(labelLayer['source-layer'], 'buildings');
  assert.equal(labelLayer.minzoom, 18);
  assert.deepEqual(labelLayer.filter, [
    'all', ['==', ['geometry-type'], 'Point'], ['==', ['get', 'kind'], 'entrance']
  ]);
  assert.equal(labelLayer.metadata[drawingGroupKey], 'labels');

  // Check layout properties match Web's entrance-numbers
  assert.deepEqual(labelLayer.layout['text-font'], ['Open Sans Semibold']);
  assert.equal(labelLayer.layout['text-size'], 12);
  assert.equal(labelLayer.layout['text-anchor'], 'top');
  assert.deepEqual(labelLayer.layout['text-offset'], [0, 0.4]);
  assert.equal(labelLayer.layout['text-padding'], 2);

  // Check paint properties match Web's entrance-numbers
  assert.equal(labelLayer.paint['text-color'], basemapColors.houseNumber);
  assert.equal(labelLayer.paint['text-halo-color'], basemapColors.houseNumberHalo);
  assert.equal(labelLayer.paint['text-halo-width'], 1.5);

  // Evaluate the text-field expression for real properties instead of walking syntax
  const textField = labelLayer.layout['text-field'];
  assert.ok(Array.isArray(textField), 'text-field should be an expression');
  assert.equal(textField[0], 'case', 'text-field should be a case expression');

  // Minimal evaluator for the operators used in entranceLabelField: case, has, get, concat, all
  function evaluateExpression(expr, properties) {
    if (!Array.isArray(expr)) return expr;
    const [op, ...args] = expr;
    switch (op) {
      case 'case': {
        // args are [condition1, result1, condition2, result2, ..., otherwise]
        for (let i = 0; i < args.length - 1; i += 2) {
          if (evaluateExpression(args[i], properties)) {
            return evaluateExpression(args[i + 1], properties);
          }
        }
        return evaluateExpression(args[args.length - 1], properties);
      }
      case 'has': {
        const key = args[0];
        return Object.prototype.hasOwnProperty.call(properties, key);
      }
      case 'get': {
        const key = args[0];
        return properties[key] ?? '';
      }
      case 'concat': {
        return args.map(arg => String(evaluateExpression(arg, properties))).join('');
      }
      case 'all': {
        return args.every(arg => evaluateExpression(arg, properties));
      }
      default:
        throw new Error(`Unsupported operator: ${op}`);
    }
  }

  // Test cases: housenumber only, ref only, both, neither
  const cases = [
    {properties: {kind: 'entrance', 'addr:housenumber': '42'}, expected: '42', desc: 'housenumber only'},
    {properties: {kind: 'entrance', ref: 'A'}, expected: 'Ulaz A', desc: 'ref only'},
    {properties: {kind: 'entrance', 'addr:housenumber': '42', ref: 'A'}, expected: '42, Ulaz A', desc: 'both'},
    {properties: {kind: 'entrance'}, expected: '', desc: 'neither'}
  ];

  for (const {properties, expected, desc} of cases) {
    const result = evaluateExpression(textField, properties);
    assert.equal(result, expected, `${desc}: expected "${expected}", got "${result}"`);
  }
});

const walkingLayerIds = ['paths', 'footways', 'park-routes', 'cycleways', 'steps'];
const walkingStyle = mapStyle('pmtiles://archive', 'https://local.test/');
const filters = walkingLayerIds.map(id => {
  const layer = walkingStyle.layers.find(candidate => candidate.id === id);
  return {id, filter: featureFilterForLayer(layer)};
});

function walkingLayersFor(properties) {
  const feature = {type: 2, properties};
  return filters.filter(({filter}) => filter.filter({zoom: 16}, feature)).map(({id}) => id);
}

// Canonical path classes are stored facts; the old derived green-area flag cannot classify a main path.
test('walking patterns come from canonical stored pathClass', () => {
  const cases = [
    [{kind: 'footway', pathClass: 'park'}, 'park-routes'],
    [{kind: 'cycleway', pathClass: 'park'}, 'park-routes'],
    [{kind: 'track', pathClass: 'park'}, 'park-routes'],
    [{kind: 'footway', pathClass: 'city'}, 'footways'],
    [{kind: 'path', pathClass: 'city'}, 'footways'],
    [{kind: 'track', pathClass: 'city'}, 'footways'],
    [{kind: 'footway', pathClass: 'trail'}, 'paths'],
    [{kind: 'track', pathClass: 'trail'}, 'paths'],
    [{kind: 'cycleway', pathClass: 'city'}, 'cycleways'],
    [{kind: 'cycleway', pathClass: 'trail'}, 'cycleways'],
    [{kind: 'steps', pathClass: 'trail'}, 'steps'],
    [{kind: 'footway'}, 'paths'],
    [{kind: 'path', inGreenArea: true}, 'paths'],
    [{kind: 'track', pathClass: 'trail', inGreenArea: true}, 'paths'],
    [{kind: 'cycleway', pathClass: 'main'}, 'cycleways'],
    [{kind: 'steps', inGreenArea: true}, 'steps']
  ];
  for (const [properties, expectedLayer] of cases) {
    assert.deepEqual(walkingLayersFor(properties), [expectedLayer], JSON.stringify(properties));
  }
  for (const properties of [
    {kind: 'footway', pathClass: 'main', inGreenArea: true},
    {kind: 'footway', pathClass: 'main'},
    {kind: 'path', pathClass: 'main'}
  ]) {
    assert.deepEqual(walkingLayersFor(properties), [], JSON.stringify(properties));
  }
  assert.deepEqual(walkingLayersFor({kind: 'cycleway', pathClass: 'main', inGreenArea: true}), ['cycleways']);
  assert.deepEqual(
    walkingLayersFor({kind: 'pedestrian', pathClass: 'city'}),
    [],
    'a pedestrian street stays a street'
  );
});

for (const prefix of ['/', '/cg-map/']) {
  test(`cartography injects local assets at ${prefix}`, () => {
    const baseURL = `https://local.test${prefix}`;
    const style = mapStyle('pmtiles://archive', baseURL);
    assert.equal(style.glyphs, baseURL + 'fonts/{fontstack}/{range}.pbf');
    assert.equal(style.layers.find(layer => layer.id === 'building-numbers')['source-layer'], 'label_points');
    assert.equal(style.layers.find(layer => layer.id === 'building-numbers').source, 'basemap');
    assert.equal(style.sources.basemap.url, 'pmtiles://archive');
    assert.ok(style.layers.some(layer => layer.id === 'steps'));
  });
}

test('every extracted green kind keeps the park fill', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const land = style.layers.find(layer => layer.id === 'land');
  assert.deepEqual(land.paint['fill-color'], [
    'case',
    ['in', ['get', 'kind'], ['literal', [
      'park', 'garden', 'woods', 'meadow', 'grass',
      'scrub', 'sports', 'cemetery', 'playground'
    ]]],
    basemapColors.park,
    basemapColors.land
  ]);
});

// Canonical green-area owners include stored shade polygons.
test('stored shades use the shaded tone over green areas and below roads', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const shade = style.layers.find(layer => layer.id === 'shades');
  assert.ok(shade, 'shades is missing');
  assert.equal(shade.type, 'fill');
  assert.equal(shade.source, 'basemap');
  assert.equal(shade['source-layer'], 'green_areas');
  assert.deepEqual(shade.filter, [
    'all', ['==', ['geometry-type'], 'Polygon'], ['==', ['get', 'kind'], 'shade']
  ]);
  assert.deepEqual(shade.paint, {'fill-color': basemapColors.shadedSlope, 'fill-antialias': false});
  assert.equal(shade.minzoom, 12);
  assert.equal(shade.metadata[drawingGroupKey], 'shades');
  const matches = featureFilterForLayer(shade).filter;
  assert.equal(matches({zoom: 16}, {type: 3, properties: {kind: 'shade'}}), true);
  assert.equal(matches({zoom: 16}, {type: 3, properties: {kind: 'park'}}), false);

  const positionOf = id => style.layers.findIndex(layer => layer.id === id);
  const shadePosition = positionOf('shades');
  const groundRoadIds = ['road-casing', 'minor-casing', 'minor-roads', 'major-roads', 'paths', 'steps'];
  const groundRoadPositions = groundRoadIds.map(positionOf);
  assert.ok(positionOf('land') < shadePosition, 'shades must cover green areas');
  assert.ok(shadePosition < Math.min(...groundRoadPositions), 'shades must stay below ground roads');
  assert.ok(shadePosition < positionOf('canyon-wall-0'), 'shades stay below canyon walls');
});

// The wiki's bottom-to-top order is a design rule: a layer moved or added out of order breaks this test.
test('basemap layers follow the drawing order', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const groupPositions = style.layers.map(layer => {
    const position = drawingGroups.indexOf(layer.metadata?.[drawingGroupKey]);
    assert.ok(position >= 0, `${layer.id} has no drawing group`);
    return position;
  });
  const isInOrder = groupPositions.every((position, index) => index === 0 || position >= groupPositions[index - 1]);
  assert.ok(isInOrder, style.layers.map(layer => layer.metadata[drawingGroupKey]).join(' → '));
});

test('coastline lines are not styled as waterways', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const rivers = style.layers.find(layer => layer.id === 'rivers');
  assert.deepEqual(rivers.filter, [
    'all',
    ['==', ['geometry-type'], 'LineString'],
    ['in', ['get', 'kind'], ['literal', ['river', 'stream', 'canal', 'ditch', 'drain']]]
  ]);
});

// The canonical surface layer also contains land, which must not be painted as water.
test('the stored sea polygon passes the water fill filter', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const water = style.layers.find(layer => layer.id === 'water');
  const matches = featureFilterForLayer(water).filter;
  assert.equal(matches({zoom: 16}, {type: 3, properties: {kind: 'sea'}}), true);
  assert.equal(matches({zoom: 16}, {type: 3, properties: {kind: 'lake'}}), true);
  assert.equal(matches({zoom: 16}, {type: 3, properties: {kind: 'land'}}), false);
  assert.equal(water.paint['fill-color'], basemapColors.water);
});

// One outline carries every road of a crossing, so the deck must not come back as a widened road stroke.
test('one bridge outline draws a grey deck fill with a dark edge from the bridges layer', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const deck = style.layers.find(layer => layer.id === 'bridge-decks');
  const edge = style.layers.find(layer => layer.id === 'bridge-deck-edges');
  assert.ok(deck, 'bridge-decks is missing');
  assert.ok(edge, 'bridge-deck-edges is missing');
  assert.equal(deck.type, 'fill');
  assert.equal(edge.type, 'line');
  assert.equal(deck.source, 'basemap');
  assert.equal(edge.source, 'basemap');
  assert.equal(deck['source-layer'], 'bridges');
  assert.equal(edge['source-layer'], 'bridges');
  assert.equal(deck.paint['fill-color'], basemapColors.bridgeDeck);
  assert.equal(edge.paint['line-color'], basemapColors.bridgeDeckEdge);
  assert.ok(edge.paint['line-width'] > 0);
});

test('bridge decks sit above ground roads and water but below roads on bridges', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const positionOf = id => style.layers.findIndex(layer => layer.id === id);
  const deck = positionOf('bridge-decks');
  const edge = positionOf('bridge-deck-edges');
  const belowDeck = ['land', 'canyon-rims', 'water', 'buildings'].map(positionOf);
  const groundRoadIds = [
    'road-casing', 'minor-casing', 'minor-roads', 'pedestrian-streets', 'major-roads',
    'paths', 'footways', 'park-routes', 'cycleways', 'steps'
  ];
  const groundRoads = groundRoadIds.map(positionOf);
  const raisedRoads = groundRoadIds.map(id => positionOf(`${id}-on-bridge`));
  assert.ok(deck >= 0 && edge > deck, `deck ${deck}, edge ${edge}`);
  for (const index of belowDeck) assert.ok(index >= 0 && index < deck, `layer ${index} is not below the deck`);
  for (const index of groundRoads) assert.ok(index >= 0 && index < deck, `ground road ${index} is not below the deck`);
  for (const index of raisedRoads) assert.ok(index > edge, `road on a bridge ${index} is not above the deck`);
  assert.ok(drawingGroups.indexOf('stairways') < drawingGroups.indexOf('bridges'));
  assert.ok(drawingGroups.indexOf('bridges') < drawingGroups.indexOf('bridge-streets'));
});

test('roadLayerIds returns ground and on-bridge layers for the requested road kinds', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const publishedIds = new Set(style.layers.map(layer => layer.id));
  const roadLineIds = style.layers
    .filter(layer => layer.type === 'line' && layer['source-layer'] === 'roads')
    .map(layer => layer.id);
  const groundIds = roadLineIds.filter(id => !id.endsWith('-on-bridge'));
  assert.deepEqual(roadLayerIds(['steps', 'major-roads']), [
    'steps', 'steps-on-bridge', 'major-roads', 'major-roads-on-bridge'
  ]);
  assert.deepEqual([...roadLayerIds(groundIds)].sort(), [...roadLineIds].sort());
  for (const id of roadLayerIds(groundIds)) assert.ok(publishedIds.has(id), `${id} is not published`);
  assert.throws(() => roadLayerIds(['road-labels']), /Unknown road layer: road-labels/);
  assert.throws(() => roadLayerIds(['steps-on-bridge']), /Unknown road layer: steps-on-bridge/);
});

test('a road is placed by its own bridge tag or layer, never by a crossing deck', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const roadLayers = style.layers.filter(layer => layer.type === 'line' && layer['source-layer'] === 'roads');
  const positionOf = id => style.layers.findIndex(layer => layer.id === id);
  const deck = positionOf('bridge-decks');
  const edge = positionOf('bridge-deck-edges');
  const matchingLayers = properties => roadLayers
    .filter(layer => {
      const filter = featureFilterForLayer(layer).filter;
      return filter({zoom: 16}, {type: 2, properties});
    })
    .map(layer => layer.id);
  const groundRoad = matchingLayers({kind: 'primary'});
  assert.ok(groundRoad.length > 0, 'a ground road needs a road layer');
  assert.ok(
    groundRoad.every(id => positionOf(id) < deck),
    `ground roads must stay below the deck: ${groundRoad.join(', ')}`
  );
  for (const properties of [
    {kind: 'primary', bridge: 'yes'},
    {kind: 'primary', bridge: 'viaduct'},
    {kind: 'primary', layer: '1'},
    {kind: 'primary', layer: 2},
    {kind: 'footway', bridge: 'yes', pathClass: 'trail'}
  ]) {
    const onBridge = matchingLayers(properties);
    assert.ok(onBridge.length > 0, `${JSON.stringify(properties)} has no road layer`);
    assert.ok(
      onBridge.every(id => id.endsWith('-on-bridge') && positionOf(id) > edge),
      `${JSON.stringify(properties)} is not above the deck: ${onBridge.join(', ')}`
    );
  }
  for (const properties of [
    {kind: 'primary', bridge: 'no'},
    {kind: 'primary', bridge: 'yes', layer: '-1'},
    {kind: 'primary', layer: '-1', tunnel: 'yes'},
    {kind: 'primary', tunnel: 'yes', layer: '1'},
    {kind: 'primary', tunnel: 'yes', bridge: 'yes', layer: 2}
  ]) {
    const below = matchingLayers(properties);
    assert.ok(below.length > 0, `${JSON.stringify(properties)} has no road layer`);
    assert.ok(
      below.every(id => positionOf(id) < deck),
      `${JSON.stringify(properties)} must stay below the deck: ${below.join(', ')}`
    );
  }
});

test('bridge drawing uses outlines instead of bridge-tagged road strokes', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const bridgeGroup = style.layers
    .filter(layer => layer.metadata?.[drawingGroupKey] === 'bridges')
    .map(layer => layer.id);
  const deckLayers = style.layers.filter(layer => layer['source-layer'] === 'bridges');
  assert.deepEqual(bridgeGroup, ['bridge-decks', 'bridge-deck-edges']);
  assert.deepEqual(deckLayers.map(layer => layer.id), ['bridge-decks', 'bridge-deck-edges']);
  for (const layer of deckLayers) {
    const matches = featureFilterForLayer(layer).filter;
    assert.equal(matches({zoom: 16}, {type: 3, properties: {kind: 'bridge'}}), true, layer.id);
    assert.equal(matches({zoom: 16}, {type: 2, properties: {kind: 'primary', bridge: 'yes'}}), false, layer.id);
  }
});

const railwayTrackLayerIds = ['platform-areas', 'platform-lines', 'rail-casing', 'rail-ties', 'disused-rail'];
const railwayLabelLayerIds = ['railway-stations', 'railway-halts'];
const railwayLayerIds = [...railwayTrackLayerIds, ...railwayLabelLayerIds];

function railwayLayers() {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  return Object.fromEntries(
    railwayLayerIds.map(id => [id, style.layers.find(layer => layer.id === id)])
  );
}

function railwayLayersFor(layers, feature) {
  return railwayLayerIds.filter(id => featureFilterForLayer(layers[id]).filter({zoom: 16}, feature));
}

// The data publishes one `railways` source with a `kind`; each drawing layer must select its own geometry and kind.
test('railway layers read the railways source and separate their kinds', () => {
  const layers = railwayLayers();
  for (const id of railwayLayerIds) {
    assert.ok(layers[id], `${id} is missing`);
    assert.equal(layers[id].source, 'basemap', id);
    assert.equal(layers[id]['source-layer'], 'railways', id);
  }
  const cases = [
    [{type: 2, properties: {kind: 'rail'}}, ['rail-casing', 'rail-ties']],
    [{type: 2, properties: {kind: 'disused_rail'}}, ['disused-rail']],
    [{type: 3, properties: {kind: 'platform'}}, ['platform-areas']],
    [{type: 2, properties: {kind: 'platform'}}, ['platform-lines']],
    [{type: 1, properties: {kind: 'station'}}, ['railway-stations']],
    [{type: 1, properties: {kind: 'halt'}}, ['railway-halts']],
    [{type: 3, properties: {kind: 'rail'}}, []]
  ];
  for (const [feature, expected] of cases) {
    assert.deepEqual(railwayLayersFor(layers, feature), expected, JSON.stringify(feature));
  }
});

const raisedRailwayLayerIds = railwayTrackLayerIds.map(id => `${id}-on-bridge`);
function allRailwayLayers() {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  return Object.fromEntries(
    [...railwayLayerIds, ...raisedRailwayLayerIds].map(id => [id, style.layers.find(layer => layer.id === id)])
  );
}

function allRailwayLayersFor(layers, feature) {
  return [...railwayLayerIds, ...raisedRailwayLayerIds]
    .filter(id => featureFilterForLayer(layers[id]).filter({zoom: 16}, feature));
}

// Ground railways match without bridge tags; raised railways match with bridge=yes or positive layer (not tunnel, not negative layer).
test('raised railway layers match bridge=yes and positive layer, not tunnel or negative layer', () => {
  const layers = allRailwayLayers();
  const groundRail = {type: 2, properties: {kind: 'rail'}};
  const onBridgeRail = {type: 2, properties: {kind: 'rail', bridge: 'yes'}};
  const onLayerRail = {type: 2, properties: {kind: 'rail', layer: 1}};
  const tunnelRail = {type: 2, properties: {kind: 'rail', tunnel: 'yes'}};
  const negativeLayerRail = {type: 2, properties: {kind: 'rail', layer: -1}};
  const tunnelOnBridgeRail = {type: 2, properties: {kind: 'rail', tunnel: 'yes', bridge: 'yes', layer: 2}};

  // Ground rail matches ground layers only
  const groundMatches = allRailwayLayersFor(layers, groundRail);
  assert.ok(groundMatches.every(id => !id.endsWith('-on-bridge')), 'ground rail should not match raised layers');
  assert.ok(groundMatches.includes('rail-casing'), 'ground rail should match rail-casing');
  assert.ok(groundMatches.includes('rail-ties'), 'ground rail should match rail-ties');

  // Bridge=yes rail matches raised layers
  const bridgeMatches = allRailwayLayersFor(layers, onBridgeRail);
  assert.ok(bridgeMatches.every(id => id.endsWith('-on-bridge')), 'bridge=yes rail should match raised layers only');
  assert.ok(bridgeMatches.includes('rail-casing-on-bridge'), 'bridge=yes rail should match rail-casing-on-bridge');
  assert.ok(bridgeMatches.includes('rail-ties-on-bridge'), 'bridge=yes rail should match rail-ties-on-bridge');

  // Positive layer rail matches raised layers
  const layerMatches = allRailwayLayersFor(layers, onLayerRail);
  assert.ok(layerMatches.every(id => id.endsWith('-on-bridge')), 'layer=1 rail should match raised layers only');
  assert.ok(layerMatches.includes('rail-casing-on-bridge'), 'layer=1 rail should match rail-casing-on-bridge');

  // Tunnel rail matches ground layers (tunnel overrides bridge/layer)
  const tunnelMatches = allRailwayLayersFor(layers, tunnelRail);
  assert.ok(tunnelMatches.every(id => !id.endsWith('-on-bridge')), 'tunnel rail should not match raised layers');

  // Negative layer rail matches ground layers
  const negativeLayerMatches = allRailwayLayersFor(layers, negativeLayerRail);
  assert.ok(negativeLayerMatches.every(id => !id.endsWith('-on-bridge')), 'layer=-1 rail should not match raised layers');

  // Tunnel with bridge=yes and positive layer still matches ground (tunnel wins)
  const tunnelBridgeMatches = allRailwayLayersFor(layers, tunnelOnBridgeRail);
  assert.ok(tunnelBridgeMatches.every(id => !id.endsWith('-on-bridge')), 'tunnel+bridge+layer rail should not match raised layers');
});

test('rail ties are lighter dashes over a widening casing, and disused track is fainter', () => {
  const layers = railwayLayers();
  const casing = layers['rail-casing'].paint;
  const ties = layers['rail-ties'].paint;
  assert.equal(casing['line-color'], basemapColors.railwayTrack);
  assert.equal(ties['line-color'], basemapColors.railwayTie);
  assert.ok(ties['line-dasharray']?.length > 0, 'ties need a dash pattern');
  // Interpolation stops are zoom, width pairs; a flat width would break the widening track.
  const casingWidths = casing['line-width'].slice(4).filter((_value, index) => index % 2 === 1);
  assert.deepEqual(casingWidths, [...casingWidths].sort((left, right) => left - right));
  assert.ok(casingWidths.at(-1) > casingWidths[0]);
  assert.equal(layers['disused-rail'].paint['line-color'], basemapColors.railwayTrack);
  assert.ok(layers['disused-rail'].paint['line-opacity'] < 1);
  assert.ok(layers['disused-rail'].paint['line-dasharray']?.length > 0);
  assert.equal(layers['platform-areas'].paint['fill-color'], basemapColors.railwayPlatform);
});

test('railways stay below ground roads but above land; raised railways draw above bridge decks', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const positionOf = id => style.layers.findIndex(layer => layer.id === id);
  const groundTrackLayerIds = ['platform-areas', 'platform-lines', 'rail-casing', 'rail-ties', 'disused-rail'];
  const raisedTrackLayerIds = groundTrackLayerIds.map(id => `${id}-on-bridge`);
  const groundTrackPositions = groundTrackLayerIds.map(positionOf);
  const raisedTrackPositions = raisedTrackLayerIds.map(positionOf);
  const labelPositions = railwayLabelLayerIds.map(positionOf);
  const landPositions = ['land', 'meadows'].map(positionOf);
  const groundRoadPositions = [
    'road-casing', 'minor-casing', 'minor-roads', 'major-roads', 'steps'
  ].map(positionOf);
  const raisedRoadPositions = [
    'road-casing-on-bridge', 'minor-casing-on-bridge', 'minor-roads-on-bridge',
    'major-roads-on-bridge', 'steps-on-bridge'
  ].map(positionOf);
  const deckPositions = ['bridge-decks', 'bridge-deck-edges'].map(positionOf);

  // All layers exist
  const allPositions = [
    ...landPositions, ...groundTrackPositions, ...raisedTrackPositions,
    ...groundRoadPositions, ...raisedRoadPositions, ...labelPositions, ...deckPositions
  ];
  assert.ok(allPositions.every(position => position >= 0), 'a layer in the drawing chain is missing');

  // Ground railways: above land, below ground roads
  assert.ok(Math.max(...landPositions) < Math.min(...groundTrackPositions), 'ground tracks must cover land');
  assert.ok(Math.max(...groundTrackPositions) < Math.min(...groundRoadPositions), 'ground roads must cover ground tracks');

  // Raised railways: above bridge decks, below raised roads (in bridge-railways group)
  assert.ok(Math.max(...deckPositions) < Math.min(...raisedTrackPositions), 'raised tracks must be above bridge decks');
  assert.ok(Math.max(...raisedTrackPositions) < Math.min(...raisedRoadPositions), 'raised roads must cover raised tracks');

  // Drawing group order
  assert.ok(drawingGroups.indexOf('railways') < drawingGroups.indexOf('streets'));
  assert.ok(drawingGroups.indexOf('bridges') < drawingGroups.indexOf('bridge-railways'));
  assert.ok(drawingGroups.indexOf('bridge-railways') < drawingGroups.indexOf('bridge-streets'));
  assert.ok(drawingGroups.indexOf('bridge-stairways') < drawingGroups.indexOf('labels'));

  // Railway label layers are in labels group
  for (const id of railwayLabelLayerIds) {
    assert.equal(style.layers.find(layer => layer.id === id).metadata[drawingGroupKey], 'labels');
  }
});

test('selectableLayerIds includes bridge decks and raised roads while excluding labels', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const publishedIds = new Set(style.layers.map(layer => layer.id));
  const placeLayerIds = ['place-icons-2-open'];
  const layerIds = selectableLayerIds(placeLayerIds);

  assert.deepEqual(layerIds.slice(0, placeLayerIds.length), placeLayerIds);
  assert.ok(layerIds.includes('buildings'), 'includes buildings layer');
  assert.ok(layerIds.includes('major-roads'), 'includes road layer');
  assert.ok(layerIds.includes('water'), 'includes water layer');
  assert.ok(layerIds.includes('rivers'), 'includes rivers layer');
  assert.ok(layerIds.includes('protected-areas'), 'includes protected-areas layer');
  assert.ok(layerIds.includes('land'), 'includes land layer');
  assert.ok(layerIds.includes('meadows'), 'includes meadows layer');
  assert.ok(layerIds.includes('bridge-decks'), 'includes bridge deck fill layer');
  assert.ok(layerIds.includes('bridge-deck-edges'), 'includes bridge deck outline layer');
  assert.ok(layerIds.includes('major-roads-on-bridge'), 'includes raised roads');

  const bridgeDeckIndex = style.layers.findIndex(layer => layer.id === 'bridge-decks');
  const raisedRoadIndex = style.layers.findIndex(layer => layer.id === 'major-roads-on-bridge');
  assert.ok(raisedRoadIndex > bridgeDeckIndex, 'raised road hits stay above bridge deck hits');

  // Should NOT include label layers.
  assert.ok(!layerIds.includes('river-names'), 'excludes river-names label layer');
  assert.ok(!layerIds.includes('stream-canal-names'), 'excludes stream-canal-names label layer');
  assert.ok(!layerIds.includes('water-large-names'), 'excludes water-large-names label layer');
  assert.ok(!layerIds.includes('pond-names'), 'excludes pond-names label layer');
  assert.ok(!layerIds.includes('road-labels'), 'excludes road-labels layer');
  assert.ok(!layerIds.includes('building-numbers'), 'excludes building-numbers label layer');
  assert.ok(!layerIds.includes('railway-stations'), 'excludes railway-stations label layer');
  assert.ok(!layerIds.includes('railway-halts'), 'excludes railway-halts label layer');
  assert.ok(!layerIds.includes('contour-labels'), 'excludes contour-labels label layer');
  assert.ok(!layerIds.includes('summit-names'), 'excludes summit-names label layer');
  assert.ok(!layerIds.includes('building-entrance-numbers'), 'excludes building-entrance-numbers label layer');
  assert.ok(!layerIds.includes('place-names-1-open'), 'excludes place-names label layer');
  assert.ok(!layerIds.includes('place-icons-1-open'), 'excludes place-icons label layer');

  for (const id of layerIds.slice(placeLayerIds.length)) {
    assert.ok(publishedIds.has(id), `${id} is not a published layer`);
  }
});

test('selectableLayerIds derives fill/line from owner layers, including bridges but excluding symbols and land/shades', () => {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  const placeLayerIds = ['place-icons-2-open'];
  const layerIds = selectableLayerIds(placeLayerIds);

  const expected = new Set();
  for (const layer of style.layers) {
    const sourceLayer = layer['source-layer'];
    const type = layer.type;
    const id = layer.id;
    if (!sourceLayer) continue;
    if (type !== 'fill' && type !== 'line') continue;
    if (!['buildings', 'roads', 'surface', 'green_areas', 'bridges'].includes(sourceLayer)) continue;
    if (id === 'surface-land' || id === 'shades') continue;
    expected.add(id);
  }

  assert.deepEqual(new Set(layerIds.slice(placeLayerIds.length)), expected, 'basemap layer IDs match the derived rule');
});
