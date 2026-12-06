import test from 'node:test';
import assert from 'node:assert/strict';
import {editTools} from '../../editing/edit-transaction.js';
import {areaFacts, holeTool, renderHoles} from './layer-green.js';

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
