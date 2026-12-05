import test from 'node:test';
import assert from 'node:assert/strict';
import {featureFilter, validateStyleMin} from '@maplibre/maplibre-gl-style-spec';
import {mapStyle} from './map-style.js';
import {stateColors, statePaints} from './overlay.js';
import {installEntityHighlight} from './entity-highlight.js';
import {drawingGroupKey} from './drawing-order.js';
import {installPlaces} from './places.js';
import {parseVisibilityConfig} from './place-visibility.js';

const polygon = ['==', ['geometry-type'], 'Polygon'];
const line = ['==', ['geometry-type'], 'LineString'];
const point = ['==', ['geometry-type'], 'Point'];
const placesConfig = parseVisibilityConfig({
  version: 1, levels: [{level: 1, minZoom: 12}, {level: 2, minZoom: 14}, {level: 3, minZoom: 16}],
  legacyFallbackLevel: 3
}, {fallbackLevel: 3, kinds: {hotel: 2}, categories: {food: 3}});

// Mock MapLibre map for testing
function createMockMap() {
  const layers = [];
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  for (const layer of style.layers) {
    layers.push({...layer});
  }
  const filters = new Map();
  const sources = new Map();
  // Add 'places' source (created by installPlaces) so installEntityHighlight doesn't throw
  sources.set('places', {type: 'geojson', data: {type: 'FeatureCollection', features: []}});
  layers.push({
    id: 'place-icons-2-open',
    type: 'symbol',
    source: 'places',
    minzoom: 14,
    filter: ['==', ['get', 'band'], '2-open']
  });
  return {
    layers,
    style: {layers},
    sources,
    getLayer(id) {
      return this.layers.find(l => l.id === id);
    },
    getStyle() {
      return {layers: this.layers};
    },
    getSource(id) {
      return this.sources.get(id);
    },
    addImage() {},
    addSource(id, source) {
      this.sources.set(id, source);
    },
    addLayer(layer, beforeId) {
      const index = beforeId ? this.layers.findIndex(l => l.id === beforeId) : this.layers.length;
      if (index >= 0) {
        this.layers.splice(index, 0, layer);
      } else {
        this.layers.push(layer);
      }
      // Store initial filter
      if (layer.filter) filters.set(layer.id, [...layer.filter]);
    },
    removeLayer(id) {
      const index = this.layers.findIndex(l => l.id === id);
      if (index >= 0) this.layers.splice(index, 1);
      filters.delete(id);
    },
    setFilter(layerId, filter) {
      const layer = this.getLayer(layerId);
      if (layer) {
        layer.filter = filter;
        filters.set(layerId, filter ? [...filter] : undefined);
      }
    },
    getFilter(layerId) {
      return filters.get(layerId);
    }
  };
}

function withCanvas(callback) {
  const previous = globalThis.document;
  const context = new Proxy({}, {get: () => () => ({})});
  globalThis.document = {createElement: () => ({getContext: () => context, toDataURL: () => ''})};
  try {
    callback();
  } finally {
    globalThis.document = previous;
  }
}

test('installEntityHighlight adds fixed layers once with match-nothing filter', () => {
  const map = createMockMap();
  installEntityHighlight(map);

  // Check fixed basemap layers plus the single selected-marker ring.
  const layerIds = [
    'entity-highlight-surface-fill',
    'entity-highlight-surface-outline',
    'entity-highlight-green-areas-fill',
    'entity-highlight-green-areas-outline',
    'entity-highlight-buildings-fill',
    'entity-highlight-buildings-outline',
    'entity-highlight-bridges-fill',
    'entity-highlight-bridges-outline',
    'entity-highlight-roads',
    'entity-highlight-selected-marker'
  ];
  for (const id of layerIds) {
    const layer = map.getLayer(id);
    assert.ok(layer, `${id} layer should exist`);
  }

  // All layers should have match-nothing filter initially
  const noneFilter = ['==', ['get', 'entityId'], ''];
  for (const id of layerIds) {
    const filter = map.getFilter(id);
    assert.ok(filter, `${id} should have a filter`);
    // Basemap highlights and the marker ring all start with a match-nothing selection filter.
    assert.equal(filter[0], 'all', `${id} filter should be ['all', ...]`);
    const selectionFilter = filter[2];
    assert.deepEqual(selectionFilter, noneFilter, `${id} should have match-nothing filter`);
  }
});

