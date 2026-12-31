import test from 'node:test';
import assert from 'node:assert/strict';
import {crossesContours, highestContourAround, isClosedLine, keptClosed} from '../src/layers/relief/contour-rules.js';
import {reliefBehaviors} from '../src/layers/relief/layer-relief.js';
import {behaviorContextOf, entryOf, lineOf, pointAt, sessionWith, sourceFeature} from './session-support.mjs';

const reliefFile = 'relief.geojson';
const step = 0.001;
const at = ([east, north]) => [19 + east * step, 42 + north * step];
const points = (...steps) => steps.map(at);
const ringOf = (...steps) => points(...steps, steps[0]);
const contour = (elevation, ...steps) =>
  sourceFeature(`derived:contour-${elevation}`, {kind: 'contour', elevation}, lineOf(...ringOf(...steps)));
const summit = (entityId, ele, position, properties = {}) =>
  sourceFeature(entityId, {kind: 'summit', ...(ele === null ? {} : {ele}), ...properties}, pointAt(at(position)));
const outer = contour(40, [0, 0], [10, 0], [10, 10], [0, 10]);
const inner = contour(60, [2, 2], [8, 2], [8, 8], [2, 8]);

function reliefWith(...features) {
  const session = sessionWith({[reliefFile]: features});
  return {session, context: behaviorContextOf(session), entry: entityId => entryOf(session, reliefFile, entityId)};
}

const changeOf = (entry, changed) => ({...entry, feature: {...entry.feature, ...changed}, before: entry.feature, extras: {}});
const added = feature => ({filename: reliefFile, key: 'local:1', feature, before: null, extras: {}});

test('a changed contour must not meet another line or itself, and unchanged parts are not judged again', () => {
  const before = inner.geometry.coordinates;
  const others = [outer.geometry.coordinates];
  const within = ringOf([2, 2], [9, 1], [8, 8], [2, 8]);
  const beyond = ringOf([2, 2], [11, 1], [8, 8], [2, 8]);
  assert.equal(crossesContours(within, before, others), false);
  assert.equal(crossesContours(beyond, before, others), true);
  assert.equal(crossesContours(beyond, beyond, others), false, 'a source line that already crosses can be renamed');
  const bowTie = points([0, 0], [2, 2], [2, 0], [0, 2]);
  assert.equal(crossesContours(bowTie, null, []), true);
  const loop = ringOf([0, 0], [2, 0], [4, 2], [6, 0], [4, -2], [2, 0], [2, 5]);
  assert.equal(crossesContours(loop, null, []), true, 'it comes back to one of its points');
});

test('a dragged contour point stops at the next line, and both ends of a closed line move together', () => {
  const {context, entry} = reliefWith(outer, inner);
  const {limitedGeometry} = reliefBehaviors.contour;
  const {key} = entry('derived:contour-60');
  const previousGeometry = inner.geometry;
  const moved = coordinates => ({type: 'LineString', coordinates});
  const beyond = moved(points([-1, 2], [8, 2], [8, 8], [2, 8], [2, 2]));
  const stopped = limitedGeometry(beyond, {key, previousGeometry}, context).coordinates[0];
  const [westmost] = outer.geometry.coordinates[0];
  assert.ok(stopped[0] > westmost && stopped[0] - westmost < 0.1 * step, 'it stops just before the line');
  const within = limitedGeometry(moved(points([1, 1], [8, 2], [8, 8], [2, 8], [2, 2])), {key, previousGeometry}, context);
  assert.deepEqual(within.coordinates.at(-1), at([1, 1]));
  assert.ok(isClosedLine(within.coordinates));
  const open = points([0, 0], [1, 1]);
  assert.equal(keptClosed(open, open), open);
});

test('a summit is higher than the contours around it, and one the sources have lower can still be renamed', () => {
  const {context, entry} = reliefWith(outer, inner, summit('node/1', 50, [5, 5]));
  const contours = context.entriesOfType('contour');
  assert.equal(highestContourAround(at([5, 5]), contours), 60);
  const {problem} = reliefBehaviors.summit;
  assert.match(problem(added(summit('local:1', 60, [5, 5])), context), /higher than 60 m/);
  assert.equal(problem(added(summit('local:1', 61, [5, 5])), context), null);
  assert.equal(problem(added(summit('local:1', 1, [50, 50])), context), null);
  assert.equal(problem(added(summit('local:1', null, [5, 5])), context), null, 'a height that nobody knows is no lower one');
  const low = entry('node/1');
  assert.equal(problem(changeOf(low, {properties: {...low.feature.properties, name: 'Peak'}}), context), null);
});

