// The working map must show edits as the next release will. So these tests make that release from the same edits, with the
// pinned tools of map-data, and compare it with what the working map draws.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {installPlaces, mapStyle, parseVisibilityConfig} from '@ivanov-gv/map-core';
import {sourceLayerOf} from '../src/data-client/tile-features.js';
import {createWorkingMap} from '../src/map-tools/working-map.js';
import {transitFile} from '../src/source-data/source-records.js';
import {at, fixtureBundle} from './e2e/fixture-city.mjs';
import {pinnedDataRoot} from './pinned-data.mjs';
import {pinnedRules} from './pinned-rules.mjs';
import {areaOf, citySession, entryOf, pointAt, sourceFeature} from './session-support.mjs';

const pinnedTool = filename => import(pathToFileURL(path.join(pinnedDataRoot, 'tools', filename)).href);
const {CANONICAL_TILE_PROPERTY_FIELDS: tileFields, projectCanonicalTileLayers} = await pinnedTool('canonical-tile-layers.mjs');
const {compileCanonicalAppData} = await pinnedTool('canonical-app-data.mjs');

const buildings = 'buildings.geojson';
const places = 'places.geojson';
const roads = 'roads.geojson';
const greenAreas = 'green-areas.geojson';
const surface = 'surface.geojson';
const coreLayers = mapStyle('pmtiles://fixture', 'https://example.org/').layers;
// Every place shows from the first zoom of its level: an ordinary one from 14, and a hotel from 16.
const visibilityConfig = parseVisibilityConfig(
  {version: 1, levels: [{level: 1, minZoom: 10}, {level: 2, minZoom: 14}, {level: 3, minZoom: 16}]},
  {fallbackLevel: 2, kinds: {hotel: 3}}
);

// Keeps the style as MapLibre does. That is all that map-core and the working map ask of a map here.
function styleMap() {
  const layers = coreLayers.map(layer => ({...layer}));
  const sources = new Map();
  const layerIndex = id => layers.findIndex(layer => layer.id === id);
  return {
    addImage() {},
    addSource: (id, {data}) => sources.set(id, data),
    getSource: id => ({setData: data => sources.set(id, data)}),
    addLayer: (layer, nextId) => layers.splice(nextId ? layerIndex(nextId) : layers.length, 0, layer),
    getLayer: id => layers[layerIndex(id)],
    getStyle: () => ({layers: [...layers]}),
    setFilter: (id, filter) => (layers[layerIndex(id)] = {...layers[layerIndex(id)], filter}),
    dataOf: id => sources.get(id).features
  };
}

// map-core draws its icons on a canvas, which Node has none of. What they look like does not matter here.
function withCanvas(run) {
  const context = new Proxy({}, {get: () => () => ({data: []}), set: () => true});
  globalThis.document = {createElement: () => ({getContext: () => context, toDataURL: () => ''})};
  try {
    return run();
  } finally {
    delete globalThis.document;
  }
}

const releasedPlacesOn = (map, documents) =>
  withCanvas(() => installPlaces(map, compileCanonicalAppData(documents), visibilityConfig).directory);

// The source files as they would be after an import of every edit.
function documentsOf(session) {
  const {files} = fixtureBundle();
  return new Map(
    [...files].map(([filename, text]) => {
      const document = JSON.parse(text);
      if (filename === transitFile) return [filename, document];
      return [filename, {...document, features: session.workingEntries(filename).map(({feature}) => feature)}];
    })
  );
}

function openCity() {
  const {session} = citySession();
  const map = styleMap();
  const releasedPlaces = releasedPlacesOn(map, documentsOf(session));
  const workingMap = createWorkingMap({map, releasedPlaces, visibilityConfig});
  return {session, map, workingMap};
}

const byIdentity = (first, second) => (first.properties.entityId < second.properties.entityId ? -1 : 1);

// The objects that a released layer hides now.
function hiddenIn(map, layerId) {
  const {filter} = map.getLayer(layerId);
  const released = coreLayers.find(({id}) => id === layerId).filter;
  if (filter === released) return [];
  const [, kept, [operator, property, entityIds, ...outputs]] = filter;
  assert.deepEqual([kept, operator, property, outputs], [released, 'match', ['get', 'entityId'], [false, true]]);
  return entityIds;
}

