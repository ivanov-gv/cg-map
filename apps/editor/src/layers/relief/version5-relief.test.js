import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {pinnedContractsRoot} from '../../../tests/pinned-contracts.mjs';
import {previewLayersFromStyle} from '../../map-tools/basemap-layers.js';
import {behaviorOf, createBehaviorContext, drawChoicesOf} from '../shared/layer-behaviors.js';
import {rulesForBundleVersion} from '../shared/layer-rules.js';
import {registerVersion5Behaviors} from '../shared/version5-behaviors.js';

registerVersion5Behaviors();

const reliefFile = 'relief.geojson';
const roadsFile = 'roads.geojson';
const contracts = JSON.parse(readFileSync(path.join(pinnedContractsRoot, 'editor-layers.json'), 'utf8'));
const editingRules = rulesForBundleVersion(contracts, 5);
const at = (east, north) => [19.26 + east * 0.0001, 42.44 + north * 0.0001];
const ring = (east, north, size) => [
  at(east, north),
  at(east + size, north),
  at(east + size, north + size),
  at(east, north + size),
  at(east, north)
];

function featureOf(key, properties, geometry) {
  return {type: 'Feature', properties: {entityId: key, ...properties}, geometry};
}

const contourOf = (key, elevation, coordinates = ring(0, 0, 10), properties = {}) =>
  featureOf(key, {kind: 'contour', elevation, ...properties}, {type: 'LineString', coordinates});

const summitOf = (properties = {}, coordinate = at(5, 5)) =>
  featureOf('node/70', {kind: 'summit', natural: 'peak', name: 'Town hill', ...properties}, {
    type: 'Point',
    coordinates: coordinate
  });

function contextOf(relief = [], roads = []) {
  const byFile = new Map([[reliefFile, relief], [roadsFile, roads]]);
  return createBehaviorContext({
    rules: editingRules,
    bundleVersion: 5,
    levels: new Set([0, 1, 2, 3, 4, 5]),
    isPhone: () => false,
    entriesOf: filename => byFile.get(filename) ?? []
  });
}

function sessionOf(relief = [], roads = []) {
  const byFile = new Map([[reliefFile, relief], [roadsFile, roads]]);
  return {
    baseEntries: filename => byFile.get(filename) ?? [],
    workingEntries: filename => byFile.get(filename) ?? []
  };
}

const behavior = () => behaviorOf(reliefFile, null, 5);
const entriesOf = (...features) => features.map(feature => ({key: feature.properties.entityId, feature}));

test('a contour needs an elevation, and a summit keeps an absent ele absent', () => {
  const missing = contourOf('derived:contour-100');
  delete missing.properties.elevation;
  assert.match(behavior().problem({feature: missing}, contextOf()), /elevation is required/);

  const summit = summitOf();
  assert.equal(behavior().problem({feature: summit}, contextOf()), null);
  assert.equal(summit.properties.ele, undefined);
  const choice = drawChoicesOf({id: 'relief', files: ['relief.geojson']}, editingRules).find(
    ({label}) => label === 'Add summit'
  );
  assert.equal(choice.properties.ele, undefined);
  const tools = behavior().tools(summit, {typedFeature: () => summit});
  assert.ok(!tools.some(({label}) => /my height/i.test(label)));
});

test('derived terrain fields and check results are refused on a contour or summit', () => {
  assert.match(
    behavior().problem({feature: contourOf('derived:contour-100', 100, ring(0, 0, 10), {index: true})}, contextOf()),
    /index is retired/
  );
  assert.match(
    behavior().problem({feature: summitOf({demElevation: 91})}, contextOf()),
    /demElevation is retired/
  );
  for (const field of ['surroundingDemElevation', 'enclosingContourElevation', 'heightCheck', 'mismatch', 'mismatchReasons']) {
    assert.match(behavior().problem({feature: summitOf({[field]: 1})}, contextOf()), new RegExp(`${field} is retired`));
  }
});

test('a contour crossing check ignores the contour itself, even when another kind comes first', () => {
  const before = contourOf('derived:contour-2', 100, [at(0, 0), at(1, 0), at(1, 1)]);
  const after = contourOf('derived:contour-2', 100, [at(0, 0), at(1, 0), at(1, 1), at(0, 1)]);
  const farContour = contourOf('derived:contour-1', 100, ring(9, 9, 2));
  const context = contextOf(entriesOf(summitOf({}, at(8, 8)), farContour, before));
  assert.equal(behavior().problem({key: 'derived:contour-2', feature: after, before}, context), null);

  const crossing = contourOf('derived:contour-2', 100, ring(9.5, 9.5, 2));
  assert.match(
    behavior().problem({key: 'derived:contour-2', feature: crossing, before: farContour}, context),
    /Contour lines never cross/
  );
});

