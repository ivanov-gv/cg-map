import test from 'node:test';
import assert from 'node:assert/strict';
import {derivedFacts} from '../src/source-data/derived-facts.js';
import {drawChoicesOf} from '../src/layers/shared/layer-behaviors.js';
import {version5RoadBehaviors} from '../src/layers/shared/version5-behaviors.js';
import {
  roadEndCompanions,
  streetField,
  version5RoadCompanions,
  version5RoadDeletion,
  version5RoadEditProblem,
  version5RoadResultProblemForEdits,
  version5RoadsResultProblem
} from '../src/layers/roads/version5-roads.js';

const roadsFile = 'roads.geojson';
const line = (...coordinates) => ({type: 'LineString', coordinates});
const point = coordinates => ({type: 'Point', coordinates});
const feature = (entityId, properties, geometry) => ({type: 'Feature', properties: {entityId, ...properties}, geometry});
const entry = (key, properties, geometry) => ({filename: roadsFile, key, feature: feature(key, properties, geometry)});
const withEntries = (...entries) => ({entriesOf: filename => (filename === roadsFile ? entries : [])});

const street = entry('way/3000', {kind: 'street', name: 'Main street'}, null);
const firstJunction = entry('node/300', {kind: 'junction', junctionKind: 'crossing', level: 0}, point([0, 0]));
const secondJunction = entry('node/301', {kind: 'junction', junctionKind: 'stop', level: 0}, point([1, 0]));
const road = entry(
  'way/30',
  {kind: 'residential', pathClass: 'city', streetEntityId: 'way/3000', startNode: 'node/300', endNode: 'node/301'},
  line([0, 0], [1, 0])
);
const baseEntries = [street, firstJunction, secondJunction, road];

function withDocument(run) {
  const previousDocument = globalThis.document;
  const previousEvent = globalThis.Event;
  class Element {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this.children = [];
      this.listeners = new Map();
      this.value = '';
      this.attributes = {};
      this.textContent = '';
    }
    append(...children) {
      this.children.push(...children);
    }
    setAttribute(name, value) {
      this.attributes[name] = value;
    }
    addEventListener(name, listener) {
      this.listeners.set(name, listener);
    }
    dispatchEvent(event) {
      this.listeners.get(event.type)?.(event);
      return true;
    }
    showModal() {
      this.isOpen = true;
    }
    close() {
      this.isOpen = false;
      this.dispatchEvent({type: 'close'});
    }
    remove() {
      this.removed = true;
    }
    focus() {}
  }
  const body = new Element('body');
  globalThis.document = {body, createElement: tagName => new Element(tagName)};
  globalThis.Event = class {
    constructor(type) {
      this.type = type;
    }
  };
  try {
    return run(body);
  } finally {
    globalThis.document = previousDocument;
    globalThis.Event = previousEvent;
  }
}

function appliedEntries(entries, edits) {
  const byKey = new Map(entries.map(current => [current.key, current]));
  for (const {key, after} of edits) {
    if (after) byKey.set(key, {filename: roadsFile, key, feature: after});
    else byKey.delete(key);
  }
  return [...byKey.values()];
}

test('a version 5 street is a nameless-shape object a road picks by identity', () => {
  withDocument(body => {
    const field = streetField('', withEntries(street, entry('way/31', {kind: 'residential'}, line([0, 0], [1, 0]))));
    const input = field.children.find(({tagName}) => tagName === 'INPUT');
    const choose = field.children.find(({tagName, textContent}) => tagName === 'BUTTON' && textContent === 'Choose');
    assert.equal(input.readOnly, true);
    choose.onclick();
    const dialog = body.children.at(-1);
    assert.deepEqual(
      dialog.children.filter(({tagName}) => tagName === 'BUTTON').map(({textContent}) => textContent),
      ['Main street', 'Cancel']
    );
    dialog.children.find(({textContent}) => textContent === 'Main street').onclick();
    assert.equal(input.value, 'way/3000');
  });

  const behavior = version5RoadBehaviors[roadsFile];
  const previewEntries = behavior.previewEntries(roadsFile, {
    session: {workingEntries: () => baseEntries},
    sources: new Map([[roadsFile, {}]])
  });
  const previewFeatures = previewEntries.map(({feature}) => feature);
  assert.equal(previewFeatures.length, baseEntries.length, 'the whole file is drawn, not only the pickable roads');
  assert.deepEqual(
    behavior.previewFeatures({id: 'road-labels'}, previewFeatures).map(({properties}) => ({
      entityId: properties.entityId,
      name: properties.name
    })),
    [{entityId: 'way/30', name: 'Main street'}]
  );

  const renamed = {...street, feature: {...street.feature, properties: {...street.feature.properties, name: 'New name'}}};
  assert.equal(version5RoadsResultProblem([renamed, ...baseEntries.slice(1)]), null);
  assert.equal(version5RoadsResultProblem(baseEntries), null);
  assert.match(
    version5RoadsResultProblem([{...street, feature: {...street.feature, geometry: point([0, 0])}}, ...baseEntries.slice(1)]),
    /street has no geometry/
  );
  const dangling = {...road, feature: {...road.feature, properties: {...road.feature.properties, streetEntityId: 'way/99'}}};
  assert.match(version5RoadsResultProblem([...baseEntries.slice(0, -1), dangling]), /street in this file/);
  assert.match(version5RoadDeletion(street, withEntries(...baseEntries)).problem, /still name this street/);
  assert.equal(version5RoadDeletion(street, withEntries(street)).problem, null);
});

