import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildChangeset, importChangeset} from '../../editing/changeset.js';
import {EditSession} from '../../editing/edit-session.js';
import {derivedFacts} from '../../source-data/derived-facts.js';
import {drawChoicesOf, resultProblemForEdits} from '../shared/layer-behaviors.js';
import {entryOnShownLevel, jointOnShownLevel, levelFacts} from '../shared/layer-joints.js';
import {propertyProblem, rulesForBundleVersion} from '../shared/layer-rules.js';
import {registerVersion5Behaviors, version5RoadBehaviors} from '../shared/version5-behaviors.js';
import {jointAt, levelsOf} from './road-graph.js';
import {
  roadEndCompanions,
  streetField,
  version5RoadCompanions,
  version5RoadDeletion,
  version5RoadEditProblem,
  version5RoadResultProblemForEdits,
  version5RoadsResultProblem
} from './version5-roads.js';

registerVersion5Behaviors();

const roadsFile = 'roads.geojson';
const contract = JSON.parse(
  readFileSync(new URL(import.meta.resolve('@ivanov-gv/map-contracts/editor-layers.json')))
);
const v5Rules = rulesForBundleVersion(contract, 5);
const levels = new Set([0, 1, 2]);
const envelope = {id: 'test', createdAt: '2026-11-28T10:00:00.000Z', author: 'Editor', reason: 'Correction'};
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
const otherRoad = entry(
  'way/31',
  {kind: 'residential', streetEntityId: 'way/3000', startNode: 'node/300', endNode: 'node/301'},
  line([0, 0], [1, 0])
);
const baseEntries = [street, firstJunction, secondJunction, road];
const restriction = entry(
  'relation/305',
  {
    kind: 'restriction',
    restriction: 'no_left_turn',
    from: 'way/30',
    to: 'way/31',
    viaNodes: ['node/301'],
    viaWays: ['way/30']
  },
  point([1, 0])
);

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

function sourcesWith(featuresByFile) {
  return new Map(
    Object.entries(featuresByFile).map(([filename, features]) => [
      filename,
      {
        metadata: {filename, sha256: 'a'.repeat(64), featureCount: features.length},
        collection: {type: 'FeatureCollection', features}
      }
    ])
  );
}

function behaviorContext(session, entries) {
  const entriesOf = filename => (filename === roadsFile ? entries : []);
  return {
    session,
    rules: v5Rules,
    bundleVersion: 5,
    layer: {id: 'roads'},
    entriesOf,
    findEntity: (filename, id) =>
      entriesOf(filename).find(({key, feature: item}) =>
        [key, item.properties.entityId, item.properties.selectionKey].includes(id)
      )
  };
}

