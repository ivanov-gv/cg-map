import test from 'node:test';
import assert from 'node:assert/strict';
import {editTools} from '../../editing/edit-transaction.js';
import {isAreaWithin, isLineWithin} from '../../geometry/inside-area.js';
import {areaOf, behaviorContextOf, entryOf, sessionWith, sourceFeature} from '../../../tests/session-support.mjs';
import {areaFacts, greenBehaviors, holeTool, renderHoles} from './layer-green.js';

const outerRing = [
  [0, 0],
  [4, 0],
  [4, 4],
  [0, 4],
  [0, 0]
];
const holeRing = [
  [1, 1],
  [2, 1],
  [2, 2],
  [1, 2],
  [1, 1]
];
const polygonWithHole = {type: 'Polygon', coordinates: [outerRing, holeRing]};

// The render hooks need only element creation and appending; a small stand-in keeps these rules browser-free.
function fakeElement() {
  return {
    textContent: '',
    children: [],
    attributes: {},
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    getAttribute(name) {
      return this.attributes[name];
    },
    append(...children) {
      this.children.push(...children);
    }
  };
}

test('a hole is counted, and cutting one is shown as area lost', () => {
  const before = {geometry: {type: 'Polygon', coordinates: [outerRing]}};
  const facts = areaFacts({geometry: polygonWithHole}, before);
  assert.ok(facts.includes('Holes 1'));
  assert.ok(facts.some(fact => fact.includes('−')), 'the hole takes area away');
  assert.ok(areaFacts(before).includes('Holes 0'));
});

test('Cut a hole starts the hole tool only for a polygon', () => {
  let started = null;
  const edit = {startTool: tool => (started = tool)};
  const tools = holeTool('Cut a hole')({geometry: polygonWithHole}, edit);
  assert.equal(tools.length, 1);
  assert.equal(tools[0].label, 'Cut a hole');
  tools[0].run();
  assert.equal(started, editTools.cutHole);
  assert.deepEqual(holeTool('Cut a hole')({geometry: {type: 'LineString', coordinates: outerRing}}, edit), []);
});

test('each hole has a named remove button that takes that ring out', () => {
  const previousDocument = globalThis.document;
  globalThis.document = {createElement: () => fakeElement()};
  try {
    const container = fakeElement();
    let recorded = null;
    const edit = {
      feature: {geometry: polygonWithHole},
      setGeometry: geometry => (recorded = geometry)
    };
    renderHoles('Hole')(container, edit);
    const [label, remove] = container.children[0].children;
    assert.match(label.textContent, /^Hole 1 · /);
    assert.equal(remove.getAttribute('aria-label'), 'Remove hole 1');
    remove.onclick();
    assert.deepEqual(recorded, {type: 'Polygon', coordinates: [outerRing]});
  } finally {
    globalThis.document = previousDocument;
  }
});

const greenFile = 'green-areas.geojson';
const at = (east, north) => [19 + east * 0.001, 42 + north * 0.001].map(value => Math.round(value * 1e7) / 1e7);
const cornersOf = (...steps) => steps.map(step => at(...step));
const hill = sourceFeature('way/1', {kind: 'woods', name: 'Hill'}, areaOf(...cornersOf([0, 0], [10, 0], [10, 5], [10, 10], [0, 10])));
// It shares the south-east of the outline, and ends on the south side between two corners.
const shade = sourceFeature('derived:shade-1', {kind: 'shade', greenAreaEntityId: 'way/1'}, {
  type: 'MultiPolygon',
  coordinates: [areaOf(...cornersOf([5, 0.001], [10, 0], [10, 5], [10, 10], [6, 6])).coordinates]
});

function hillWithShade() {
  const session = sessionWith({[greenFile]: [hill, shade]});
  const context = behaviorContextOf(session);
  const entry = entryOf(session, greenFile, 'way/1');
  const changed = geometry => ({...entry, feature: {...entry.feature, geometry}, before: entry.feature, extras: {}});
  return {context, entry, changed, shadeEntry: entryOf(session, greenFile, 'derived:shade-1')};
}

test('the shade of a hill follows its outline and stays inside', () => {
  const {context, changed} = hillWithShade();
  const geometry = areaOf(...cornersOf([0, 0], [10, 0.5], [9, 5], [10, 10], [0, 10]));
  const change = changed(geometry);
  assert.equal(greenBehaviors.greenArea.problem(change, context), null);
  const [edit] = greenBehaviors.greenArea.companionEdits(change, context);
  const corners = edit.after.geometry.coordinates[0][0].map(String);
  assert.ok(corners.includes(String(at(9, 5))) && corners.includes(String(at(10, 0.5))));
  assert.ok(isAreaWithin(edit.after.geometry, geometry), 'its end on the south side was moved inside too');
});

test('a hill moved as a whole takes its shade along', () => {
  const {context, changed} = hillWithShade();
  const geometry = areaOf(...cornersOf([2, 1], [12, 1], [12, 6], [12, 11], [2, 11]));
  const [edit] = greenBehaviors.greenArea.companionEdits(changed(geometry), context);
  assert.deepEqual(edit.after.geometry.coordinates[0][0][1], at(12, 1));
});

test('an outline that would leave the shade outside is refused, and so is a shade that leaves its hill', () => {
  const {context, changed, shadeEntry} = hillWithShade();
  const west = changed(areaOf(...cornersOf([0, 0], [4, 0], [4, 10], [0, 10])));
  assert.match(greenBehaviors.greenArea.problem(west, context), /shade of this area would lie outside/);
  assert.deepEqual(greenBehaviors.greenArea.companionEdits(west, context), []);
  const outside = {type: 'MultiPolygon', coordinates: [areaOf(...cornersOf([5, 1], [12, 1], [10, 5])).coordinates]};
  const change = {...shadeEntry, feature: {...shadeEntry.feature, geometry: outside}, before: shadeEntry.feature, extras: {}};
  assert.match(greenBehaviors.shade.problem(change, context), /inside its green area/);
});

test('a deleted hill takes its shade along', () => {
  const {context, entry, shadeEntry} = hillWithShade();
  assert.deepEqual(greenBehaviors.greenArea.deletion(entry, context), {
    message: 'Its shade goes with it.',
    edits: [{filename: greenFile, key: shadeEntry.key, after: null}]
  });
});

test('a named green area has a line for its name inside it, which follows the area', () => {
  const {context, entry} = hillWithShade();
  const prepare = changes => greenBehaviors.greenArea.prepared({...entry.feature, ...changes}, context, entry);
  assert.equal(prepare({}).properties.labelLine, undefined, 'what is not changed stays as the sources have it');
  const smaller = areaOf(...cornersOf([0, 0], [4, 0], [4, 1], [0, 1]));
  const {labelLine} = prepare({geometry: smaller}).properties;
  assert.ok(isLineWithin(labelLine, smaller));
  const unnamed = {...entry.feature.properties, name: undefined, labelLine};
  assert.equal(prepare({properties: unnamed}).properties.labelLine, undefined);
});