test('installEntityHighlight show(entityId) calls setFilter with correct entity/riverEntityId filter', () => {
  const map = createMockMap();
  const highlight = installEntityHighlight(map);
  highlight.show('river/danube');

  // Check that setFilter was called with the correct filter on all layers
  const expectedPolyFilter = ['all', polygon, ['any', ['==', ['get', 'entityId'], 'river/danube'], ['==', ['get', 'riverEntityId'], 'river/danube']]];
  const expectedStreetFilter = ['all', line, ['any', ['==', ['get', 'streetEntityId'], 'river/danube'], ['==', ['get', 'entityId'], 'river/danube']]];
  const expectedMarkerFilter = ['all', point, ['in', 'river/danube', ['get', 'newlyActiveIds']]];

  // Original surface and green_areas layers
  assert.deepEqual(map.getFilter('entity-highlight-surface-fill'), expectedPolyFilter, 'surface fill filter');
  assert.deepEqual(map.getFilter('entity-highlight-surface-outline'), expectedPolyFilter, 'surface outline filter');
  assert.deepEqual(map.getFilter('entity-highlight-green-areas-fill'), expectedPolyFilter, 'green areas fill filter');
  assert.deepEqual(map.getFilter('entity-highlight-green-areas-outline'), expectedPolyFilter, 'green areas outline filter');

  // Building layers use the same entity/riverEntityId filter.
  assert.deepEqual(map.getFilter('entity-highlight-buildings-fill'), expectedPolyFilter, 'buildings fill filter');
  assert.deepEqual(map.getFilter('entity-highlight-buildings-outline'), expectedPolyFilter, 'buildings outline filter');
  assert.deepEqual(map.getFilter('entity-highlight-bridges-fill'), expectedPolyFilter, 'bridge fill filter');
  assert.deepEqual(map.getFilter('entity-highlight-bridges-outline'), expectedPolyFilter, 'bridge outline filter');

  assert.deepEqual(map.getFilter('entity-highlight-roads'), expectedStreetFilter, 'roads line filter');
  assert.deepEqual(map.getFilter('entity-highlight-selected-marker'), expectedMarkerFilter, 'places marker filter');
});

test('installEntityHighlight matches a selected entity in a real place marker', () => {
  const map = createMockMap();
  const input = {
    entities: [{
      entityId: 'node/hotel',
      owner: 'places.geojson',
      kind: 'place',
      iconPoint: [19.26, 42.44],
      facts: {tourism: 'hotel'},
      links: {}
    }],
    layers: {label_points: []}
  };
  withCanvas(() => {
    installPlaces(map, input, placesConfig);
    const marker = map.getSource('places').data.features[0];
    const highlight = installEntityHighlight(map);
    highlight.show('node/hotel');
    const filter = featureFilter(map.getFilter('entity-highlight-selected-marker'));
    // The expression evaluator consumes tile-like feature type 1 and the real marker properties.
    assert.equal(filter.filter({}, {type: 1, properties: marker.properties}), true);
    highlight.show('node/unrelated');
    const unrelatedFilter = featureFilter(map.getFilter('entity-highlight-selected-marker'));
    assert.equal(unrelatedFilter.filter({}, {type: 1, properties: marker.properties}), false);
  });
});

