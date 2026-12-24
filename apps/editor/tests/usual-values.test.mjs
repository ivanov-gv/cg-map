import test from 'node:test';
import assert from 'node:assert/strict';
import {valueLabel} from '../src/inspector/field-catalog.js';
import {formControls} from '../src/inspector/form-controls.js';
import {hasClosedList, isFormField, propertiesFromForm} from '../src/inspector/property-form.js';
import {byFrequency, hasUsualValues, isTyped, lineColours, usualValuesOf} from '../src/inspector/usual-values.js';
import {pinnedRules} from './pinned-rules.mjs';
import {behaviorContextOf, citySession, pointAt, sessionWith, sourceFeature} from './session-support.mjs';

// The controls that every form has.
const ownControls = Object.keys(formControls({feature: {geometry: pointAt([19.25, 42.44])}, context: null}));
// The ends of a road follow from the lines it meets on the map.
const foundByTheMap = {'roads.geojson': ['startNode', 'endNode']};

// The rules of every object of a file: one set for all its features, or one for each list of records.
const propertyRuleSets = ({properties, records}) =>
  records ? Object.values(records).map(record => record.properties) : [properties];
const allPropertyRules = Object.entries(pinnedRules.layers).flatMap(([filename, fileRule]) =>
  propertyRuleSets(fileRule).flatMap(propertyRules =>
    Object.entries(propertyRules).map(([name, rule]) => ({filename, name, rule}))
  )
);

test('every property that can be filled in has a list, a control of its own, or a reason to be typed', () => {
  const undecided = allPropertyRules
    .filter(({rule}) => isFormField(rule) && !hasClosedList(rule))
    .filter(({filename, name}) => !hasUsualValues(filename, name) && !isTyped(filename, name))
    .filter(({filename, name}) => !ownControls.includes(name) && !foundByTheMap[filename]?.includes(name))
    .map(({filename, name}) => `${filename} ${name}`);
  assert.deepEqual(undecided, []);
});

test('a link to another object is chosen with a control and never typed', () => {
  const street = pinnedRules.layers['places.geojson'].properties['addr:streetEntityId'];
  assert.equal(isFormField(street), false);
  assert.equal(isFormField(street, true), true);
});

test('a track gauge and a railway number are typed, like other measured values and numbers', () => {
  assert.ok(isTyped('railways.geojson', 'gauge'));
  assert.ok(isTyped('railways.geojson', 'ref'));
});

test('a whole number with few possible values is picked', () => {
  const {elevation, ele} = pinnedRules.layers['relief.geojson'].properties;
  assert.ok(hasClosedList(elevation));
  assert.ok(hasClosedList(pinnedRules.layers['buildings.geojson'].properties.visibilityOverride));
  assert.ok(!hasClosedList(ele));
});

test('a road is offered the numbers that roads have, and its name comes from its street', () => {
  const road = (entityId, ref) => sourceFeature(entityId, {kind: 'primary', ref});
  const session = sessionWith({'roads.geojson': [road('way/1', 'M-1'), road('way/2', 'M-2'), road('way/3', 'M-2')]});
  const values = usualValuesOf('roads.geojson', ['name', 'ref'], behaviorContextOf(session));
  assert.deepEqual(values, {ref: ['M-2', 'M-1']});
});

test("an entrance's number is typed, not offered from the numbers other entrances use", () => {
  const context = behaviorContextOf(citySession().session);
  assert.equal(usualValuesOf('buildings.geojson', ['ref'], context).ref, undefined);
  const {properties} = pinnedRules.layers['buildings.geojson'];
  assert.deepEqual(propertiesFromForm({ref: '1'}, {ref: '2a'}, properties), {ref: '2a'});
});

test('values are offered most common first, and colours by their names', () => {
  assert.deepEqual(byFrequency(['a', 'b', 'b']), ['b', 'a']);
  const {colour} = pinnedRules.layers['transit-routes.json'].records.line.properties;
  for (const [value, label] of Object.entries(lineColours)) {
    assert.match(value, new RegExp(colour.pattern));
    assert.equal(valueLabel('colour', value), label);
  }
});

test('the offered values are ones the rules allow', () => {
  const context = behaviorContextOf(citySession().session);
  for (const {filename, name, rule} of allPropertyRules) {
    const values = usualValuesOf(filename, [name], context)[name] ?? [];
    const isAllowed = value => rule.maxLength === undefined || value.length <= rule.maxLength;
    assert.ok(values.every(isAllowed), `${filename} ${name}`);
  }
});