test('the refusal of a summit at or below a contour names that contour', () => {
  const inner = contourOf('derived:contour-120', 120, ring(2, 2, 6));
  const problem = behavior().problem(
    {feature: summitOf({ele: 120}, at(5, 5))},
    contextOf(entriesOf(contourOf('derived:contour-100', 100), inner))
  );
  assert.match(problem, /higher than/);
  assert.match(problem, /120 m contour \(derived:contour-120\)/);
  assert.equal(behavior().problem({feature: summitOf({ele: 140}, at(5, 5))},
    contextOf(entriesOf(contourOf('derived:contour-100', 100), inner))), null);
});

test('a summit lowered by its own edit is refused by the whole-file summit check', () => {
  const contour = contourOf('derived:contour-100', 100);
  const summit = summitOf({ele: 140});
  const lowered = summitOf({ele: 80});
  const session = sessionOf(entriesOf(contour, summit));
  const edits = [{filename: reliefFile, key: 'node/70', after: lowered}];
  const proposedContext = contextOf(entriesOf(contour, lowered));

  // The contour rule sees no new summit below its line, so only the whole-file summit check can catch this.
  const contourChange = {key: contour.properties.entityId, feature: contour, before: contour};
  assert.equal(behavior().problem(contourChange, proposedContext), null);
  const problem = behavior().resultProblem(edits, {...proposedContext, session});
  assert.match(problem, /node\/70.*100 m contour \(derived:contour-100\)/);
});

test('a summit POI can hold business facts and names a street object in roads.geojson', () => {
  const fields = behavior().sections(summitOf({poiKind: 'cafe'})).flatMap(({fields: names}) => names);
  for (const name of ['poiKind', 'iconPoint', 'addr:streetEntityId', 'visibilityOverride', 'phone', 'level']) {
    assert.ok(fields.includes(name), `${name} must be a version 5 summit field`);
  }
  const roads = entriesOf(featureOf('way/900', {kind: 'street', name: 'Main street'}, null));
  const summit = summitOf({poiKind: 'cafe', iconPoint: at(5, 5), 'addr:streetEntityId': 'way/900'});
  assert.equal(behavior().problem({feature: summit}, contextOf([], roads)), null);
  const orphan = summitOf({poiKind: 'cafe', iconPoint: at(5, 5), 'addr:streetEntityId': 'way/999'});
  assert.match(behavior().problem({feature: orphan}, contextOf([], roads)), /street object in roads.geojson/);
});

test('contour cards do not try to draw summit facts, while summit cards explain contour heights', () => {
  const notes = [];
  const container = {append: element => notes.push(element.textContent)};
  const previousDocument = globalThis.document;
  globalThis.document = {createElement: tagName => ({tagName, textContent: '', className: ''})};
  try {
    behavior().renderExtras(container, {feature: contourOf('derived:contour-100', 100), context: contextOf()});
    assert.deepEqual(notes, []);
    behavior().renderExtras(container, {
      feature: summitOf(),
      context: contextOf(entriesOf(contourOf('derived:contour-100', 100)))
    });
    assert.match(notes.join(' '), /Contours around it reach 100 m, so its ele must be higher/);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test('icon points are guides, and contour and summit entries draw through their published layers', () => {
  const iconPoint = at(5, 5);
  const entries = entriesOf(summitOf({poiKind: 'cafe', iconPoint}));
  assert.deepEqual(behavior().storedPositions(entries).map(({properties}) => properties.field), ['iconPoint']);

  const features = [contourOf('derived:contour-100', 100), summitOf()];
  const contours = behavior().previewFeatures({id: 'contour-lines', 'source-layer': 'contours'}, features);
  const summits = behavior().previewFeatures({id: 'summits', 'source-layer': 'summits'}, features);
  assert.deepEqual(contours.map(({properties}) => properties.kind), ['contour']);
  assert.deepEqual(summits.map(({properties}) => properties.kind), ['summit']);

  const mapped = previewLayersFromStyle(
    [
      {id: 'contour-lines', source: 'basemap', 'source-layer': 'contours'},
      {id: 'summits', source: 'basemap', 'source-layer': 'summits'}
    ],
    5
  );
  assert.deepEqual(mapped[reliefFile], ['contour-lines', 'summits']);
});
