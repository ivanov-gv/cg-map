import test from 'node:test';
import assert from 'node:assert/strict';
import {isPropertyRequired, propertyValueProblem} from '../src/layers/shared/layer-rules.js';
import {collectionOf, featureOfSourceObject, kindOf, sourceObjectOf} from '../src/source-data/source-records.js';
import {pinnedRules} from './pinned-rules.mjs';

const accepts = (rule, ...values) => {
  for (const value of values) assert.equal(propertyValueProblem('value', value, rule), null, JSON.stringify(value));
};
const refuses = (rule, ...values) => {
  for (const value of values) assert.notEqual(propertyValueProblem('value', value, rule), null, JSON.stringify(value));
};
const propertyRule = (filename, name) => pinnedRules.layers[filename].properties[name];

test('whole numbers, yes or no and lists are judged by their rule', () => {
  accepts({type: 'integer', minimum: 0, maximum: 40, multipleOf: 20}, 0, 20, 40);
  refuses({type: 'integer', minimum: 0, maximum: 40, multipleOf: 20}, 10, 60, '20', 1.5);
  accepts({type: 'boolean'}, true, false);
  refuses({type: 'boolean'}, 'true');
  accepts({type: 'list', maxLength: 4}, ['1', '2']);
  refuses({type: 'list', maxLength: 4}, '1', [1], ['12345']);
});

test('a contour height is on the 20 m step, and a summit is no higher than the highest allowed', () => {
  accepts(propertyRule('relief.geojson', 'elevation'), 0, 60, 2600);
  refuses(propertyRule('relief.geojson', 'elevation'), 70, -20, '60', 2620);
  accepts(propertyRule('relief.geojson', 'ele'), 92, 1521.5);
  refuses(propertyRule('relief.geojson', 'ele'), 9000, '92');
});

test('a junction or road is named by its OpenStreetMap ID or by the ID the editor gave it', () => {
  const localId = 'local:33333333-3333-4333-8333-333333333333';
  const startNode = propertyRule('roads.geojson', 'startNode');
  accepts(startNode, 'node/12', localId);
  refuses(startNode, 12, '12', 'local:road');
  const viaNodes = propertyRule('roads.geojson', 'viaNodes');
  accepts(viaNodes, ['node/12', localId]);
  refuses(viaNodes, 'node/12', [12], ['12']);
});

test('a position is a place on the map, and a route needs two stops besides its turn points', () => {
  accepts(propertyRule('buildings.geojson', 'labelPoint'), [19.25, 42.44]);
  refuses(propertyRule('buildings.geojson', 'labelPoint'), [19.25], ['19', '42'], '19,42', [200, 42]);
  const {stops} = pinnedRules.layers['transit-routes.json'].records.variant.properties;
  const turn = {turn: [19.25, 42.44]};
  accepts(stops, ['epodgorica:1', turn, 'epodgorica:2']);
  refuses(stops, ['epodgorica:1', turn], ['epodgorica:1', {turn: [19]}, 'epodgorica:2'], ['epodgorica:1', '']);
});

test('a fact is required always, for some kinds, or only of a new object', () => {
  const place = {properties: {kind: 'place'}};
  assert.equal(isPropertyRequired({required: true}, place), true);
  assert.equal(isPropertyRequired({requiredForKinds: ['place']}, place), true);
  assert.equal(isPropertyRequired({requiredForKinds: ['stop']}, place), false);
  assert.equal(isPropertyRequired({requiredOnAdd: true}, place, true), true);
  assert.equal(isPropertyRequired({requiredOnAdd: true}, place, false), false);
});

test('transit records are read as objects of their list and written back as they were', () => {
  const line = {entityId: 'relation/600', number: '6'};
  const variant = {entityId: 'relation/603', stops: ['a', 'b']};
  const {features} = collectionOf('transit-routes.json', {lines: [line], directions: [], variants: [variant]});
  assert.deepEqual(features.map(kindOf), ['line', 'variant']);
  assert.equal(features[0].geometry, null);
  assert.equal(sourceObjectOf(features[1]), variant);
  assert.deepEqual(featureOfSourceObject('transit-routes.json', line, 'line'), features[0]);
  assert.deepEqual(collectionOf('transit-routes.json', {}).features, []);
});

test('other files are read as they are', () => {
  const collection = {type: 'FeatureCollection', features: []};
  assert.equal(collectionOf('roads.geojson', collection), collection);
  const feature = {type: 'Feature', properties: {kind: 'road'}, geometry: null};
  assert.equal(sourceObjectOf(feature), feature);
  assert.equal(featureOfSourceObject('roads.geojson', feature), feature);
});