test('a version 5 junction is a stated Point and follows every road end linked to it', () => {
  const otherRoad = entry(
    'way/31',
    {kind: 'residential', streetEntityId: 'way/3000', startNode: 'node/300', endNode: 'node/301'},
    line([0, 0], [1, 0])
  );
  const entries = [...baseEntries, otherRoad];
  assert.equal(version5RoadsResultProblem(entries), null);
  const displaced = {...firstJunction, feature: {...firstJunction.feature, geometry: point([0.5, 0])}};
  assert.match(version5RoadsResultProblem([street, displaced, secondJunction, road, otherRoad]), /stay where its roads end/);

  const movedRoad = {...road, feature: {...road.feature, geometry: line([0.5, 0], [1, 0])}};
  const edits = roadEndCompanions(
    {key: road.key, before: road.feature, feature: movedRoad.feature},
    withEntries(...entries)
  );
  assert.deepEqual(edits.map(({key}) => key).sort(), ['node/300', 'way/31']);
  const afterRoadMove = appliedEntries(entries, [{key: road.key, after: movedRoad.feature}, ...edits]);
  assert.equal(version5RoadsResultProblem(afterRoadMove), null);

  const movedJunction = feature('node/300', {...firstJunction.feature.properties}, point([0, 0.5]));
  const junctionEdit = version5RoadBehaviors[roadsFile].companionEdits(
    {key: firstJunction.key, before: firstJunction.feature, feature: movedJunction, extras: {}, origins: null},
    withEntries(...entries)
  );
  assert.ok(junctionEdit.some(({key}) => key === 'way/30'));
  assert.ok(junctionEdit.some(({key}) => key === 'way/31'));
  assert.match(version5RoadDeletion(firstJunction, withEntries(...entries)).problem, /still end at this junction/);

  const unlinkedRoad = entry('way/33', {kind: 'residential', pathClass: 'city'}, line([2, 0], [3, 0]));
  const newJunction = entry('local:new', {kind: 'junction', junctionKind: 'crossing'}, point([2, 0]));
  const newEdit = {key: newJunction.key, feature: newJunction.feature};
  const claim = version5RoadCompanions(newEdit, withEntries(street, unlinkedRoad));
  assert.deepEqual(claim.map(({key}) => key), ['way/33']);
  assert.equal(claim[0].after.properties.startNode, 'local:new');
  assert.equal(version5RoadEditProblem(newEdit, withEntries(street, unlinkedRoad)), null);
  const misplaced = {...newJunction, feature: {...newJunction.feature, geometry: point([2.5, 0])}};
  assert.match(
    version5RoadEditProblem({key: misplaced.key, feature: misplaced.feature}, withEntries(street, unlinkedRoad)),
    /end of a road/
  );
  const factless = {
    ...newJunction,
    feature: {...newJunction.feature, properties: {entityId: newJunction.key, kind: 'junction'}}
  };
  assert.match(version5RoadsResultProblem([factless]), /must state a fact/);
});

test('a version 5 turn rule names objects that exist in the same file', () => {
  const restriction = entry(
    'relation/305',
    {
      kind: 'restriction',
      restriction: 'no_left_turn',
      from: 'way/30',
      to: 'way/31',
      viaNodes: ['node/300'],
      viaWays: ['way/30']
    },
    null
  );
  const otherRoad = entry(
    'way/31',
    {kind: 'residential', streetEntityId: 'way/3000', startNode: 'node/300', endNode: 'node/301'},
    line([0, 0], [1, 0])
  );
  const entries = [...baseEntries, otherRoad, restriction];
  assert.equal(version5RoadsResultProblem(entries), null);
  assert.equal(version5RoadEditProblem({key: restriction.key, feature: restriction.feature}, withEntries(...entries)), null);

  const drawnRule = {...restriction.feature, geometry: point([0, 0])};
  assert.match(
    version5RoadEditProblem({key: restriction.key, feature: drawnRule}, withEntries(...entries)),
    /no geometry/
  );
  const missingFrom = {...restriction.feature, properties: {...restriction.feature.properties, from: 'way/99'}};
  assert.match(
    version5RoadEditProblem({key: restriction.key, feature: missingFrom}, withEntries(...entries)),
    /road in this file/
  );
  const missingNode = {...restriction.feature, properties: {...restriction.feature.properties, viaNodes: ['node/99']}};
  assert.match(
    version5RoadsResultProblem([...baseEntries, otherRoad, {...restriction, feature: missingNode}]),
    /junction in this file/
  );
  assert.match(version5RoadDeletion(road, withEntries(...entries)).problem, /turn rule/);
  assert.match(version5RoadsResultProblem(appliedEntries(entries, [{key: 'way/31', after: null}])), /road in this file/);
});