const isTileFact = (sourceLayer, [name, value]) => value !== undefined && tileFields[sourceLayer].includes(name);

// An edited object with the facts that a tile would hold of it.
const asInTile = ({properties: {sourceLayer, ...facts}, ...feature}) => ({
  ...feature,
  properties: Object.fromEntries(Object.entries(facts).filter(fact => isTileFact(sourceLayer, fact)))
});

// What is on the map of one source layer: the released tiles without what is hidden, and the edited objects.
function drawnOn(map, sourceLayer, releasedTiles) {
  const layer = coreLayers.find(candidate => candidate['source-layer'] === sourceLayer);
  const hidden = hiddenIn(map, layer.id);
  const kept = releasedTiles.get(sourceLayer).features.filter(({properties}) => !hidden.includes(properties.entityId));
  const isOnLayer = ({properties}) => properties.sourceLayer === sourceLayer;
  return [...kept, ...map.dataOf('editor-working').filter(isOnLayer).map(asInTile)].sort(byIdentity);
}

const drawnSourceLayers = [...new Set(coreLayers.map(layer => layer['source-layer']).filter(Boolean))];

const placeLayerIds = map => map.getStyle().layers.filter(({source}) => source === 'places').map(({id}) => id);

// A layer that is neither map-core's nor a copy of one would be a look of the Editor's own (ADR 0051).
function assertOnlyCoreLayers(map, nextMap) {
  const releasedMap = styleMap();
  releasedPlacesOn(releasedMap, documentsOf(citySession().session));
  const coreIds = [releasedMap, nextMap].flatMap(coreMap => coreMap.getStyle().layers.map(({id}) => id));
  const copiedIds = coreIds.map(id => `editor-working-${id}`);
  const ownLayers = map.getStyle().layers.filter(({id}) => ![...coreIds, ...copiedIds].includes(id));
  assert.deepEqual(ownLayers, []);
}

function assertDrawnAsReleased({session, map}) {
  const releasedTiles = projectCanonicalTileLayers(documentsOf(citySession().session));
  const documents = documentsOf(session);
  const nextTiles = projectCanonicalTileLayers(documents);
  for (const sourceLayer of drawnSourceLayers) {
    const expected = nextTiles.get(sourceLayer).features.toSorted(byIdentity);
    assert.deepEqual(drawnOn(map, sourceLayer, releasedTiles), expected, sourceLayer);
  }
  const nextMap = styleMap();
  releasedPlacesOn(nextMap, documents);
  assert.deepEqual(map.dataOf('places'), nextMap.dataOf('places'));
  // Every marker needs a layer that draws it. Layers of earlier edits can be left, without markers.
  const nextLayers = placeLayerIds(nextMap);
  assert.deepEqual(placeLayerIds(map).filter(id => nextLayers.includes(id)), nextLayers);
  assertOnlyCoreLayers(map, nextMap);
}

function change(session, filename, entityId, {geometry, ...facts}) {
  const {key, feature} = entryOf(session, filename, entityId);
  const properties = {...feature.properties, ...facts};
  session.recordEdit(filename, key, {...feature, geometry: geometry ?? feature.geometry, properties});
}

const mainStreet = 'local:00000000-0000-4000-8000-000000000001';

