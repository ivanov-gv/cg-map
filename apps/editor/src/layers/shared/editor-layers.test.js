import test from 'node:test';
import assert from 'node:assert/strict';
import {canLayerChange, contextEntries, editorLayers, layerEntries, layerFiles, layerIdOfObject} from './editor-layers.js';
import {fileOfType, objectTypeOf} from './object-types.js';
import {objectLabel, objectName, typeLabel} from './object-names.js';
import {layerLockReason, objectRule} from './layer-rules.js';
import {sourceFiles} from '../../source-data/source-bundle.js';
import {behaviorContextOf, citySession, entryOf} from '../../../tests/session-support.mjs';
import {pinnedRules} from '../../../tests/pinned-rules.mjs';

const layerOf = id => editorLayers.find(layer => layer.id === id);
const {session} = citySession();
const entriesOf = filename => session.workingEntries(filename);
const allEntries = sourceFiles.flatMap(entriesOf);
const typeOf = ({filename, feature}) => objectTypeOf(filename, feature);
const idsOf = entries => entries.map(({feature}) => feature.properties.entityId);

test('the layers are the tasks of the wiki, in its order', () => {
  assert.deepEqual(editorLayers.map(({group, name}) => `${group}: ${name}`), [
    'Map: Buildings',
    'Map: Addresses',
    'Map: Places & points',
    'Map: Roads & paths',
    'Map: Parks & green',
    'Map: Water',
    'Map: Relief',
    'Map: Settlements & borders',
    'Transport: Stops',
    'Transport: Routes',
    'Transport: Railways'
  ]);
});

test('every source file is edited on some layer, and every object of the city has a type of its file', () => {
  const editedFiles = new Set(editorLayers.flatMap(layerFiles));
  assert.deepEqual([...editedFiles].sort(), [...sourceFiles].sort());
  for (const entry of allEntries) assert.equal(fileOfType(typeOf(entry)), entry.filename, typeOf(entry));
});

test('a layer offers everything of its types and nothing else', () => {
  for (const layer of editorLayers) {
    const offered = new Set(layerEntries(layer, entriesOf));
    for (const entry of allEntries) {
      const isOffered = layer.types.includes(typeOf(entry)) && (layer.isShown?.(entry.feature) ?? true);
      assert.equal(offered.has(entry), isOffered, `${typeOf(entry)} on ${layer.name}`);
    }
  }
});

test('stops and places share a file and not a layer', () => {
  const places = idsOf(layerEntries(layerOf('places'), entriesOf));
  assert.deepEqual(places.toSorted(), ['node/20', 'way/3'], 'a hotel that is a whole building is a place, a house is none');
  assert.deepEqual(idsOf(layerEntries(layerOf('stops'), entriesOf)), ['epodgorica:1', 'epodgorica:2', 'epodgorica:3']);
});

test('addresses are the objects with a house number', () => {
  assert.deepEqual(idsOf(layerEntries(layerOf('addresses'), entriesOf)), ['way/1', 'node/11']);
});

test('a phone offers towns and no borders', () => {
  const settlements = layerOf('settlements');
  assert.deepEqual(idsOf(layerEntries(settlements, entriesOf, true)), ['node/80']);
  assert.ok(layerEntries(settlements, entriesOf).length > 1);
});

test('a line is picked from its stops, which it shows and does not offer', () => {
  const routes = layerOf('routes');
  assert.deepEqual(idsOf(layerEntries(routes, entriesOf)), ['relation/600']);
  assert.equal(contextEntries(routes, entriesOf).length, 3);
  assert.deepEqual(contextEntries(layerOf('places'), entriesOf), []);
});

test('an edit may change what belongs to an object, and nothing further away', () => {
  const lineVariant = entryOf(session, 'transit-routes.json', 'relation/603');
  assert.equal(canLayerChange(layerOf('stops'), lineVariant.filename, lineVariant.feature), true);
  const road = entryOf(session, 'roads.geojson', 'way/30');
  assert.equal(canLayerChange(layerOf('roads'), road.filename, road.feature), true);
  for (const id of ['buildings', 'places', 'water', 'railways']) {
    assert.equal(canLayerChange(layerOf(id), road.filename, road.feature), false, id);
  }
});

test('an edit from elsewhere joins the history of the layer that edits its object', () => {
  const layerIdOf = (filename, entityId) => layerIdOfObject(filename, entryOf(session, filename, entityId).feature);
  assert.equal(layerIdOf('places.geojson', 'epodgorica:1'), 'stops');
  assert.equal(layerIdOf('places.geojson', 'node/20'), 'places');
  assert.equal(layerIdOf('transit-routes.json', 'relation/603'), 'stops');
  assert.equal(layerIdOf('surface.geojson', 'derived:land'), 'water');
  assert.equal(layerIdOf('bridges.geojson', 'way/33'), 'roads');
});

test('no type of a layer is locked by the rules of its file', () => {
  for (const entry of allEntries) {
    const fileRule = pinnedRules.layers[entry.filename];
    assert.equal(layerLockReason(objectRule(fileRule, entry.feature)), null, typeOf(entry));
  }
});

test('an object is named by what it is, by its name and by its stable identity', () => {
  const bridge = entryOf(session, 'bridges.geojson', 'way/33');
  assert.equal(objectName(bridge.feature, bridge.filename), 'Main street bridge');
  assert.equal(objectLabel(bridge), 'Main street bridge · Bridge · way/33');
  const unnamedRail = entryOf(session, 'railways.geojson', 'way/35');
  assert.equal(objectLabel(unnamedRail), 'Unnamed · Railway · way/35');
  const contour = entryOf(session, 'relief.geojson', 'derived:contour-40');
  assert.equal(objectLabel(contour), '40 m · Contour line · derived:contour-40');
  const line = entryOf(session, 'transit-routes.json', 'relation/600');
  assert.equal(objectLabel(line), 'Line 6 · West - Middle', 'where it goes tells it from other lines');
  const {feature} = line;
  const repeating = {...line, feature: {...feature, properties: {...feature.properties, name: 'L6 West - Middle'}}};
  assert.equal(objectLabel(repeating), 'Line 6 · West - Middle');
  for (const entry of allEntries) assert.notEqual(typeLabel(typeOf(entry)), typeOf(entry), typeOf(entry));
});

test('a road is named by its street, which is stored once for all its roads', () => {
  const road = allEntries.find(entry => typeOf(entry) === 'road' && entry.feature.properties.streetEntityId);
  const street = entryOf(session, 'roads.geojson', road.feature.properties.streetEntityId);
  assert.equal(objectName(road.feature, road.filename, behaviorContextOf(session)), street.feature.properties.name);
});