test('pathClass is stored and version 5 derives no green-area fact', () => {
  const path = entry(
    'way/30',
    {kind: 'path', pathClass: 'park', streetEntityId: 'way/3000', startNode: 'node/300', endNode: 'node/301'},
    line([0, 0], [1, 0])
  );
  const land = {
    filename: 'land.geojson',
    feature: {
      type: 'Feature',
      properties: {kind: 'park'},
      geometry: {type: 'Polygon', coordinates: [[[-1, -1], [2, -1], [2, 2], [-1, 2], [-1, -1]]]}
    }
  };
  const entriesOf = filename => (filename === 'land.geojson' ? [land] : []);
  assert.deepEqual(derivedFacts(path, entriesOf, 5), {}, 'a version 5 path class is not derived from green land');
  assert.deepEqual(derivedFacts(path, entriesOf, 4), {inGreenArea: true});
  assert.equal(version5RoadsResultProblem([street, firstJunction, secondJunction, path]), null);
  const namedRoad = {...road, feature: {...road.feature, properties: {...road.feature.properties, name: 'Main street'}}};
  assert.match(version5RoadsResultProblem([street, firstJunction, secondJunction, namedRoad]), /Only a street stores a name/);
  const namelessStreet = {
    ...street,
    feature: {...street.feature, properties: {entityId: street.feature.properties.entityId, kind: 'street'}}
  };
  assert.match(
    version5RoadsResultProblem([namelessStreet, firstJunction, secondJunction, road]),
    /street needs a name/
  );
  const computed = {...path, feature: {...path.feature, properties: {...path.feature.properties, inGreenArea: true}}};
  assert.match(version5RoadsResultProblem([street, firstJunction, secondJunction, computed]), /inGreenArea/);
  const level = {...path, feature: {...path.feature, properties: {...path.feature.properties, startLevel: 1}}};
  assert.match(version5RoadsResultProblem([street, firstJunction, secondJunction, level]), /startLevel/);
  const badClass = {...path, feature: {...path.feature, properties: {...path.feature.properties, pathClass: 'highway'}}};
  assert.match(version5RoadsResultProblem([street, firstJunction, secondJunction, badClass]), /park, city or trail/);
});

test('Apply, import, undo and redo judge the whole resulting roads file', () => {
  const session = {baseEntries: () => baseEntries};
  const context = {...withEntries(...baseEntries), session};
  const edits = [{filename: roadsFile, key: road.key, after: road.feature}];
  assert.equal(version5RoadResultProblemForEdits(session, context, edits), null);
  assert.equal(version5RoadBehaviors[roadsFile].resultProblem(edits, context), null);

  const broken = {
    ...road.feature,
    properties: {...road.feature.properties, streetEntityId: 'way/99'}
  };
  const brokenEdits = [{filename: roadsFile, key: road.key, after: broken}];
  assert.match(version5RoadResultProblemForEdits(session, context, brokenEdits), /street in this file/);
  assert.match(version5RoadBehaviors[roadsFile].resultProblem(brokenEdits, context), /street in this file/);
});

test('deleting a road takes only the junctions it leaves without roads', () => {
  const orphaned = version5RoadDeletion(road, withEntries(...baseEntries));
  assert.deepEqual(orphaned.edits.map(({key}) => key).sort(), ['node/300', 'node/301']);
  assert.equal(
    version5RoadsResultProblem(appliedEntries(baseEntries, [{key: road.key, after: null}, ...orphaned.edits])),
    null
  );

  const otherRoad = entry(
    'way/31',
    {kind: 'residential', startNode: 'node/300', endNode: 'node/301'},
    line([0, 0], [1, 0])
  );
  const shared = [street, firstJunction, secondJunction, road, otherRoad];
  assert.deepEqual(version5RoadDeletion(road, withEntries(...shared)).edits, []);
  assert.equal(version5RoadsResultProblem(appliedEntries(shared, [{key: road.key, after: null}])), null);

  const elsewhere = entry('way/40', {kind: 'residential'}, line([5, 0], [6, 0]));
  const rule = entry(
    'relation/306',
    {kind: 'restriction', restriction: 'no_left_turn', from: 'way/40', to: 'way/40', viaNodes: ['node/300']},
    null
  );
  const named = [street, firstJunction, road, elsewhere, rule];
  assert.match(version5RoadDeletion(road, withEntries(...named)).problem, /still name turn rules/);
});

test('version 5 offers street, junction and turn-rule objects for the roads file', () => {
  const choices = drawChoicesOf({id: 'roads', files: [roadsFile]}, {
    bundleVersion: 5,
    layers: {[roadsFile]: {operations: ['add', 'modify', 'delete']}}
  });
  assert.deepEqual(choices.map(({label}) => label), [
    'Draw road',
    'Draw path',
    'Add street',
    'Add junction',
    'Add turn rule'
  ]);
});