// One edit of each kind that a release treats in its own way.
const edits = {
  'a moved symbol of a hotel': session => change(session, buildings, 'way/3', {iconPoint: at(-1.5, -1.5)}),
  'a reshaped building with its number': session =>
    change(session, buildings, 'way/1', {
      geometry: areaOf(at(-3, 1), at(0, 1), at(0, 3), at(-3, 3)),
      labelPoint: at(-1, 2),
      'addr:housenumber': '16'
    }),
  'a named park, whose name follows a line': session =>
    change(session, greenAreas, 'way/50', {name: 'New park', labelLine: [at(3, -3), at(5, -3)]}),
  'a renamed street, which names its roads': session => change(session, roads, mainStreet, {name: 'New street'}),
  'a deleted cafe': session => session.recordEdit(places, entryOf(session, places, 'node/20').key, null),
  'a place that is none any more': session => change(session, buildings, 'way/3', {tourism: undefined, iconPoint: undefined}),
  'a new place beside others': session =>
    session.recordEdit(places, 'local:new', sourceFeature('local:new', {kind: 'place', amenity: 'bar'}, pointAt(at(1, 1)))),
  'a new place at the spot of a hotel, which shows from another zoom': session =>
    session.recordEdit(places, 'local:new', sourceFeature('local:new', {kind: 'place', amenity: 'bar'}, pointAt(at(-2, -2)))),
  'a new place stored in two parts': session => {
    const facts = {kind: 'lake', tourism: 'viewpoint', name: 'Twin lakes', iconPoint: at(-8, -8)};
    const partAt = (entityPart, corner) =>
      sourceFeature('local:lakes', {...facts, entityPart}, areaOf(corner, at(-9, -7), at(-7, -7)));
    session.recordEdit(surface, 'local:lakes#0', partAt(0, at(-8, -9)));
    session.recordEdit(surface, 'local:lakes#1', partAt(1, at(-8, -6)));
  }
};

for (const [name, edit] of Object.entries(edits)) {
  test(`the map shows ${name} as the next release will`, () => {
    const city = openCity();
    edit(city.session);
    city.workingMap.show(city.session);
    assertDrawnAsReleased(city);
  });
}

test('undo brings the released map back', () => {
  const {session, map, workingMap} = openCity();
  const releasedMarkers = map.dataOf('places');
  edits['a moved symbol of a hotel'](session);
  workingMap.show(session);
  assert.notDeepEqual(map.dataOf('places'), releasedMarkers);

  session.undo(buildings);
  workingMap.show(session);
  assert.deepEqual(map.dataOf('places'), releasedMarkers);
  assert.deepEqual(map.dataOf('editor-working'), []);
  assert.deepEqual(hiddenIn(map, 'buildings'), []);
});

// Bug: a copy that looked different, or lay elsewhere, would show an edit in a way that no release does.
test('an edited object is drawn with the look of map-core, right above the released objects of its kind', () => {
  const {map} = openCity();
  const {layers} = map.getStyle();
  for (const {'source-layer': sourceLayer, ...released} of coreLayers.filter(layer => layer['source-layer'])) {
    const copy = layers[layers.findIndex(({id}) => id === released.id) + 1];
    assert.deepEqual(copy, {
      ...released,
      id: `editor-working-${released.id}`,
      source: 'editor-working',
      metadata: {...released.metadata, sourceLayer},
      filter: ['all', released.filter, ['==', ['get', 'sourceLayer'], sourceLayer]]
    });
  }
});

// The facts that a filter or a look depends on.
function factsReadBy(expression) {
  if (expression === null || typeof expression !== 'object') return [];
  if (!Array.isArray(expression)) return Object.values(expression).flatMap(factsReadBy);
  const [operator, name] = expression;
  return ['get', 'has'].includes(operator) && typeof name === 'string' ? [name] : expression.flatMap(factsReadBy);
}

// The files with objects on a source layer: its own, or any file for a layer of labels.
function rulesOn(sourceLayer) {
  const rulesByFile = Object.entries(pinnedRules.layers);
  const own = rulesByFile.filter(([filename]) => sourceLayerOf(filename) === sourceLayer);
  return (own.length > 0 ? own : rulesByFile).map(([, rules]) => rules);
}

// Bug: the working map keeps every fact of an edited object. A look that read one that the tiles leave out would show it
// here and not after the release.
test('map-core reads no fact of a source object that the tiles leave out', () => {
  for (const {id, 'source-layer': sourceLayer, filter, paint = {}, layout = {}} of coreLayers) {
    if (!sourceLayer) continue;
    const leftOut = [filter, paint, layout].flatMap(factsReadBy).filter(name => !tileFields[sourceLayer].includes(name));
    const canBeStated = name => rulesOn(sourceLayer).some(({properties = {}}) => Object.hasOwn(properties, name));
    assert.deepEqual(leftOut.filter(canBeStated), [], id);
  }
});