test('installEntityHighlight draws one selected marker ring beyond its icon visibility band', () => {
  const map = createMockMap();
  const input = {
    entities: [
      {
        entityId: 'node/hotel',
        owner: 'places.geojson',
        kind: 'place',
        iconPoint: [19.26, 42.44],
        facts: {tourism: 'hotel'},
        links: {}
      },
      {
        entityId: 'node/cafe',
        owner: 'places.geojson',
        kind: 'place',
        iconPoint: [19.26, 42.44],
        facts: {amenity: 'cafe'},
        links: {}
      }
    ],
    layers: {label_points: []}
  };
  withCanvas(() => {
    installPlaces(map, input, placesConfig);
    const highlight = installEntityHighlight(map);
    highlight.show('node/hotel');
  });

  const ringLayers = map.layers.filter(layer => layer.id === 'entity-highlight-selected-marker');
  assert.equal(ringLayers.length, 1, 'one ring layer prevents duplicates across bands');
  const [ringLayer] = ringLayers;
  assert.equal(ringLayer.minzoom, undefined, 'selected marker ring has no icon threshold');
  assert.equal(ringLayer.maxzoom, undefined, 'selected marker ring has no icon upper bound');

  const markerFeatures = map.getSource('places').data.features;
  const ringFilter = featureFilter(ringLayer.filter).filter;
  for (const zoom of [12, 14, 16, 24]) {
    const matchedBands = markerFeatures
      .filter(feature => ringFilter({zoom}, {type: 1, properties: feature.properties}))
      .map(feature => feature.properties.band);
    assert.deepEqual(matchedBands, ['2-3'], `one selected marker band matches at zoom ${zoom}`);
  }
});

test('installEntityHighlight street filter matches linked parts and standalone roads', () => {
  const map = createMockMap();
  const highlight = installEntityHighlight(map);
  highlight.show('way/main-street');
  const filter = featureFilter(map.getFilter('entity-highlight-roads'));
  assert.equal(filter.filter({}, {type: 2, properties: {streetEntityId: 'way/main-street'}}), true);
  assert.equal(filter.filter({}, {type: 2, properties: {entityId: 'way/main-street'}}), true);
  assert.equal(filter.filter({}, {type: 2, properties: {streetEntityId: 'way/other-street'}}), false);
});

test('installEntityHighlight fills and outlines a selected canonical bridge deck', () => {
  const map = createMockMap();
  const highlight = installEntityHighlight(map);
  highlight.show('relation/3085030');

  for (const layerId of ['entity-highlight-bridges-fill', 'entity-highlight-bridges-outline']) {
    const filter = featureFilter(map.getFilter(layerId));
    assert.equal(
      filter.filter({}, {type: 3, properties: {kind: 'bridge', entityId: 'relation/3085030'}}),
      true,
      `${layerId} matches the selected bridge deck`
    );
    assert.equal(
      filter.filter({}, {type: 3, properties: {kind: 'bridge', entityId: 'relation/other'}}),
      false,
      `${layerId} excludes another bridge deck`
    );
  }
});

test('installEntityHighlight clear() restores match-nothing filter', () => {
  const map = createMockMap();
  const highlight = installEntityHighlight(map);
  highlight.show('river/danube');
  highlight.clear();

  const noneFilter = ['==', ['get', 'entityId'], ''];
  const layerIds = [
    'entity-highlight-surface-fill',
    'entity-highlight-surface-outline',
    'entity-highlight-green-areas-fill',
    'entity-highlight-green-areas-outline',
    'entity-highlight-buildings-fill',
    'entity-highlight-buildings-outline',
    'entity-highlight-bridges-fill',
    'entity-highlight-bridges-outline',
    'entity-highlight-roads',
    'entity-highlight-selected-marker'
  ];
  for (const id of layerIds) {
    const filter = map.getFilter(id);
    assert.ok(filter, `${id} should have a filter after clear`);
    const selectionFilter = filter[2];
    assert.deepEqual(selectionFilter, noneFilter, `${id} should have match-nothing filter after clear`);
  }
});

