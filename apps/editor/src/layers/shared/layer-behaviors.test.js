import test from 'node:test';
import assert from 'node:assert/strict';
import {behaviorOf, createBehaviorContext, drawChoicesOf, registerBehaviors} from './layer-behaviors.js';
import {editorLayers} from './editor-layers.js';
import {objectTypeOf} from './object-types.js';
import {propertyValueProblem} from './layer-rules.js';
import {pinnedRules} from '../../../tests/pinned-rules.mjs';
import {behaviorContextOf, pointAt, sessionWith, sourceFeature} from '../../../tests/session-support.mjs';

const here = pointAt([19.26, 42.44]);
const cafe = sourceFeature('node/1', {kind: 'place', amenity: 'cafe'}, here);
const stop = sourceFeature('epodgorica:1', {kind: 'place', highway: 'bus_stop'}, here);

test('a behavior context finds an object by its stable identity, whatever its place in the file', () => {
  const session = sessionWith({'places.geojson': [cafe, stop]});
  const context = behaviorContextOf(session);
  assert.equal(context.findEntity('places.geojson', 'epodgorica:1').key, '1');
  assert.equal(context.findEntity('places.geojson', '1'), undefined, 'a position is not an identity');
  session.recordEdit('places.geojson', 'local:new', sourceFeature('local:new', {kind: 'place', shop: 'books'}, here));
  assert.equal(context.findEntity('places.geojson', 'local:new').key, 'local:new');
});

test('a behavior context gives the objects of one type out of a file that holds several', () => {
  const context = behaviorContextOf(sessionWith({'places.geojson': [cafe, stop]}));
  const idsOf = type => context.entriesOfType(type).map(({feature}) => feature.properties.entityId);
  assert.deepEqual(idsOf('place'), ['node/1']);
  assert.deepEqual(idsOf('stop'), ['epodgorica:1']);
});

test('a behavior context passes the host state to its hooks', () => {
  let shownLevel = null;
  const context = createBehaviorContext({
    session: {name: 'session'},
    rules: {name: 'rules'},
    layer: {id: 'roads'},
    isPhone: () => false,
    entriesOf: () => [],
    shownLevel: () => shownLevel,
    select: entry => entry.key
  });
  assert.equal(context.session.name, 'session');
  assert.equal(context.rules.name, 'rules');
  assert.equal(context.layer.id, 'roads');
  assert.equal(context.isPhone(), false);
  assert.equal(context.shownLevel(), null);
  shownLevel = -1;
  assert.equal(context.shownLevel(), -1, 'the context reads the level when asked, not when it was made');
  assert.equal(context.select({key: 'way/1'}), 'way/1');
});

test('an object behaves as its type does, and differently only on the layer that says so', () => {
  registerBehaviors({place: {title: () => 'A place'}});
  registerBehaviors({place: {title: () => 'An address of a place'}}, 'addresses');
  assert.equal(behaviorOf('places.geojson', cafe).title(cafe), 'A place');
  assert.equal(behaviorOf('places.geojson', cafe, 'addresses').title(cafe), 'An address of a place');
  assert.equal(behaviorOf('places.geojson', cafe, 'places').title(cafe), 'A place');
  assert.equal(behaviorOf('places.geojson', stop).title(stop), 'Unnamed', 'a stop in the same file is another type');
});

const allChoices = editorLayers.flatMap(layer => drawChoicesOf(layer).map(choice => ({layer, ...choice})));

test('everything a layer offers to draw is of a type of that layer and has facts that the rules allow', () => {
  for (const {layer, label, type, filename, shape, recordKind, properties} of allChoices) {
    const fileRule = pinnedRules.layers[filename];
    const record = fileRule.records?.[recordKind];
    const propertyRules = record?.properties ?? fileRule.properties;
    assert.ok(layer.types.includes(type), `${label} belongs to ${layer.id}`);
    assert.ok((record ?? fileRule).operations.includes('add'), `${label} can be added`);
    assert.ok(record || fileRule.geometries.includes(shape), `${label} may have the shape ${shape}`);
    for (const [name, value] of Object.entries(properties)) {
      assert.equal(propertyValueProblem(name, value, propertyRules[name]), null, `${label} ${name}`);
    }
    const drawn = {type: 'Feature', recordKind, properties, geometry: shape === 'None' ? null : {type: shape}};
    assert.equal(objectTypeOf(filename, drawn), type, `${label} makes a ${type}`);
  }
});

test('a new stop is a place, stored once with the other places', () => {
  const [choice] = allChoices.filter(({layer}) => layer.id === 'stops');
  assert.equal(choice.filename, 'places.geojson');
  assert.deepEqual(choice.properties, {kind: 'place', highway: 'bus_stop'});
});

test('railways offer their stations, tracks and platforms', () => {
  const labels = allChoices.filter(({layer}) => layer.id === 'railways').map(({label}) => label);
  assert.deepEqual(labels, ['Add station', 'Add halt', 'Draw rail', 'Draw disused rail', 'Draw platform']);
});