test('the symbol of a summit goes with it', () => {
  const {context} = reliefWith();
  const feature = summit('node/1', 50, [5, 5], {iconPoint: at([4, 4])});
  assert.deepEqual(reliefBehaviors.summit.prepared(feature, context).properties.iconPoint, at([5, 5]));
});

test('a contour is lower than the summits inside it, unless it never was', () => {
  const {context, entry} = reliefWith(outer, inner, summit('node/1', 70, [5, 5], {name: 'Peak'}));
  const {problem} = reliefBehaviors.contour;
  const contour60 = entry('derived:contour-60');
  const raised = elevation => ({...inner, properties: {...inner.properties, elevation}});
  assert.equal(problem(changeOf(contour60, raised(60)), context), null);
  assert.match(problem(changeOf(contour60, raised(80)), context), /Peak inside this line is 70 m/);
  assert.equal(problem({...changeOf(contour60, raised(100)), before: raised(80)}, context), null, 'the sources had it so');
});

const isCounterclockwise = ({coordinates}) =>
  coordinates.slice(1).reduce((area, end, index) => area + (end[0] - coordinates[index][0]) * (end[1] + coordinates[index][1] - 84), 0) < 0;

test('a new contour runs with the higher ground on its left, and turns those around it where they say otherwise', () => {
  const {context, entry} = reliefWith(outer);
  const {prepared, companionEdits} = reliefBehaviors.contour;
  const clockwise = {...inner, geometry: {...inner.geometry, coordinates: inner.geometry.coordinates.toReversed()}};
  const edit = {filename: reliefFile, key: 'local:1'};
  const hill = prepared(clockwise, context, edit);
  assert.ok(isCounterclockwise(hill.geometry));
  assert.deepEqual(companionEdits(added(hill), context), [], 'the line around it is right already');

  const hollow = {...inner, properties: {...inner.properties, elevation: 20}};
  const [turned] = companionEdits(added(prepared(hollow, context, edit)), context);
  assert.equal(turned.key, entry('derived:contour-40').key);
  assert.ok(!isCounterclockwise(turned.after.geometry), 'lower ground inside is on its right');
});

test('a source contour that nothing speaks against keeps its direction', () => {
  const hollow = {...outer, geometry: {...outer.geometry, coordinates: outer.geometry.coordinates.toReversed()}};
  const {context, entry} = reliefWith(hollow);
  const {filename, key, feature} = entry('derived:contour-40');
  assert.equal(reliefBehaviors.contour.prepared(feature, context, {filename, key}), feature);
});

test('the height of the phone fills a gap of the same summit only', () => {
  const positions = [];
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {geolocation: {getCurrentPosition: onPosition => positions.push(onPosition)}}
  });
  const recorded = [];
  const editOf = (ele, isOpen) => ({
    context: {isPhone: () => true},
    isOpen: () => isOpen,
    typedFeature: () => ({properties: {ele}}),
    setProperties: properties => recorded.push(properties),
    showMessage: () => {}
  });
  const {tools} = reliefBehaviors.summit;
  const withoutHeight = {properties: {}};
  for (const edit of [editOf(null, true), editOf(null, false), editOf(812, true)]) tools(withoutHeight, edit)[0].run();
  for (const onPosition of positions) onPosition({coords: {altitude: 800.4}});
  assert.deepEqual(recorded, [{ele: 800}], 'neither a closed edit nor a height typed meanwhile is changed');
  assert.deepEqual(tools({properties: {ele: 812}}, editOf(812, true)), []);
});

test('lines are not reshaped on a phone, and a canyon edge must not cross itself', () => {
  for (const type of ['contour', 'canyonRim']) {
    assert.equal(reliefBehaviors[type].isReshapable({isPhone: () => true}), false);
    assert.equal(reliefBehaviors[type].isReshapable({isPhone: () => false}), true);
  }
  const rim = (...steps) => ({feature: sourceFeature('derived:rim', {kind: 'canyon-rim'}, lineOf(...points(...steps))), before: null});
  assert.equal(reliefBehaviors.canyonRim.problem(rim([0, 0], [2, 2], [4, 0])), null);
  assert.match(reliefBehaviors.canyonRim.problem(rim([0, 0], [2, 2], [2, 0], [0, 2])), /cross itself/);
});

test('swapping the sides of a canyon edge turns its line round', () => {
  const {geometry} = sourceFeature('derived:rim', {}, lineOf(...points([0, 0], [2, 2])));
  let changed = null;
  const [swap] = reliefBehaviors.canyonRim.tools({geometry}, {setGeometry: next => (changed = next)});
  swap.run();
  assert.deepEqual(changed.coordinates, geometry.coordinates.toReversed());
});