test('installEntityHighlight layers use Highlighted colours from overlay.js', () => {
  const map = createMockMap();
  installEntityHighlight(map);

  const surfaceFill = map.getLayer('entity-highlight-surface-fill');
  const surfaceOutline = map.getLayer('entity-highlight-surface-outline');
  const greenAreasFill = map.getLayer('entity-highlight-green-areas-fill');
  const greenAreasOutline = map.getLayer('entity-highlight-green-areas-outline');
  const buildingsFill = map.getLayer('entity-highlight-buildings-fill');
  const buildingsOutline = map.getLayer('entity-highlight-buildings-outline');
  const bridgesFill = map.getLayer('entity-highlight-bridges-fill');
  const bridgesOutline = map.getLayer('entity-highlight-bridges-outline');
  const placesMarker = map.getLayer('entity-highlight-selected-marker');

  // Check fill paint uses highlighted colors
  assert.equal(surfaceFill.paint['fill-color'], stateColors.highlighted, 'surface fill uses highlighted color');
  assert.equal(surfaceFill.paint['fill-opacity'], statePaints.highlighted.fillOpacity, 'surface fill uses highlighted opacity');
  assert.equal(greenAreasFill.paint['fill-color'], stateColors.highlighted, 'green areas fill uses highlighted color');
  assert.equal(greenAreasFill.paint['fill-opacity'], statePaints.highlighted.fillOpacity, 'green areas fill uses highlighted opacity');
  assert.equal(buildingsFill.paint['fill-color'], stateColors.highlighted, 'buildings fill uses highlighted color');
  assert.equal(buildingsFill.paint['fill-opacity'], statePaints.highlighted.fillOpacity, 'buildings fill uses highlighted opacity');

  // Check line paint uses highlighted colors
  assert.equal(surfaceOutline.paint['line-color'], stateColors.highlighted, 'surface outline uses highlighted color');
  assert.equal(surfaceOutline.paint['line-width'], statePaints.highlighted.lineWidth, 'surface outline uses highlighted width');
  assert.equal(greenAreasOutline.paint['line-color'], stateColors.highlighted, 'green areas outline uses highlighted color');
  assert.equal(greenAreasOutline.paint['line-width'], statePaints.highlighted.lineWidth, 'green areas outline uses highlighted width');
  assert.equal(buildingsOutline.paint['line-color'], stateColors.highlighted, 'buildings outline uses highlighted color');
  assert.equal(buildingsOutline.paint['line-width'], statePaints.highlighted.lineWidth, 'buildings outline uses highlighted width');
  assert.equal(bridgesFill.paint['fill-color'], stateColors.highlighted, 'bridge fill uses highlighted color');
  assert.equal(bridgesFill.paint['fill-opacity'], statePaints.highlighted.fillOpacity, 'bridge fill uses highlighted opacity');
  assert.equal(bridgesOutline.paint['line-color'], stateColors.highlighted, 'bridge outline uses highlighted color');
  assert.equal(bridgesOutline.paint['line-width'], statePaints.highlighted.lineWidth, 'bridge outline uses highlighted width');

  // The transparent centre leaves the icon visible inside a larger highlighted ring.
  assert.equal(placesMarker.paint['circle-color'], statePaints.highlighted.pointColor, 'places marker uses highlighted fill color');
  assert.equal(placesMarker.paint['circle-opacity'], 0, 'places marker ring keeps the icon visible');
  assert.equal(placesMarker.paint['circle-stroke-color'], statePaints.highlighted.pointStrokeColor, 'places marker uses highlighted stroke color');
  assert.equal(placesMarker.paint['circle-stroke-width'], statePaints.highlighted.pointStrokeWidth, 'places marker uses highlighted stroke width');
  assert.ok(placesMarker.paint['circle-radius'] > 11, 'places marker ring is larger than the 22px icon');
});

test('installEntityHighlight layers pass the MapLibre style specification', () => {
  const map = createMockMap();
  const existingLayerIds = new Set(map.layers.map(layer => layer.id));
  installEntityHighlight(map);
  const highlightLayers = map.layers.filter(layer => !existingLayerIds.has(layer.id));
  const markerLayer = highlightLayers.find(layer => layer.id === 'entity-highlight-selected-marker');
  assert.equal(Object.hasOwn(markerLayer, 'source-layer'), false);
  const errors = validateStyleMin({
    version: 8,
    sources: {
      basemap: {type: 'vector', tiles: ['https://tiles.example.test/{z}/{x}/{y}.pbf']},
      places: {type: 'geojson', data: {type: 'FeatureCollection', features: []}}
    },
    layers: highlightLayers
  });
  assert.deepEqual(errors, []);
});