test('a version 5 street is a nameless-shape object a road picks by identity', () => {
  withDocument(body => {
    const field = streetField('', withEntries(street, otherRoad));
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
  const previewFeatures = behavior.previewEntries(roadsFile, {
    session: {workingEntries: () => baseEntries},
    sources: new Map([[roadsFile, {}]]),
    layer: {id: 'roads'}
  }).map(({feature: item}) => item);
  assert.equal(previewFeatures.length, baseEntries.length, 'the whole file is drawn, not only the pickable roads');
  assert.deepEqual(
    behavior.previewFeatures({id: 'road-labels'}, previewFeatures).map(({properties}) => ({
      entityId: properties.entityId,
      name: properties.name
    })),
    [{entityId: 'way/30', name: 'Main street'}]
  );

  // A new street has its working key as selectionKey, not as an entityId. The label preview must name it the same way
  // the chooser and the validator do.
  const localStreet = {
    type: 'Feature',
    properties: {selectionKey: 'local:new-street', kind: 'street', name: 'New street'},
    geometry: null
  };
  const roadToLocal = {
    ...road.feature,
    properties: {...road.feature.properties, streetEntityId: 'local:new-street'}
  };
  const drawn = behavior.previewFeatures({id: 'road-labels'}, [localStreet, roadToLocal]);
  assert.equal(drawn[0].properties.name, 'New street');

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
  const entries = [...baseEntries, otherRoad];
  assert.equal(version5RoadsResultProblem(entries), null);
  const displaced = {...firstJunction, feature: {...firstJunction.feature, geometry: point([0.5, 0])}};
  assert.match(version5RoadsResultProblem([street, displaced, secondJunction, road, otherRoad]), /stay where its roads end/);

  const movedRoad = {...road, feature: {...road.feature, geometry: line([0.5, 0], [1.5, 0])}};
  const edits = roadEndCompanions(
    {key: road.key, before: road.feature, feature: movedRoad.feature},
    withEntries(...entries)
  );
  assert.deepEqual(edits.map(({key}) => key).sort(), ['node/300', 'node/301', 'way/31']);
  assert.deepEqual(
    edits.find(({key}) => key === 'way/31').after.geometry.coordinates,
    [[0.5, 0], [1.5, 0]],
    'both ends of the other road follow, not only the last one moved'
  );
  const afterRoadMove = appliedEntries(entries, [{key: road.key, after: movedRoad.feature}, ...edits]);
  assert.equal(version5RoadsResultProblem(afterRoadMove), null);

  const movedJunction = feature('node/300', {...firstJunction.feature.properties}, point([0, 0.5]));
  const junctionEdits = version5RoadBehaviors[roadsFile].companionEdits(
    {key: firstJunction.key, before: firstJunction.feature, feature: movedJunction, extras: {}, origins: null},
    withEntries(...entries)
  );
  assert.ok(junctionEdits.some(({key}) => key === 'way/30'));
  assert.ok(junctionEdits.some(({key}) => key === 'way/31'));
  assert.match(version5RoadDeletion(firstJunction, withEntries(...entries)).problem, /still end at this junction/);

  const unlinkedRoad = entry('way/33', {kind: 'residential', pathClass: 'city'}, line([2, 0], [3, 0]));
  const newJunction = entry('local:new', {kind: 'junction', junctionKind: 'crossing'}, point([2, 0]));
  const newEdit = {key: newJunction.key, feature: newJunction.feature};
  const claim = version5RoadCompanions(newEdit, withEntries(street, unlinkedRoad));
  assert.deepEqual(claim.map(({key}) => key), ['way/33']);
  assert.equal(claim[0].after.properties.startNode, 'local:new');
  assert.equal(version5RoadEditProblem(newEdit, withEntries(street, unlinkedRoad)), null);

  // Both ends of a loop are the same new junction. They must accumulate in one edit, not overwrite each other.
  const loop = entry('way/34', {kind: 'residential', pathClass: 'city'}, line([4, 0], [5, 0], [4, 0]));
  const loopEnd = entry('local:loop', {kind: 'junction', junctionKind: 'crossing'}, point([4, 0]));
  const loopClaim = version5RoadCompanions(
    {key: loopEnd.key, feature: loopEnd.feature},
    withEntries(street, loop)
  );
  assert.equal(loopClaim.length, 1);
  assert.equal(loopClaim[0].after.properties.startNode, 'local:loop');
  assert.equal(loopClaim[0].after.properties.endNode, 'local:loop');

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

test('a version 5 turn rule is a Point at a via link and names links that exist', () => {
  const entries = [...baseEntries, otherRoad, restriction];
  assert.equal(version5RoadsResultProblem(entries), null);
  assert.equal(version5RoadEditProblem({key: restriction.key, feature: restriction.feature}, withEntries(...entries)), null);

  const noGeometry = {...restriction.feature, geometry: null};
  assert.match(
    version5RoadEditProblem({key: restriction.key, feature: noGeometry}, withEntries(...entries)),
    /needs a Point/
  );
  const noVia = {
    ...restriction.feature,
    properties: {...restriction.feature.properties, viaNodes: undefined, viaWays: undefined}
  };
  assert.match(
    version5RoadsResultProblem([...baseEntries, otherRoad, {...restriction, feature: noVia}]),
    /at least one via link/
  );
  const elsewhere = {...restriction.feature, geometry: point([0.5, 0])};
  assert.match(
    version5RoadEditProblem({key: restriction.key, feature: elsewhere}, withEntries(...entries)),
    /stand at one of its via links/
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

test('a drawn road links its ends and its level follows the linked junction', () => {
  const upper = {...firstJunction, feature: {...firstJunction.feature, properties: {...firstJunction.feature.properties, level: 2}}};
  const entries = [street, upper, secondJunction, road];
  const behavior = version5RoadBehaviors[roadsFile];
  const drawn = {
    ...road.feature,
    properties: {...road.feature.properties, startNode: undefined, endNode: undefined}
  };
  const prepared = behavior.prepared(drawn, withEntries(...entries));
  assert.equal(prepared.properties.startNode, 'node/300');
  assert.equal(prepared.properties.endNode, 'node/301');

  const sections = behavior.sections(road.feature, {context: {isPhone: () => false}});
  assert.ok(sections[0].fields.includes('startNode'));
  assert.ok(sections[0].fields.includes('endNode'));
  const controls = behavior.controls({context: withEntries(...entries)});
  assert.equal(typeof controls.startNode, 'function');
  assert.equal(typeof controls.endNode, 'function');
  assert.equal(typeof controls.viaNodes, 'function');
  assert.equal(typeof controls.viaWays, 'function');

  assert.deepEqual(
    behavior.snappedPoint({lngLat: {toArray: () => [0.00001, 0]}}, withEntries(...entries)),
    [0, 0]
  );
  assert.equal(behavior.snappedPoint({lngLat: {toArray: () => [0.00001, 0]}}, withEntries(street)), null);

  assert.match(levelFacts(road, entries).levelKeys, /(^|,)2(,|$)/);
  const joint = jointAt([0, 0], entries);
  assert.equal(jointOnShownLevel(joint, 2, entries), true);
  assert.equal(jointOnShownLevel(joint, 2), false, 'a stored level-2 junction is not ground');
});

test('version 5 replaces the inherited line tools with its own facts', () => {
  const behavior = version5RoadBehaviors[roadsFile];
  assert.equal(behavior.joinsLines, false);
  assert.deepEqual(behavior.tools(street.feature, {}), []);
  assert.deepEqual(behavior.vertexTools(street.feature, 0, {}), []);
  assert.deepEqual(behavior.marks(street.feature), []);
  assert.deepEqual(behavior.marks(firstJunction.feature), []);
  assert.equal(
    drawChoicesOf({id: 'roads', files: [roadsFile]}, {
      bundleVersion: 5,
      layers: {[roadsFile]: {operations: ['add', 'modify', 'delete']}}
    }).find(({label}) => label === 'Add turn rule').shape,
    'Point'
  );
});

test('published roads are replaced only while the roads layer or its edits are on screen', () => {
  const behavior = version5RoadBehaviors[roadsFile];
  const sources = new Map([[roadsFile, {}]]);
  const clean = {workingEntries: () => [], changedFiles: () => []};
  assert.equal(behavior.previewEntries(roadsFile, {session: clean, sources, layer: {id: 'places'}}), null);
  assert.deepEqual(behavior.previewEntries(roadsFile, {session: clean, sources, layer: {id: 'roads'}}), []);
  const changed = {workingEntries: () => [], changedFiles: () => [roadsFile]};
  assert.deepEqual(behavior.previewEntries(roadsFile, {session: changed, sources, layer: {id: 'places'}}), []);
  assert.equal(behavior.previewEntries(roadsFile, {session: clean, sources: new Map(), layer: {id: 'roads'}}), null);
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

test('the contract patterns accept version 5 links without loosening released ones', () => {
  const v5Properties = {
    kind: 'restriction',
    from: 'way/30',
    viaNodes: ['node/300'],
    viaWays: ['way/30']
  };
  const v5Rules = {
    from: {type: 'identifier', pattern: '^((node|way|relation)/[1-9][0-9]*|local:[0-9a-f-]{36})$'},
    viaNodes: {type: 'identifiers', pattern: '^(node/[1-9][0-9]*|local:[0-9a-f-]{36})$'},
    viaWays: {type: 'identifiers', pattern: '^(way/[1-9][0-9]*|local:[0-9a-f-]{36})$'}
  };
  assert.equal(propertyProblem(v5Properties, v5Rules, levels), null);
  assert.match(
    propertyProblem({...v5Properties, viaNodes: ['300']}, v5Rules, levels),
    /viaNodes has an unsupported format/
  );
  // Released bundles keep their reviewed OSM-number check, with no pattern in their rules.
  assert.equal(propertyProblem({from: 300}, {from: {type: 'identifier'}}, levels), null);
  assert.match(propertyProblem({from: 'way/30'}, {from: {type: 'identifier'}}, levels), /OSM number or a local ID/);
});

test('a real import accepts the version 5 via links and turn-rule Point', async () => {
  const before = feature('relation/305', {
    kind: 'restriction',
    restriction: 'no_left_turn',
    from: 'way/30',
    to: 'way/31'
  }, point([1, 0]));
  const after = {
    ...before,
    properties: {...before.properties, viaNodes: ['node/300'], viaWays: ['way/30']}
  };
  const sources = sourcesWith({
    [roadsFile]: [street.feature, firstJunction.feature, secondJunction.feature, road.feature, otherRoad.feature, before]
  });
  const exporting = new EditSession(sources);
  exporting.recordEdit(roadsFile, '5', after);
  const changeset = await buildChangeset(exporting, sources, envelope, v5Rules);
  const importing = new EditSession(sources);
  await importChangeset(changeset, importing, sources, v5Rules, levels);
  const restored = importing.workingFeature(roadsFile, '5');
  assert.deepEqual(restored.properties.viaNodes, ['node/300']);
  assert.deepEqual(restored.properties.viaWays, ['way/30']);
  assert.deepEqual(restored.geometry, point([1, 0]));
});

test('real undo and redo judge the features they restore through the behavior dispatcher', () => {
  const sources = sourcesWith({
    [roadsFile]: [street.feature, firstJunction.feature, secondJunction.feature, road.feature, otherRoad.feature, restriction.feature]
  });
  const session = new EditSession(sources);
  const validate = edits => resultProblemForEdits(edits, behaviorContext(session, session.workingEntries(roadsFile)));
  const renamed = {...street.feature, properties: {...street.feature.properties, name: 'Renamed street'}};
  session.recordEdit(roadsFile, '0', renamed);
  assert.ok(session.undo(roadsFile, validate), 'undo restores the source street, not a change record');
  assert.equal(session.workingFeature(roadsFile, '0').properties.name, 'Main street');
  assert.ok(session.redo(roadsFile, validate), 'redo restores the recorded street, not a change record');
  assert.equal(session.workingFeature(roadsFile, '0').properties.name, 'Renamed street');

  const deleting = new EditSession(sources);
  const validateDeletion = edits =>
    resultProblemForEdits(edits, behaviorContext(deleting, deleting.workingEntries(roadsFile)));
  deleting.recordEdit(roadsFile, '0', null);
  assert.ok(deleting.undo(roadsFile, validateDeletion), 'undo of a deletion restores the baseline feature');
  assert.equal(deleting.workingFeature(roadsFile, '0').properties.name, 'Main street');
});

test('Apply, import, undo and redo judge the whole resulting roads file', () => {
  const session = {baseEntries: () => baseEntries};
  const context = {...withEntries(...baseEntries), session};
  const edits = [{filename: roadsFile, key: road.key, after: road.feature}];
  assert.equal(version5RoadResultProblemForEdits(session, context, edits), null);
  assert.equal(version5RoadBehaviors[roadsFile].resultProblem(edits, context), null);

  const broken = {...road.feature, properties: {...road.feature.properties, streetEntityId: 'way/99'}};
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

  const shared = [street, firstJunction, secondJunction, road, otherRoad];
  assert.deepEqual(version5RoadDeletion(road, withEntries(...shared)).edits, []);
  assert.equal(version5RoadsResultProblem(appliedEntries(shared, [{key: road.key, after: null}])), null);

  const elsewhere = entry('way/40', {kind: 'residential', pathClass: 'city'}, line([5, 0], [6, 0]));
  const rule = entry(
    'relation/306',
    {kind: 'restriction', restriction: 'no_left_turn', from: 'way/40', to: 'way/40', viaNodes: ['node/301']},
    point([6, 0])
  );
  const named = [street, secondJunction, road, elsewhere, rule];
  assert.match(version5RoadDeletion(elsewhere, withEntries(...named)).problem, /turn rule/);

  const atJunction = [street, firstJunction, secondJunction, road, elsewhere, rule];
  assert.match(version5RoadDeletion(road, withEntries(...atJunction)).problem, /turn rule/);
});

test('a turn rule connects its roads through its via links', () => {
  const viaJunction = entry('node/2', {kind: 'junction', junctionKind: 'crossing', level: 0}, point([1, 0]));
  const fromRoad = entry(
    'way/10',
    {kind: 'residential', pathClass: 'city', endNode: 'node/2'},
    line([0, 0], [1, 0])
  );
  const atVia = entry('way/11', {kind: 'residential', pathClass: 'city', endNode: 'node/2'}, line([2, 0], [1, 0]));
  const rule = entry(
    'relation/1',
    {kind: 'restriction', restriction: 'no_left_turn', from: 'way/10', to: 'way/11', viaNodes: ['node/2']},
    point([1, 0])
  );
  assert.equal(version5RoadsResultProblem([viaJunction, fromRoad, atVia, rule]), null);

  const detached = {
    ...atVia,
    feature: {...atVia.feature, properties: {...atVia.feature.properties, endNode: undefined}, geometry: line([10, 0], [11, 0])}
  };
  assert.match(
    version5RoadsResultProblem([viaJunction, fromRoad, detached, rule]),
    /both roads of a turn must end at its via junction/i
  );

  const viaWay = entry(
    'way/20',
    {kind: 'residential', pathClass: 'city', startNode: 'node/20'},
    line([1, 0], [2, 0])
  );
  const pathJunction = entry('node/20', {kind: 'junction', junctionKind: 'stop', level: 0}, point([1, 0]));
  const farFrom = entry('way/21', {kind: 'residential', pathClass: 'city'}, line([10, 0], [11, 0]));
  const farTo = entry('way/22', {kind: 'residential', pathClass: 'city'}, line([12, 0], [13, 0]));
  const wayRule = entry(
    'relation/2',
    {kind: 'restriction', restriction: 'no_left_turn', from: 'way/21', to: 'way/22', viaWays: ['way/20']},
    point([1, 0])
  );
  assert.match(
    version5RoadsResultProblem([pathJunction, viaWay, farFrom, farTo, wayRule]),
    /through its via ways/i
  );

  const joinedFrom = {...farFrom, feature: {...farFrom.feature, geometry: line([0, 0], [1, 0])}};
  const joinedTo = {...farTo, feature: {...farTo.feature, geometry: line([2, 0], [3, 0])}};
  assert.equal(version5RoadsResultProblem([pathJunction, viaWay, joinedFrom, joinedTo, wayRule]), null);
});

test('a via-way rule must reach the far end of its chain', () => {
  const junction = entry('node/1', {kind: 'junction', junctionKind: 'stop', level: 0}, point([1, 0]));
  const viaWay = entry(
    'way/1',
    {kind: 'residential', pathClass: 'city', startNode: 'node/1'},
    line([1, 0], [2, 0])
  );
  const from = entry('way/2', {kind: 'residential', pathClass: 'city'}, line([2, 0], [3, 0]));
  const to = entry('way/3', {kind: 'residential', pathClass: 'city'}, line([3, 0], [4, 0]));
  const rule = entry(
    'relation/1',
    {kind: 'restriction', restriction: 'no_left_turn', from: 'way/2', to: 'way/3', viaWays: ['way/1']},
    point([1, 0])
  );
  assert.match(
    version5RoadsResultProblem([junction, viaWay, from, to, rule]) ?? '',
    /through its via ways/i
  );
});

test('a one-way via path joins its roads and holds the rule Point', () => {
  const junction = entry('node/1', {kind: 'junction', junctionKind: 'stop', level: 0}, point([1, 0]));
  const viaWay = entry(
    'way/1',
    {kind: 'residential', pathClass: 'city', startNode: 'node/1'},
    line([1, 0], [2, 0])
  );
  const from = entry('way/2', {kind: 'residential', pathClass: 'city'}, line([0, 0], [1, 0]));
  const to = entry('way/3', {kind: 'residential', pathClass: 'city'}, line([2, 0], [3, 0]));
  const rule = entry(
    'relation/1',
    {kind: 'restriction', restriction: 'no_left_turn', from: 'way/2', to: 'way/3', viaWays: ['way/1']},
    point([1, 0])
  );
  assert.equal(version5RoadsResultProblem([junction, viaWay, from, to, rule]), null);
});

test('a two-way via chain joins its roads and holds the rule Point', () => {
  const junction = entry('node/2', {kind: 'junction', junctionKind: 'crossing', level: 0}, point([2, 0]));
  const firstVia = entry(
    'way/1',
    {kind: 'residential', pathClass: 'city', endNode: 'node/2'},
    line([1, 0], [2, 0])
  );
  const secondVia = entry(
    'way/2',
    {kind: 'residential', pathClass: 'city', startNode: 'node/2'},
    line([2, 0], [3, 0])
  );
  const from = entry('way/3', {kind: 'residential', pathClass: 'city'}, line([0, 0], [1, 0]));
  const to = entry('way/4', {kind: 'residential', pathClass: 'city'}, line([3, 0], [4, 0]));
  const rule = entry(
    'relation/1',
    {kind: 'restriction', restriction: 'no_left_turn', from: 'way/3', to: 'way/4', viaWays: ['way/1', 'way/2']},
    point([2, 0])
  );
  assert.equal(version5RoadsResultProblem([junction, firstVia, secondVia, from, to, rule]), null);
});

test('via ways that do not form one chain are rejected', () => {
  const junction = entry('node/1', {kind: 'junction', junctionKind: 'stop', level: 0}, point([1, 0]));
  const firstVia = entry(
    'way/1',
    {kind: 'residential', pathClass: 'city', startNode: 'node/1'},
    line([1, 0], [2, 0])
  );
  const secondVia = entry('way/2', {kind: 'residential', pathClass: 'city'}, line([5, 0], [6, 0]));
  const from = entry('way/3', {kind: 'residential', pathClass: 'city'}, line([0, 0], [1, 0]));
  const to = entry('way/4', {kind: 'residential', pathClass: 'city'}, line([2, 0], [3, 0]));
  const rule = entry(
    'relation/1',
    {kind: 'restriction', restriction: 'no_left_turn', from: 'way/3', to: 'way/4', viaWays: ['way/1', 'way/2']},
    point([1, 0])
  );
  assert.match(
    version5RoadsResultProblem([junction, firstVia, secondVia, from, to, rule]) ?? '',
    /form one chain/i
  );
});

test('a via-way rule Point must stand at a junction on its path', () => {
  const viaWay = entry('way/1', {kind: 'residential', pathClass: 'city'}, line([1, 0], [2, 0]));
  const from = entry('way/2', {kind: 'residential', pathClass: 'city'}, line([0, 0], [1, 0]));
  const to = entry('way/3', {kind: 'residential', pathClass: 'city'}, line([2, 0], [3, 0]));
  const rule = entry(
    'relation/1',
    {kind: 'restriction', restriction: 'no_left_turn', from: 'way/2', to: 'way/3', viaWays: ['way/1']},
    point([1, 0])
  );
  assert.match(
    version5RoadsResultProblem([viaWay, from, to, rule]) ?? '',
    /junction on its via path/i
  );
});

test('deleting a road keeps a junction where a turn rule stands', () => {
  const junction = entry('node/2', {kind: 'junction', junctionKind: 'crossing', level: 0}, point([1, 0]));
  const onlyRoad = entry('way/10', {kind: 'residential', endNode: 'node/2'}, line([0, 0], [1, 0]));
  const viaWay = entry('way/11', {kind: 'residential'}, line([1, 0], [2, 0]));
  const fromRoad = entry('way/12', {kind: 'residential'}, line([3, 0], [2, 0]));
  const toRoad = entry('way/13', {kind: 'residential'}, line([1, 0], [4, 0]));
  const rule = entry(
    'relation/1',
    {kind: 'restriction', restriction: 'no_left_turn', from: 'way/12', to: 'way/13', viaWays: ['way/11']},
    point([1, 0])
  );
  const entries = [junction, onlyRoad, viaWay, fromRoad, toRoad, rule];
  assert.equal(version5RoadsResultProblem(entries), null);

  const deletion = version5RoadDeletion(onlyRoad, withEntries(...entries));
  assert.match(deletion.problem, /turn rule/);
  assert.equal(deletion.edits?.length ?? 0, 0, 'the junction the rule stands at is not removed with the road');

  const withoutRoad = entries.filter(current => current !== onlyRoad);
  assert.match(version5RoadDeletion(junction, withEntries(...withoutRoad)).problem, /turn rule/);
});

test('a junction Point is shown on its own stored level', () => {
  const upperJunction = entry(
    'node/400',
    {kind: 'junction', junctionKind: 'crossing', level: 2},
    point([9, 9])
  );
  assert.deepEqual(levelsOf(upperJunction.feature, [upperJunction]), [2]);
  assert.deepEqual(levelFacts(upperJunction, [upperJunction]), {levelKeys: ',2,', ownLevel: 2});
  assert.equal(entryOnShownLevel(upperJunction, 2, [upperJunction]), true);
  assert.equal(entryOnShownLevel(upperJunction, 0, [upperJunction]), false);
});

const splitRoadParts = (entityId, parts) =>
  parts.map(({key, entityPart, properties, geometry}) => ({
    filename: roadsFile,
    key,
    feature: {
      type: 'Feature',
      properties: {entityId, entityPart, ...properties},
      geometry
    }
  }));

test('a via-node rule accepts a road split into parts at each end', () => {
  const viaJunction = entry('node/2', {kind: 'junction', junctionKind: 'crossing', level: 0}, point([1, 0]));
  const [fromFirst, fromSecond] = splitRoadParts('way/10', [
    {
      key: 'way/10-1',
      entityPart: 1,
      properties: {kind: 'residential', pathClass: 'city'},
      geometry: line([-1, 0], [0, 0])
    },
    {
      key: 'way/10-2',
      entityPart: 2,
      properties: {kind: 'residential', pathClass: 'city', endNode: 'node/2'},
      geometry: line([0, 0], [1, 0])
    }
  ]);
  const [toFirst, toSecond] = splitRoadParts('way/11', [
    {
      key: 'way/11-1',
      entityPart: 1,
      properties: {kind: 'residential', pathClass: 'city', startNode: 'node/2'},
      geometry: line([1, 0], [2, 0])
    },
    {
      key: 'way/11-2',
      entityPart: 2,
      properties: {kind: 'residential', pathClass: 'city'},
      geometry: line([2, 0], [3, 0])
    }
  ]);
  const rule = entry(
    'relation/1',
    {kind: 'restriction', restriction: 'no_left_turn', from: 'way/10', to: 'way/11', viaNodes: ['node/2']},
    point([1, 0])
  );
  assert.equal(
    version5RoadsResultProblem([viaJunction, fromFirst, fromSecond, toFirst, toSecond, rule]),
    null
  );
});

test('a via-way rule accepts a via way split into parts through its chain', () => {
  const viaJunction = entry('node/20', {kind: 'junction', junctionKind: 'stop', level: 0}, point([1, 0]));
  const [viaFirst, viaSecond] = splitRoadParts('way/20', [
    {
      key: 'way/20-1',
      entityPart: 1,
      properties: {kind: 'residential', pathClass: 'city', startNode: 'node/20'},
      geometry: line([1, 0], [1.5, 0])
    },
    {
      key: 'way/20-2',
      entityPart: 2,
      properties: {kind: 'residential', pathClass: 'city'},
      geometry: line([1.5, 0], [2, 0])
    }
  ]);
  const fromRoad = entry('way/21', {kind: 'residential', pathClass: 'city'}, line([0, 0], [1, 0]));
  const toRoad = entry('way/22', {kind: 'residential', pathClass: 'city'}, line([2, 0], [3, 0]));
  const rule = entry(
    'relation/2',
    {kind: 'restriction', restriction: 'no_left_turn', from: 'way/21', to: 'way/22', viaWays: ['way/20']},
    point([1, 0])
  );
  assert.equal(version5RoadsResultProblem([viaJunction, viaFirst, viaSecond, fromRoad, toRoad, rule]), null);
});

test('deleting one part of a split road is allowed while another part remains, and the last part is refused', () => {
  const viaJunction = entry('node/2', {kind: 'junction', junctionKind: 'crossing', level: 0}, point([1, 0]));
  const [fromFirst, fromSecond] = splitRoadParts('way/10', [
    {
      key: 'way/10-1',
      entityPart: 1,
      properties: {kind: 'residential', pathClass: 'city'},
      geometry: line([-1, 0], [0, 0])
    },
    {
      key: 'way/10-2',
      entityPart: 2,
      properties: {kind: 'residential', pathClass: 'city', endNode: 'node/2'},
      geometry: line([0, 0], [1, 0])
    }
  ]);
  const toRoad = entry(
    'way/11',
    {kind: 'residential', pathClass: 'city', startNode: 'node/2'},
    line([1, 0], [2, 0])
  );
  const rule = entry(
    'relation/1',
    {kind: 'restriction', restriction: 'no_left_turn', from: 'way/10', to: 'way/11', viaNodes: ['node/2']},
    point([1, 0])
  );
  const entries = [viaJunction, fromFirst, fromSecond, toRoad, rule];
  assert.equal(version5RoadsResultProblem(entries), null);

  const deleteFirst = version5RoadDeletion(fromFirst, withEntries(...entries));
  assert.equal(deleteFirst.problem ?? null, null);

  const remaining = entries.filter(current => current.key !== fromFirst.key);
  assert.equal(version5RoadsResultProblem(remaining), null);

  const deleteLast = version5RoadDeletion(fromSecond, withEntries(...remaining));
  assert.match(deleteLast.problem ?? '', /turn rule/);
});
