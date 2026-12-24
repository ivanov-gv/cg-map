// What the road layer records is applied by the importer of the pinned map-data, which rebuilds the road graph.
import test from 'node:test';
import assert from 'node:assert/strict';
import {bridgeBehaviors} from '../src/layers/roads/layer-bridges.js';
import {junctionEntry} from '../src/layers/roads/layer-junctions.js';
import {disconnectEdits, joinRoadsEdits, levelChoiceKey, splitEdits} from '../src/layers/roads/joint-edits.js';
import {roadBehaviors} from '../src/layers/roads/layer-roads.js';
import {jointAt} from '../src/layers/roads/road-graph.js';
import {turnKey, turnsAt} from '../src/layers/roads/road-junctions.js';
import {at, stepsOf} from './e2e/fixture-city.mjs';
import {importSession, rulesForNewFacts} from './importer.mjs';
import {applyEdits, applyRoad, editedJunction} from './road-support.mjs';
import {behaviorContextOf, citySession, entryOf} from './session-support.mjs';

const roadsFile = 'roads.geojson';
const drawnId = 'local:11111111-2222-4333-8444-555555555555';
const otherDrawnId = 'local:22222222-2222-4333-8444-555555555555';
const sideStreet = 'local:00000000-0000-4000-8000-000000000002';

function roadsOfCity() {
  const city = citySession();
  const context = behaviorContextOf(city.session);
  const jointOn = (east, north) => jointAt(at(east, north), context.entriesOf(roadsFile));
  return {city, context, jointOn, road: entityId => entryOf(city.session, roadsFile, entityId)};
}

// The road file after the import, by identity.
async function importedRoads(city) {
  const {files} = await importSession(city);
  const {features} = files.get(roadsFile);
  return {
    features,
    byId: entityId => features.find(({properties}) => properties.entityId === entityId),
    ofKind: kind => features.filter(({properties}) => properties.kind === kind)
  };
}

test('a joint is moved with both its roads, and stays one node', async () => {
  const {city, context} = roadsOfCity();
  applyEdits(context, editedJunction(context, junctionEntry(at(6, 0)), {to: at(7, 1)}));
  const roads = await importedRoads(city);
  assert.deepEqual(stepsOf(roads.byId('way/30').geometry.coordinates.at(-1)), [7, 1]);
  assert.deepEqual(stepsOf(roads.byId('way/31').geometry.coordinates[0]), [7, 1]);
  assert.equal(roads.byId('way/30').properties.endNode, roads.byId('way/31').properties.startNode);
});

test('a road is split at its crossing, and both halves end at it', async () => {
  const {city, context, jointOn} = roadsOfCity();
  applyEdits(context, splitEdits(jointOn(0, 0), context));
  const roads = await importedRoads(city);
  const halves = roads.features.filter(({properties}) => properties.streetEntityId?.endsWith('1'));
  assert.deepEqual(halves.map(({properties}) => [properties.startNode, properties.endNode]), [
    ['node/300', 'node/40'],
    ['node/40', 'node/301']
  ]);
});

test('two roads are joined into one that ends where the other did', async () => {
  const {city, context, road} = roadsOfCity();
  applyEdits(context, joinRoadsEdits(road('way/30'), road('way/31'), context));
  const roads = await importedRoads(city);
  assert.equal(roads.byId('way/31'), undefined);
  assert.equal(roads.byId('way/30').properties.endNode, 'node/302');
});

test('a road drawn from one road onto two others joins all of them', async () => {
  const {city, context} = roadsOfCity();
  applyRoad(context, drawnId, {coordinates: [at(-6, -6), at(-6, 0), at(-3, 0)], properties: {kind: 'path'}});
  const roads = await importedRoads(city);
  const drawn = roads.byId(drawnId).properties;
  assert.equal(drawn.startNode, 'node/303');
  assert.match(drawn.endNode, /^local:/, 'a new node of its own on the road that passes');
  assert.deepEqual(roads.byId('way/30').geometry.coordinates.map(stepsOf), [[-6, 0], [-3, 0], [0, 0], [6, 0]]);
});

test('an end that is disconnected gets a node of its own', async () => {
  const {city, context, jointOn} = roadsOfCity();
  const side = jointOn(6, 0).members.find(({entry}) => entry.feature.properties.entityId === 'way/31');
  applyEdits(context, disconnectEdits(side, context));
  const roads = await importedRoads(city);
  assert.match(roads.byId('way/31').properties.startNode, /^local:/);
  assert.equal(roads.byId('way/30').properties.endNode, 'node/301');
});