test('installEntityHighlight keeps basemap highlights below labels and marker rings above icons', () => {
  const map = createMockMap();
  installEntityHighlight(map);

  const style = map.getStyle();
  const layerIds = [
    'entity-highlight-surface-fill',
    'entity-highlight-surface-outline',
    'entity-highlight-green-areas-fill',
    'entity-highlight-green-areas-outline',
    'entity-highlight-buildings-fill',
    'entity-highlight-buildings-outline',
    'entity-highlight-bridges-fill',
    'entity-highlight-bridges-outline',
    'entity-highlight-roads',
    'entity-highlight-selected-marker'
  ];

  for (const id of layerIds) {
    const layer = map.getLayer(id);
    const expectedGroup = id === 'entity-highlight-selected-marker' ? 'selected-markers' : 'entity-highlight';
    assert.equal(layer.metadata[drawingGroupKey], expectedGroup, `${id} should be in the expected drawing group`);
  }

  // entity-highlight group should be before labels group
  const entityHighlightIndex = style.layers.findIndex(l => l.metadata?.[drawingGroupKey] === 'entity-highlight');
  const labelsIndex = style.layers.findIndex(l => l.metadata?.[drawingGroupKey] === 'labels');
  assert.ok(entityHighlightIndex >= 0, 'entity-highlight group should exist');
  assert.ok(labelsIndex >= 0, 'labels group should exist');
  assert.ok(entityHighlightIndex < labelsIndex, 'entity-highlight should be before labels');
  const markerRingIndex = style.layers.findIndex(l => l.metadata?.[drawingGroupKey] === 'selected-markers');
  const markerIconIndex = style.layers.findIndex(l => l.id === 'place-icons-2-open');
  assert.ok(markerRingIndex > markerIconIndex, 'marker ring should be above its icon');
});

test('installEntityHighlight show with same entityId does not call setFilter again', () => {
  const map = createMockMap();
  const highlight = installEntityHighlight(map);
  highlight.show('river/danube');

  // Count setFilter calls by tracking filter changes
  let filterChangeCount = 0;
  const originalSetFilter = map.setFilter.bind(map);
  map.setFilter = (id, filter) => {
    filterChangeCount++;
    originalSetFilter(id, filter);
  };

  highlight.show('river/danube');
  assert.equal(filterChangeCount, 0, 'show with same entityId should not call setFilter');
});

test('installEntityHighlight throws clear error when places source is missing', () => {
  // Create a mock map without the 'places' source
  const layers = [];
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  for (const layer of style.layers) {
    layers.push({...layer});
  }
  const filters = new Map();
  const sources = new Map(); // No 'places' source
  const map = {
    layers,
    style: {layers},
    sources,
    getLayer(id) {
      return this.layers.find(l => l.id === id);
    },
    getStyle() {
      return {layers: this.layers};
    },
    getSource(id) {
      return this.sources.get(id);
    },
    addLayer(layer, beforeId) {
      const index = beforeId ? this.layers.findIndex(l => l.id === beforeId) : this.layers.length;
      if (index >= 0) {
        this.layers.splice(index, 0, layer);
      } else {
        this.layers.push(layer);
      }
      if (layer.filter) filters.set(layer.id, [...layer.filter]);
    },
    removeLayer(id) {
      const index = this.layers.findIndex(l => l.id === id);
      if (index >= 0) this.layers.splice(index, 1);
      filters.delete(id);
    },
    setFilter(layerId, filter) {
      const layer = this.getLayer(layerId);
      if (layer) {
        layer.filter = filter;
        filters.set(layerId, filter ? [...filter] : undefined);
      }
    },
    getFilter(layerId) {
      return filters.get(layerId);
    }
  };
  assert.throws(
    () => installEntityHighlight(map),
    /installEntityHighlight: required source 'places' not found. Call installPlaces\(map, \.\.\.\) first\./
  );
});