test('a level is given to an end, and to a whole joint', async () => {
  const {city, context, jointOn, road} = roadsOfCity();
  applyRoad(context, road('way/31').key, {extras: {levels: {start: 1}}});
  const farEnd = jointOn(6, -6);
  const choices = {[levelChoiceKey(farEnd.members[0])]: -1};
  applyEdits(context, editedJunction(context, junctionEntry(at(6, -6)), {extras: choices}));
  const roads = await importedRoads(city);
  const levelOf = node => roads.byId(node).properties.level;
  assert.equal(levelOf(roads.byId('way/31').properties.startNode), 1);
  assert.equal(levelOf(roads.byId('way/32').properties.endNode), -1);
});

// The turn from Main street onto Side street, as a choice in the panel of their junction.
function turnChoice(jointOn, isAllowed) {
  const isFromMainStreet = ({from}) => from.member.entry.feature.properties.entityId === 'way/30';
  const {from, turns} = turnsAt(jointOn(6, 0)).find(isFromMainStreet);
  const {to} = turns.find(({kind}) => kind === 'left');
  return {[turnKey(from, to)]: isAllowed};
}

test('a turn is forbidden, follows its junction, and is allowed again', async () => {
  const {city, context, jointOn} = roadsOfCity();
  applyEdits(context, editedJunction(context, junctionEntry(at(6, 0)), {extras: turnChoice(jointOn, false)}));
  const [rule] = (await importedRoads(city)).ofKind('restriction');
  const {restriction, from, to, viaNodes} = rule.properties;
  assert.deepEqual([restriction, from, to, viaNodes], ['no_left_turn', 'way/30', 'way/31', ['node/301']]);

  // On another level the node is a new one, and the rule names it.
  const {members} = jointOn(6, 0);
  const choices = Object.fromEntries(members.map(member => [levelChoiceKey(member), 1]));
  applyEdits(context, editedJunction(context, junctionEntry(at(6, 0)), {extras: choices}));
  const raised = await importedRoads(city);
  assert.deepEqual(raised.ofKind('restriction')[0].properties.viaNodes, [raised.byId('way/30').properties.endNode]);

  applyEdits(context, editedJunction(context, junctionEntry(at(6, 0)), {extras: turnChoice(jointOn, true)}));
  assert.deepEqual((await importedRoads(city)).ofKind('restriction'), []);
});

test('lights are put where roads end and where one passes', async () => {
  const {city, context} = roadsOfCity();
  applyRoad(context, entryOf(city.session, roadsFile, 'way/32').key, {
    coordinates: [at(-6, -6), at(0, -6), at(6, -6)],
    origins: [0, null, 1]
  });
  const light = {extras: {furniture: 'traffic_signals', traffic_signals: 'signal'}};
  applyEdits(context, editedJunction(context, junctionEntry(at(6, 0)), light));
  applyEdits(context, editedJunction(context, junctionEntry(at(0, -6)), light));
  const roads = await importedRoads(city);
  const lights = roads.ofKind('junction').filter(({properties}) => properties.junctionKind === 'traffic_signals');
  assert.deepEqual(lights.map(({geometry}) => stepsOf(geometry.coordinates)).sort(), [[0, -6], [6, 0]]);
  const node = lights.find(({geometry}) => stepsOf(geometry.coordinates)[0] === 6).properties.entityId;
  assert.deepEqual([roads.byId('way/30').properties.endNode, roads.byId('way/31').properties.startNode], [node, node]);
});

test('a street is renamed, and a road gets a new one', async () => {
  const {city, context, road} = roadsOfCity();
  const {session} = city;
  const street = entryOf(session, roadsFile, sideStreet);
  session.recordEdit(roadsFile, street.key, {
    ...street.feature,
    properties: {...street.feature.properties, name: 'Renamed street'}
  });
  const newStreet = {entityId: otherDrawnId, name: 'New street', settlementEntityId: 'node/80'};
  applyRoad(context, road('way/32').key, {properties: {streetEntityId: otherDrawnId}, extras: {newStreet}});
  const roads = await importedRoads(city);
  const nameOfRoad = entityId => roads.byId(roads.byId(entityId).properties.streetEntityId).properties.name;
  assert.deepEqual([nameOfRoad('way/31'), nameOfRoad('way/32')], ['Renamed street', 'New street']);
});

test('a deleted road takes its crossing and its turn rules along', async () => {
  const {city, context, jointOn, road} = roadsOfCity();
  applyEdits(context, editedJunction(context, junctionEntry(at(6, 0)), {extras: turnChoice(jointOn, false)}));
  const main = road('way/30');
  const {edits, message} = roadBehaviors.road.deletion(main, context);
  assert.equal(message, '1 turn rule and 1 crossing or light go with it.');
  applyEdits(context, {edits: [{filename: roadsFile, key: main.key, after: null}, ...edits], problem: null});
  const roads = await importedRoads(city);
  assert.deepEqual([roads.ofKind('junction'), roads.ofKind('restriction')], [[], []]);
});

test('an edit of a road that ends a turn rule says so', async () => {
  const {city, context, jointOn, road} = roadsOfCity();
  applyEdits(context, editedJunction(context, junctionEntry(at(6, 0)), {extras: turnChoice(jointOn, false)}));
  const {companionEdits, appliedNote} = roadBehaviors.road;
  const {key, feature} = road('way/31');
  const noteFor = facts => {
    const change = {key, feature: {...feature, properties: {...feature.properties, ...facts}}, before: feature, origins: null, extras: {}};
    return appliedNote(companionEdits(change, context), context);
  };
  assert.equal(noteFor({surface: 'asphalt'}), null);
  assert.equal(noteFor({oneway: '-1'}), '1 turn rule went with it');
  applyRoad(context, key, {properties: {oneway: '-1'}});
  assert.deepEqual((await importedRoads(city)).ofKind('restriction'), []);
});

const bridgesFile = 'bridges.geojson';
const railwaysFile = 'railways.geojson';
const deck = {type: 'Polygon', coordinates: [[at(3, -1), at(5, -1), at(5, 1), at(3, 1), at(3, -1)]]};

// The format wants to know how a bridge was found, and the import lets no new object say so. When a later version of
// map-data takes new bridges, this fails, and then the Editor can offer to draw one.
test('the pinned importer takes no new bridge, with or without its method', async () => {
  const importBridge = facts => {
    const {city} = roadsOfCity();
    const properties = {entityId: drawnId, kind: 'bridge', name: 'New bridge', ...facts};
    city.session.recordEdit(bridgesFile, drawnId, {type: 'Feature', properties, geometry: deck});
    return importSession(city, rulesForNewFacts);
  };
  await assert.rejects(importBridge({}), /must have required property 'method'/);
  await assert.rejects(importBridge({method: 'traced'}), /method is not editable/);
});

test('a road and a track are put on a changed bridge, and stay when its outline is deleted', async () => {
  const {city, context, road} = roadsOfCity();
  const {session} = city;
  const bridge = entryOf(session, bridgesFile, 'way/33');
  const renamed = {...bridge.feature, properties: {...bridge.feature.properties, name: 'New name'}, geometry: deck};
  session.recordEdit(bridgesFile, bridge.key, renamed);
  applyRoad(context, road('way/30').key, {properties: {bridge: 'yes', bridgeEntityId: 'way/33'}});
  const track = entryOf(session, railwaysFile, 'way/34');
  const facts = {...track.feature.properties, bridge: 'yes', bridgeEntityId: 'way/33', layer: '1', gauge: '760'};
  session.recordEdit(railwaysFile, track.key, {...track.feature, properties: facts});
  const imported = async () => {
    const {files} = await importSession(city);
    const propertiesOf = (filename, entityId) =>
      files.get(filename).features.find(({properties}) => properties.entityId === entityId)?.properties;
    return {
      bridge: propertiesOf(bridgesFile, 'way/33'),
      road: propertiesOf(roadsFile, 'way/30'),
      track: propertiesOf(railwaysFile, 'way/34')
    };
  };

  const linked = await imported();
  assert.equal(linked.bridge.name, 'New name');
  assert.deepEqual([linked.road.bridgeEntityId, linked.track.bridgeEntityId], ['way/33', 'way/33']);
  assert.equal(linked.track.gauge, '760');

  const {edits} = bridgeBehaviors.bridge.deletion(bridge, context);
  session.recordEdits('roads', [{filename: bridgesFile, key: bridge.key, after: null}, ...edits]);
  const alone = await imported();
  assert.deepEqual([alone.bridge, alone.road.bridgeEntityId, alone.track.bridgeEntityId], [undefined, undefined, undefined]);
});
