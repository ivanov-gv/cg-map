import test from 'node:test';
import assert from 'node:assert/strict';
import {junctionBehaviors, junctionEntry, junctionFile} from '../src/layers/roads/layer-junctions.js';
import {originsAfter, movedPoints, startingOrigins} from '../src/geometry/line-origins.js';
import {roadBehaviors} from '../src/layers/roads/layer-roads.js';
import {
  disconnectEdits,
  disconnectProblem,
  joinEdits,
  junctionEdits,
  levelChoiceKey,
  splitEdits
} from '../src/layers/roads/joint-edits.js';
import {
  boundsOf,
  createKeptBox,
  jointAt,
  jointNear,
  jointsIn,
  levelsOf,
  nearestToGround,
  placeKey,
  roadLevel
} from '../src/layers/roads/road-graph.js';
import {ruleOfTurn, turnKey, turnsAt} from '../src/layers/roads/road-junctions.js';
import {at, stepsOf} from './e2e/fixture-city.mjs';
import {
  addedOf,
  afterOf,
  applyEdits,
  contextWith,
  editedJunction,
  editedRoad,
  pointsAt,
  record,
  road,
  roadEntries,
  roadEntry,
  rule
} from './road-support.mjs';

const everything = [19.2, 42.4, 19.3, 42.5];
const drawnId = 'local:11111111-2222-4333-8444-555555555555';
const localId = /^local:/;

const jointOn = (context, east, north) => jointAt(at(east, north), roadEntries(context));
const stepsOfLine = ({geometry}) => geometry.coordinates.map(stepsOf);
const memberOf = (joint, entityId) => joint.members.find(({entry}) => entry.feature.properties.entityId === entityId);
const turnsFrom = (joint, entityId) =>
  turnsAt(joint).find(({from}) => from.member.entry.feature.properties.entityId === entityId);
const turnOnto = ({turns}, entityId) => turns.find(({to}) => to.member.entry.feature.properties.entityId === entityId);
const levelAfter = (edits, node, context) => afterOf(edits, node, context)?.properties.level ?? 0;
const freed = (east, north) => ({freePoints: [placeKey(at(east, north))]});

test('a road has the level of its layer, and its ends that of their nodes', () => {
  // The importer reads no level from a bridge or a tunnel, so the editor may not either.
  assert.deepEqual([{layer: '2'}, {layer: '-1'}, {bridge: 'yes'}, {tunnel: 'yes'}, {}].map(roadLevel), [2, -1, 0, 0, 0]);
  const stairs = road('way/1', [[0, 0], [1, 0]], ['node/1', 'node/2'], {layer: '-1'});
  assert.deepEqual(levelsOf(stairs, node => (node === 'node/1' ? -1 : 0)), [-1, 0]);
  assert.deepEqual([[2, 1], [-2, -1], [-1, 1]].map(nearestToGround), [1, -1, 1]);
});

test('bounds include point geometries in canonical source files', () => {
  const coordinate = at(2, 3);
  assert.deepEqual(boundsOf({geometry: {type: 'Point', coordinates: coordinate}}), [...coordinate, ...coordinate]);
});

test('road records without line geometry keep their canonical level', () => {
  assert.deepEqual(levelsOf(record('node/1', [1, 1], {level: 2})), [2]);
  assert.deepEqual(levelsOf(rule('relation/1', {})), [0]);
});

test('a light where no road has a point is found, moved and taken down, and a turn rule is no joint', () => {
  const context = contextWith(record('node/1', [1, 1], {junctionKind: 'traffic_signals'}), rule('relation/1', {}));
  const joints = jointsIn(everything, roadEntries(context));
  assert.deepEqual(joints.map(({status, members}) => [status, members]), [['alone', []]]);
  const {edits} = editedJunction(context, junctionEntry(at(1, 1)), {to: at(2, 1)});
  assert.deepEqual(stepsOf(afterOf(edits, 'node/1', context).geometry.coordinates), [2, 1]);
  const taken = editedJunction(context, junctionEntry(at(1, 1)), {extras: {furniture: ''}});
  assert.equal(afterOf(taken.edits, 'node/1', context), null);
});

test('roads join where they share a point on one level, at an end or in the middle', () => {
  const context = contextWith(
    road('way/1', [[0, 0], [1, 0], [2, 0]], ['node/1', 'node/2']),
    road('way/2', [[1, 0], [1, 1]], ['node/3', 'node/4']),
    road('way/3', [[1, 1], [2, 1]], ['node/4', 'node/5'])
  );
  const joined = jointOn(context, 1, 0);
  assert.equal(joined.status, 'joined');
  const ends = joined.members.map(({entry, end}) => [entry.feature.properties.entityId, end]);
  assert.deepEqual(ends, [['way/1', null], ['way/2', 'start']]);
  assert.equal(jointOn(context, 2, 1).status, 'deadEnd');
  assert.equal(jointOn(context, 5, 5), null);
});

test('what touches, crosses or nearly meets without joining is found, and a bridge over a street is not', () => {
  const street = road('way/1', [[0, 0], [4, 0]], ['node/1', 'node/2']);
  const statuses = (...others) => {
    const joints = jointsIn(everything, roadEntries(contextWith(street, ...others)));
    return joints.map(({status}) => status).filter(status => !['joined', 'deadEnd'].includes(status));
  };
  const crossing = properties => road('way/2', [[2, -1], [2, 1]], ['node/3', 'node/4'], properties);
  assert.deepEqual(statuses(crossing()), ['crossing']);
  assert.deepEqual(statuses(crossing({bridge: 'yes'})), []);
  assert.deepEqual(statuses(road('way/2', [[2, 0.05], [2, 1]], ['node/3', 'node/4'])), ['near']);
  const above = record('node/3', [4, 0], {level: 1});
  assert.deepEqual(statuses(road('way/2', [[4, 0], [5, 0]], ['node/3', 'node/4']), above), ['apart']);
  assert.deepEqual(statuses(road('way/2', [[4, 0], [5, 0]], ['node/2', 'node/4'])), []);
});

test('turns go from every arm someone may arrive on to every arm they may leave on', () => {
  const context = contextWith(
    road('way/1', [[0, 0], [1, 0]], ['node/1', 'node/5'], {oneway: 'yes'}),
    road('way/2', [[1, 0], [2, 0]], ['node/5', 'node/2']),
    road('way/3', [[1, 0], [1, 1]], ['node/5', 'node/3'], {kind: 'steps'}),
    road('way/4', [[1, 1], [1, 0]], ['node/3', 'node/5'], {oneway: 'yes'})
  );
  const kinds = turnsAt(jointOn(context, 1, 0)).map(({from, turns}) => [
    from.member.entry.feature.properties.entityId,
    turns.map(({kind}) => kind)
  ]);
  // Nobody drives up the stairs, and the one-way roads are only arrived on.
  assert.deepEqual(kinds, [['way/1', ['straight']], ['way/2', ['uTurn']], ['way/4', ['left']]]);
});

test('a forbidden turn names roads of the editor too, and gives an end without a node that of the junction', () => {
  const context = contextWith(
    road('way/1', [[0, 0], [1, 0]], ['node/1', 'node/12']),
    road(drawnId, [[1, 0], [1, 1]], [undefined, 'node/2'])
  );
  const joint = jointOn(context, 1, 0);
  const group = turnsFrom(joint, 'way/1');
  const choices = {[turnKey(group.from, turnOnto(group, drawnId).to)]: false};
  const {edits} = junctionEdits(joint, joint.coordinate, choices, context);
  const [{properties}] = addedOf(edits, 'restriction');
  const {restriction, from, to, viaNodes} = properties;
  assert.deepEqual([restriction, from, to, viaNodes], ['no_left_turn', 'way/1', drawnId, ['node/12']]);
  const {startNode} = afterOf(edits, drawnId, context).properties;
  assert.equal(startNode, 'node/12', 'both roads end at the junction that the rule names');
});

test('a forbidden turn at two unnamed ends gives both roads the one junction the rule names', () => {
  const context = contextWith(road('way/1', [[0, 0], [1, 0]]), road('way/2', [[1, 0], [1, 1]]));
  const joint = jointOn(context, 1, 0);
  const group = turnsFrom(joint, 'way/1');
  const choices = {[turnKey(group.from, turnOnto(group, 'way/2').to)]: false};
  const {edits} = junctionEdits(joint, joint.coordinate, choices, context);
  const {endNode} = afterOf(edits, 'way/1', context).properties;
  assert.match(endNode, localId);
  const {startNode} = afterOf(edits, 'way/2', context).properties;
  assert.equal(startNode, endNode, 'both roads end at the junction the rule names');
  assert.deepEqual(addedOf(edits, 'restriction')[0].properties.viaNodes, [endNode]);
});

test('an allowed turn takes its rule back, and an "only" rule stays', () => {
  const choiceWith = facts => {
    const context = contextWith(
      road('way/1', [[0, 0], [1, 0]], ['node/1', 'node/12']),
      road('way/2', [[1, 0], [1, 1]], ['node/12', 'node/2']),
      rule('relation/1', {from: 'way/1', viaNodes: ['node/12'], ...facts})
    );
    const joint = jointOn(context, 1, 0);
    const group = turnsFrom(joint, 'way/1');
    const {to} = turnOnto(group, 'way/2');
    const restrictions = [roadEntry(context, 'relation/1')];
    const {isForbidden} = ruleOfTurn(restrictions, group.from, to, group.node);
    const {edits} = junctionEdits(joint, joint.coordinate, {[turnKey(group.from, to)]: true}, context);
    return {isForbidden, edits, key: restrictions[0].key};
  };
  const forbidden = choiceWith({to: 'way/2'});
  assert.equal(forbidden.isForbidden, true);
  assert.deepEqual(forbidden.edits, [{filename: 'roads.geojson', key: forbidden.key, after: null}]);
  assert.deepEqual(choiceWith({restriction: 'only_right_turn', to: 'way/9'}).edits, []);
});

const corner = node => [
  road('way/1', [[0, 0], [1, 0]], ['node/1', node]),
  road('way/2', [[1, 0], [1, 1]], [node, 'node/2'])
];

test('a light put up at a junction without a record becomes the node of its roads', () => {
  const context = contextWith(...corner('node/5'));
  const joint = jointOn(context, 1, 0);
  const {edits} = junctionEdits(joint, joint.coordinate, {furniture: 'traffic_signals'}, context);
  const [light] = addedOf(edits, 'junction');
  const {entityId, ...facts} = light.properties;
  assert.deepEqual(facts, {kind: 'junction', junctionKind: 'traffic_signals'});
  assert.deepEqual(light.geometry.coordinates, at(1, 0));
  const ends = [afterOf(edits, 'way/1', context).properties.endNode, afterOf(edits, 'way/2', context).properties.startNode];
  assert.deepEqual(ends, [entityId, entityId]);
});

// The choices of someone at a junction with a light, and what is left of its record.
function litJunction(facts) {
  return (choices, to = at(1, 0)) => {
    const light = record('node/5', [1, 0], {junctionKind: 'traffic_signals', ...facts});
    const context = contextWith(...corner('node/5'), light);
    const {edits} = junctionEdits(jointOn(context, 1, 0), to, choices, context);
    return {edits, light: afterOf(edits, 'node/5', context), context};
  };
}

const factsOf = ({properties: {junctionKind, crossing, traffic_signals}}) => [junctionKind, crossing, traffic_signals];

test('a light is changed and taken down at a junction', () => {
  const lit = litJunction({traffic_signals: 'signal'});
  assert.deepEqual(factsOf(lit({furniture: 'stop'}).light), ['stop', undefined, undefined]);
  assert.equal(lit({furniture: ''}).light, null);
  const named = lit({traffic_signals: 'pedestrian_crossing'}).light;
  assert.deepEqual(factsOf(named), ['traffic_signals', undefined, 'pedestrian_crossing']);
  assert.deepEqual(factsOf(lit({furniture: 'crossing', crossing: 'zebra'}).light), ['crossing', 'zebra', undefined]);
  assert.deepEqual(lit({traffic_signals: 'signal'}).edits, []);
  const both = litJunction({traffic_signals: 'signal', crossing: 'traffic_signals'});
  assert.deepEqual(factsOf(both({traffic_signals: ''}).light), ['traffic_signals', 'traffic_signals', undefined]);
  // What else is known of the place outlives the light.
  const gate = litJunction({entrance: 'main'})({furniture: ''}).light;
  assert.deepEqual([gate.properties.entrance, gate.properties.junctionKind], ['main', undefined]);
});

test('a light is moved with its junction and the roads there', () => {
  const {edits, light, context} = litJunction({})({}, at(1, 0.1));
  assert.deepEqual(light.geometry.coordinates, at(1, 0.1));
  assert.deepEqual(stepsOfLine(afterOf(edits, 'way/1', context)).at(-1), [1, 0.1]);
  assert.deepEqual(stepsOfLine(afterOf(edits, 'way/2', context))[0], [1, 0.1]);
});

test('an end put on another level leaves the junction, and both share one again when they are joined', () => {
  const context = contextWith(...corner('node/12'));
  const joint = jointOn(context, 1, 0);
  const raised = junctionEdits(joint, joint.coordinate, {[levelChoiceKey(memberOf(joint, 'way/2'))]: 1}, context);
  const {startNode} = afterOf(raised.edits, 'way/2', context).properties;
  assert.match(startNode, localId);
  assert.equal(levelAfter(raised.edits, startNode, context), 1);
  assert.equal(afterOf(raised.edits, 'way/1', context), undefined, 'the junction stays with the road that stayed');
  applyEdits(context, raised);
  const apart = jointOn(context, 1, 0);
  assert.equal(apart.status, 'apart');
  applyEdits(context, joinEdits(apart, context));
  assert.equal(jointOn(context, 1, 0).status, 'joined');
  assert.equal(roadEntry(context, 'way/2').feature.properties.startNode, 'node/12');
  assert.equal(roadEntry(context, startNode), undefined, 'nothing is left of the level above');
});

test('roads that pass on different levels are not joined by force', () => {
  const context = contextWith(
    road('way/1', [[0, 0], [1, 0], [2, 0]], ['node/1', 'node/2']),
    road('way/2', [[1, -1], [1, 0], [1, 1]], ['node/3', 'node/4'], {layer: '-1'})
  );
  assert.match(joinEdits(jointOn(context, 1, 0), context).problem, /different levels/);
});

test('an end that nearly meets a road is joined to it, and a crossing becomes a junction', () => {
  const street = road('way/1', [[0, 0], [4, 0]], ['node/1', 'node/2']);
  const near = contextWith(street, road('way/2', [[2, 0.05], [2, 1]], ['node/7', 'node/4']));
  const {edits} = joinEdits(jointNear(at(2, 0.05), roadEntries(near)), near);
  assert.deepEqual(stepsOfLine(afterOf(edits, 'way/1', near)), [[0, 0], [2, 0], [4, 0]]);
  assert.deepEqual(stepsOfLine(afterOf(edits, 'way/2', near)), [[2, 0], [2, 1]]);
  const crossing = contextWith(street, road('way/2', [[2, -1], [2, 1]], ['node/3', 'node/4']));
  const [found] = jointsIn(everything, roadEntries(crossing)).filter(({status}) => status === 'crossing');
  const joined = joinEdits(found, crossing);
  assert.equal(joined.edits.length, 2);
  for (const {after} of joined.edits) assert.deepEqual(stepsOf(after.geometry.coordinates[1]), [2, 0]);
  const [{after}] = joined.edits;
  applyEdits(crossing, joined);
  assert.equal(jointAt(after.geometry.coordinates[1], roadEntries(crossing)).status, 'joined');
});

test('a disconnected end is pulled back and leaves its junction and the rules there, a passing road only its point', () => {
  const context = contextWith(
    road('way/1', [[0, 0], [1, 0]], ['node/1', 'node/12']),
    road('way/2', [[1, -1], [1, 0], [1, 1]], ['node/2', 'node/3']),
    road('way/3', [[1, 0], [2, 0]], ['node/12', 'node/4']),
    rule('relation/1', {restriction: 'no_straight_on', from: 'way/1', to: 'way/3', viaNodes: ['node/12']})
  );
  const joint = jointOn(context, 1, 0);
  const ending = disconnectEdits(memberOf(joint, 'way/1'), context);
  const pulled = afterOf(ending.edits, 'way/1', context);
  assert.ok(stepsOfLine(pulled)[1][0] < 1);
  assert.match(pulled.properties.endNode, localId);
  assert.equal(afterOf(ending.edits, 'relation/1', context), null);
  const passing = disconnectEdits(memberOf(joint, 'way/2'), context);
  assert.deepEqual(stepsOfLine(afterOf(passing.edits, 'way/2', context)), [[1, -1], [1, 1]]);
  assert.equal(passing.edits.length, 1);
});

test('roads are split at a junction in one step, and a rule at the far end follows its half', () => {
  const context = contextWith(
    road('way/1', [[0, 0], [1, 0], [2, 0]], ['node/98', 'node/99']),
    road('way/2', [[1, 0], [1, 1]], ['node/12', 'node/3']),
    rule('relation/1', {restriction: 'no_u_turn', from: 'way/1', to: 'way/1', viaNodes: ['node/99']})
  );
  const {edits, problem} = splitEdits(jointOn(context, 1, 0), context);
  assert.equal(problem, null);
  const [second] = addedOf(edits, 'residential');
  const {entityId, startNode} = second.properties;
  assert.deepEqual([afterOf(edits, 'way/1', context).properties.endNode, startNode], ['node/12', 'node/12']);
  assert.deepEqual(stepsOfLine(second), [[1, 0], [2, 0]]);
  const {from, to} = afterOf(edits, 'relation/1', context).properties;
  assert.deepEqual([from, to], [entityId, entityId]);
});

test('a rule through a road leads through both halves of it, and one that a split would lose stops the split', () => {
  const contextOfRule = (goingOn, facts) =>
    contextWith(
      road('way/1', [[0, 0], [1, 0], [2, 0]], ['node/98', 'node/99']),
      road('way/2', [[0, -1], [0, 0]], ['node/1', 'node/98']),
      goingOn,
      road('way/4', [[1, 0], [1, 1]], ['node/12', 'node/3']),
      rule('relation/1', facts)
    );
  const through = {from: 'way/2', viaWays: ['way/1'], to: 'way/3'};
  const context = contextOfRule(road('way/3', [[2, 0], [2, 1]], ['node/99', 'node/2']), through);
  const {edits} = splitEdits(jointOn(context, 1, 0), context);
  const [second] = addedOf(edits, 'residential');
  assert.deepEqual(afterOf(edits, 'relation/1', context).properties.viaWays, ['way/1', second.properties.entityId]);
  // From this road to itself through itself: no half of it does that.
  const lost = {restriction: 'no_u_turn', from: 'way/1', viaWays: ['way/1'], to: 'way/1'};
  const unclear = contextOfRule(road('way/3', [[2, 0], [2, 1]], ['node/99', 'node/2']), lost);
  assert.match(splitEdits(jointOn(unclear, 1, 0), unclear).problem, /turn rules/);
});

test('joined roads and what stands on the junction go with a moved point, also when points were added', () => {
  const context = contextWith(
    road('way/1', [[0, 0], [1, 0], [2, 0]], ['node/1', 'node/2']),
    road('way/2', [[1, 0], [1, 1]], ['node/3', 'node/4']),
    road('way/3', [[1, 0], [1, -1]], ['node/5', 'node/6']),
    record('node/3', [1, 0], {junctionKind: 'crossing'}),
    record('node/5', [1, 0], {level: -1})
  );
  const {key} = roadEntry(context, 'way/1');
  const origins = [0, null, 1, 2];
  const {edits} = editedRoad(context, key, {coordinates: pointsAt([[0, 0], [0.5, 0], [1, 0.2], [2, 0]]), origins});
  const moved = ['way/2', 'node/3'].map(entityId => roadEntry(context, entityId).key);
  assert.deepEqual(edits.map(edit => edit.key), moved);
  assert.deepEqual(stepsOfLine(afterOf(edits, 'way/2', context))[0], [1, 0.2]);
  assert.deepEqual(stepsOf(afterOf(edits, 'node/3', context).geometry.coordinates), [1, 0.2]);
  // Put where no other road is, so that it joins none.
  const coordinates = pointsAt([[0, 0], [0.5, 0], [1.3, 0.2], [2, 0]]);
  assert.deepEqual(editedRoad(context, key, {coordinates, origins, extras: freed(1, 0)}).edits, []);
});

test('a point that was taken out moves nobody, and one added beside it takes no join', () => {
  const context = contextWith(
    road('way/1', [[0, 0], [1, 0], [2, 0], [3, 0]], ['node/1', 'node/2']),
    road('way/2', [[1, 0], [1, 1]], ['node/3', 'node/4'])
  );
  const {key} = roadEntry(context, 'way/1');
  // The joined point is removed and the next one dragged.
  const removed = editedRoad(context, key, {coordinates: pointsAt([[0, 0], [2, 0.5], [3, 0]]), origins: [0, 2, 3]});
  assert.deepEqual(removed.edits, []);
  // A point is added just before the joined one, which is dragged far.
  const coordinates = pointsAt([[0, 0], [0.9, 0], [1, 5], [2, 0], [3, 0]]);
  const added = editedRoad(context, key, {coordinates, origins: [0, null, 1, 2, 3]});
  assert.deepEqual(stepsOfLine(afterOf(added.edits, 'way/2', context))[0], [1, 5]);
});

test('an end put so close to a point of another road that both look the same gets exactly its place', () => {
  const [longitude, latitude] = at(1, 0);
  const beside = [longitude + 2e-7, latitude];
  const context = contextWith(road('way/1', [[0, 0], [1, 0], [2, 0]], ['node/1', 'node/2']));
  const {own} = editedRoad(context, drawnId, {coordinates: [at(1, 3), beside], properties: {kind: 'path'}});
  // The importer joins equal coordinates alone.
  assert.deepEqual(own.geometry.coordinates[1], at(1, 0));
});

test('origins are followed through a reversal, and through a change whose steps are not known', () => {
  const coordinates = pointsAt([[0, 0], [1, 0], [2, 0]]);
  const origins = startingOrigins({coordinates});
  assert.deepEqual(originsAfter(coordinates, origins, coordinates.toReversed()), [2, 1, 0]);
  assert.deepEqual(originsAfter(coordinates, origins, pointsAt([[0, 0], [1, 1], [2, 0]])), [0, 1, 2]);
  assert.deepEqual(originsAfter(coordinates, origins, pointsAt([[0, 0], [2, 0]])), [0, 2]);
  assert.deepEqual(originsAfter(coordinates, origins, pointsAt([[0, 0], [1, 0], [2, 0], [3, 0]])), [0, 1, 2, null]);
  assert.deepEqual(movedPoints({coordinates}, {coordinates: pointsAt([[0, 0], [2, 0]])}), []);
});

test('a line of two points is followed through a reversal', () => {
  const coordinates = pointsAt([[0, 0], [1, 0]]);
  assert.deepEqual(originsAfter(coordinates, [0, 1], coordinates.toReversed()), [1, 0]);
});

test('a drawn end takes the junction and level it meets, and one taken away gets its own', () => {
  const context = contextWith(
    road('way/1', [[0, 0], [1, 0]], ['node/1', 'node/12']),
    road('way/2', [[4, 0], [6, 0]], ['node/2', 'node/3'], {layer: '1'}),
    road('way/3', [[1, 0], [1, -1]], ['node/12', 'node/4']),
    record('node/12', [1, 0], {level: -1})
  );
  const drawn = editedRoad(context, drawnId, {coordinates: pointsAt([[1, 0], [5, 0]]), properties: {kind: 'path'}});
  const {startNode, endNode} = drawn.own.properties;
  assert.equal(startNode, 'node/12');
  assert.match(endNode, localId);
  assert.equal(levelAfter(drawn.edits, endNode, context), 1, 'the level of the road it is put on');
  const {key} = roadEntry(context, 'way/1');
  const change = {coordinates: pointsAt([[0, 0], [1, 1]])};
  assert.equal(editedRoad(context, key, change).own.properties.endNode, 'node/12', 'the junction moves along');
  const alone = editedRoad(context, key, {...change, extras: freed(1, 0)});
  assert.match(alone.own.properties.endNode, localId);
});

test('a road without its last point ends somewhere else, and the level of the end that is gone goes with it', () => {
  const context = contextWith(
    road('way/1', [[0, 0], [1, 0], [2, 0]], ['node/1', 'node/12']),
    record('node/12', [2, 0], {level: 1})
  );
  const {key} = roadEntry(context, 'way/1');
  const {own, edits} = editedRoad(context, key, {coordinates: pointsAt([[0, 0], [1, 0]]), origins: [0, 1]});
  assert.match(own.properties.endNode, localId);
  assert.equal(levelAfter(edits, own.properties.endNode, context), 0);
  assert.equal(afterOf(edits, 'node/12', context), null);
});

test('a joint dragged onto a bridge or another junction takes everyone to its level and its ID, with their rules', () => {
  const ends = [
    road('way/1', [[0, 0], [1, 0]], ['node/1', 'node/5']),
    road('way/2', [[1, 0], [1, -3]], ['node/5', 'node/2']),
    rule('relation/1', {restriction: 'no_right_turn', from: 'way/1', to: 'way/2', viaNodes: ['node/5']})
  ];
  const draggedIn = context => {
    const {key} = roadEntry(context, 'way/1');
    const {own, edits} = editedRoad(context, key, {coordinates: pointsAt([[0, 0], [2, 0]])});
    return {
      edits,
      node: own.properties.endNode,
      follower: afterOf(edits, 'way/2', context).properties.startNode,
      via: afterOf(edits, 'relation/1', context).properties.viaNodes
    };
  };
  const ontoBridge = contextWith(...ends, road('way/3', [[2, -1], [2, 1]], ['node/6', 'node/7'], {layer: '1'}));
  const bridge = draggedIn(ontoBridge);
  assert.equal(levelAfter(bridge.edits, bridge.node, ontoBridge), 1);
  assert.deepEqual([bridge.follower, bridge.via], [bridge.node, [bridge.node]]);
  assert.deepEqual(stepsOfLine(afterOf(bridge.edits, 'way/3', ontoBridge)), [[2, -1], [2, 0], [2, 1]]);
  const ontoJunction = contextWith(...ends, road('way/3', [[2, 0], [3, 0]], ['node/30', 'node/7']));
  const merged = draggedIn(ontoJunction);
  assert.deepEqual([merged.node, merged.follower, merged.via], ['node/30', 'node/30', ['node/30']]);
});

test('a joint with a passing road is not put on another level', () => {
  const context = contextWith(
    road('way/1', [[0, 0], [1, 0]], ['node/1', 'node/5']),
    road('way/2', [[1, -1], [1, 0], [1, 1]], ['node/2', 'node/3']),
    road('way/3', [[2, -1], [2, 1]], ['node/6', 'node/7'], {layer: '1'})
  );
  const {key} = roadEntry(context, 'way/1');
  assert.match(editedRoad(context, key, {coordinates: pointsAt([[0, 0], [2, 0]])}).problem, /another level/);
});

test('a passing road stays on its level, and what ends at it stays joined to it', () => {
  const context = contextWith(
    road('way/1', [[0, 0], [1, 0], [2, 0]], ['node/1', 'node/2']),
    road('way/2', [[1, 1], [1, 0]], ['node/3', 'node/5']),
    road('way/3', [[0, -1], [2, -1]], ['node/6', 'node/7'], {layer: '1'})
  );
  const {key} = roadEntry(context, 'way/1');
  const {edits, problem} = editedRoad(context, key, {coordinates: pointsAt([[0, 0], [1, -1], [2, 0]])});
  assert.equal(problem, null);
  const follower = afterOf(edits, 'way/2', context);
  assert.equal(follower.properties.endNode, 'node/5');
  assert.deepEqual(stepsOfLine(follower).at(-1), [1, -1]);
  assert.equal(edits.length, 1, 'the bridge above gets no point, and no level is recorded');
});

test('a junction moved onto a road of another level is joined to it there, and to nothing of its old level', () => {
  const context = contextWith(...corner('node/5'), road('way/3', [[2, -1], [2, 1]], ['node/6', 'node/7'], {layer: '1'}));
  const {edits} = editedJunction(context, junctionEntry(at(1, 0)), {to: at(2, 0)});
  assert.deepEqual(stepsOfLine(afterOf(edits, 'way/3', context)), [[2, -1], [2, 0], [2, 1]]);
  const {endNode} = afterOf(edits, 'way/1', context).properties;
  assert.equal(afterOf(edits, 'way/2', context).properties.startNode, endNode);
  assert.equal(levelAfter(edits, endNode, context), 1);
  // Two bridges end there, and a road on the ground passes below them.
  const below = contextWith(
    ...corner('node/5'),
    road('way/3', [[2, 0], [3, 0]], ['node/30', 'node/6']),
    road('way/4', [[2, 0], [3, 1]], ['node/30', 'node/7']),
    record('node/30', [2, 0], {level: 1}),
    road('way/5', [[2, -1], [2, 1]], ['node/8', 'node/9'])
  );
  const onto = editedJunction(below, junctionEntry(at(1, 0)), {to: at(2, 0)}).edits;
  assert.equal(afterOf(onto, 'way/1', below).properties.endNode, 'node/30');
  assert.equal(afterOf(onto, 'way/5', below), undefined, 'the road below gets no point');
});

test('an end with another level chosen leaves its junction when it is dragged, and not when the level is taken back', () => {
  const context = contextWith(...corner('node/5'));
  const {key} = roadEntry(context, 'way/1');
  const coordinates = pointsAt([[0, 0], [1, -1]]);
  const raised = editedRoad(context, key, {coordinates, extras: {levels: {end: 1}}});
  const {endNode} = raised.own.properties;
  assert.match(endNode, localId);
  assert.equal(levelAfter(raised.edits, endNode, context), 1);
  assert.equal(afterOf(raised.edits, 'way/2', context), undefined, 'what it was joined to stays');
  const lowered = editedRoad(context, key, {coordinates, extras: {levels: {end: 0}}});
  assert.equal(lowered.own.properties.endNode, 'node/5');
  assert.deepEqual(stepsOfLine(afterOf(lowered.edits, 'way/2', context))[0], [1, -1]);
});

test('a level taken back does not undo a Disconnect', () => {
  const context = contextWith(...corner('node/5'));
  const {key} = roadEntry(context, 'way/1');
  const change = {coordinates: pointsAt([[0, 0], [1, -1]]), extras: {...freed(1, 0), levels: {end: 0}}};
  const {own, edits} = editedRoad(context, key, change);
  assert.deepEqual(edits, [], 'the end that was disconnected still moves alone');
  assert.match(own.properties.endNode, localId);
});

test('the levels of a joint that is moved are not mixed', () => {
  const context = contextWith(
    road('way/1', [[0, 0], [1, 0]], ['node/1', 'node/5']),
    road('way/2', [[1, 0], [1, 1]], ['node/6', 'node/2']),
    record('node/6', [1, 0], {level: 1}),
    road('way/3', [[2, 0], [2, -1]], ['node/30', 'node/3'])
  );
  applyEdits(context, editedJunction(context, junctionEntry(at(1, 0)), {to: at(2, 0)}));
  const propertiesOf = entityId => roadEntry(context, entityId).feature.properties;
  assert.deepEqual([propertiesOf('way/1').endNode, propertiesOf('way/2').startNode], ['node/30', 'node/6']);
  assert.deepEqual(jointOn(context, 2, 0).groups.map(({level, node}) => [level, node]), [[0, 'node/30'], [1, 'node/6']]);
});

test('a turn forbidden while a junction is moved onto another names the junction it has then', () => {
  const context = contextWith(...corner('node/5'), road('way/3', [[2, 0], [3, 0]], ['node/30', 'node/3']));
  const group = turnsFrom(jointOn(context, 1, 0), 'way/1');
  const extras = {[turnKey(group.from, turnOnto(group, 'way/2').to)]: false};
  const {edits} = editedJunction(context, junctionEntry(at(1, 0)), {to: at(2, 0), extras});
  assert.deepEqual(addedOf(edits, 'restriction').map(({properties}) => properties.viaNodes), [['node/30']]);
});

test('turns forbidden at a junction without an ID name the one that every road there gets', () => {
  const context = contextWith(
    road('way/1', [[0, 0], [1, 0]]),
    road('way/2', [[1, 0], [1, 1]]),
    road('way/3', [[1, 0], [2, 0]])
  );
  const {from, turns} = turnsFrom(jointOn(context, 1, 0), 'way/1');
  const forbidden = turns.filter(({kind}) => kind !== 'uTurn').map(({to}) => [turnKey(from, to), false]);
  const {edits} = editedJunction(context, junctionEntry(at(1, 0)), {extras: Object.fromEntries(forbidden)});
  const [first, second] = addedOf(edits, 'restriction').map(({properties}) => properties.viaNodes);
  assert.deepEqual(first, second);
  const nodes = ['way/1', 'way/2', 'way/3']
    .map(entityId => afterOf(edits, entityId, context).properties)
    .map(({startNode, endNode}) => startNode ?? endNode);
  assert.deepEqual(new Set(nodes), new Set(first), 'every road ends at the junction of the rules');
});

test('one rule of two roads that are split names the new halves of both', () => {
  // A road comes in, another goes out, and both pass a point where they are split.
  const context = contextWith(
    road('way/1', [[0, 0], [1, 0], [2, 0]], ['node/1', 'node/5']),
    road('way/2', [[1, 1], [1, 0], [1, -1], [2, 0]], ['node/2', 'node/5']),
    rule('relation/1', {from: 'way/1', to: 'way/2', viaNodes: ['node/5']})
  );
  const {edits, problem} = splitEdits(jointOn(context, 1, 0), context);
  assert.equal(problem, null);
  const halves = addedOf(edits, 'residential').map(({properties}) => properties.entityId);
  const {from, to} = afterOf(edits, 'relation/1', context).properties;
  assert.deepEqual(new Set([from, to]), new Set(halves));
});

test('a rule of a road that leaves its junction goes, whichever way it leaves', () => {
  const context = contextWith(
    ...corner('node/5'),
    road('way/3', [[1, 0], [2, 0]], ['node/5', 'node/3']),
    rule('relation/1', {from: 'way/1', to: 'way/2', viaNodes: ['node/5']}),
    rule('relation/2', {restriction: 'no_right_turn', from: 'way/2', to: 'way/3', viaNodes: ['node/5']}),
    rule('relation/3', {restriction: 'no_u_turn', from: 'way/1', to: 'way/1', viaNodes: ['node/5']})
  );
  const ruleIds = ['relation/1', 'relation/2', 'relation/3'];
  const deletedRules = edits => ruleIds.filter(entityId => afterOf(edits, entityId, context) === null);
  const joint = jointOn(context, 1, 0);
  // In the panel, as the first road of the joint: the junction stays with the others.
  const choice = {[levelChoiceKey(memberOf(joint, 'way/1'))]: 1};
  const {edits} = junctionEdits(joint, joint.coordinate, choice, context);
  assert.deepEqual(deletedRules(edits), ['relation/1', 'relation/3']);
  assert.deepEqual(['way/2', 'way/3'].map(entityId => afterOf(edits, entityId, context)), [undefined, undefined]);
  // In the form of the road, and by disconnecting it while its points are edited.
  const {key} = roadEntry(context, 'way/1');
  const raised = editedRoad(context, key, {extras: {levels: {end: 1}}});
  assert.deepEqual(deletedRules(raised.edits), ['relation/1', 'relation/3']);
  const pulled = editedRoad(context, key, {coordinates: pointsAt([[0, 0], [0.8, 0]]), extras: freed(1, 0)});
  assert.deepEqual(deletedRules(pulled.edits), ['relation/1', 'relation/3']);
  // When all of them leave together, it is still the same junction.
  const choices = Object.fromEntries(joint.members.map(member => [levelChoiceKey(member), 1]));
  const together = junctionEdits(joint, joint.coordinate, choices, context).edits;
  assert.deepEqual(deletedRules(together), []);
  const {endNode} = afterOf(together, 'way/1', context).properties;
  const startNodes = ['way/2', 'way/3'].map(entityId => afterOf(together, entityId, context).properties.startNode);
  assert.deepEqual(startNodes, [endNode, endNode]);
  for (const entityId of ruleIds) assert.deepEqual(afterOf(together, entityId, context).properties.viaNodes, [endNode]);
});

test('a rule goes when nobody can drive that way any more', () => {
  const context = contextWith(
    ...corner('node/5'),
    rule('relation/1', {from: 'way/1', to: 'way/2', viaNodes: ['node/5']}),
    rule('relation/2', {restriction: 'no_u_turn', from: 'way/2', to: 'way/2', viaNodes: ['node/5']})
  );
  const {edits} = editedRoad(context, roadEntry(context, 'way/2').key, {properties: {oneway: 'yes'}});
  assert.equal(afterOf(edits, 'relation/1', context), undefined, 'the turn onto it is still a turn');
  assert.equal(afterOf(edits, 'relation/2', context), null, 'nobody comes back on a one-way road');
});

test('a level and a turn chosen in one step are both recorded', () => {
  const context = contextWith(...corner('node/5'), road('way/3', [[1, 0], [2, 0]], ['node/5', 'node/3']));
  const joint = jointOn(context, 1, 0);
  const group = turnsFrom(joint, 'way/1');
  const choices = {
    [levelChoiceKey(memberOf(joint, 'way/3'))]: 1,
    [turnKey(group.from, turnOnto(group, 'way/2').to)]: false,
    // A turn onto the road that leaves the level is none any more.
    [turnKey(group.from, turnOnto(group, 'way/3').to)]: false
  };
  const {edits} = junctionEdits(joint, joint.coordinate, choices, context);
  assert.equal(levelAfter(edits, afterOf(edits, 'way/3', context).properties.startNode, context), 1);
  const roadsOfRules = addedOf(edits, 'restriction').map(({properties}) => [properties.from, properties.to]);
  assert.deepEqual(roadsOfRules, [['way/1', 'way/2']]);
});

test('a ring is at its junction once, stays whole, and its turns have rules', () => {
  const ringFacts = {junction: 'roundabout', oneway: 'yes'};
  const context = contextWith(
    road('way/9', [[0, 0], [1, 1], [2, 0], [1, -1], [0, 0]], ['node/5', 'node/5'], ringFacts),
    road('way/1', [[-2, 0], [0, 0]], ['node/1', 'node/5'])
  );
  const joint = jointOn(context, 0, 0);
  const rings = joint.members.map(({entry, isRing}) => [entry.feature.properties.entityId, isRing]);
  assert.deepEqual(rings, [['way/9', true], ['way/1', false]]);
  const ring = roadEntry(context, 'way/9').feature;
  assert.match(disconnectProblem(ring, 0), /ring/);
  const {turns, from} = turnsFrom(joint, 'way/1');
  assert.deepEqual(turns.map(({canRecord}) => canRecord), [true, true]);
  const {edits} = junctionEdits(joint, at(0, 0.2), {[turnKey(from, turns.at(-1).to)]: false}, context);
  const line = stepsOfLine(afterOf(edits, 'way/9', context));
  assert.deepEqual([line[0], line.at(-1)], [[0, 0.2], [0, 0.2]]);
  assert.equal(addedOf(edits, 'restriction').length, 1);
  assert.equal(roadBehaviors.road.marks(ring).length, 1);
});

test('a road cut by the edge of the detailed map is no dead end', () => {
  const context = contextWith(road('way/1', [[0, 0], [1, 0]], ['node/5']));
  assert.deepEqual([jointOn(context, 0, 0).status, jointOn(context, 1, 0).status], ['deadEnd', 'cutOff']);
});

test('a junction records its roads and never itself', () => {
  const context = contextWith(
    road('way/1', [[0, 0], [1, 0]], ['node/1', 'node/5'], {ref: 'A'}),
    road('way/2', [[1, 0], [2, 0]], ['node/5', 'node/2'], {ref: 'B'})
  );
  const behavior = junctionBehaviors[junctionFile];
  const entry = junctionEntry(at(1, 0));
  assert.equal(behavior.title(entry.feature, context), 'A × B');
  assert.deepEqual(behavior.companionEdits({...entry, extras: {}}, context), []);
  const {edits} = editedJunction(context, entry, {to: at(1, 1)});
  assert.deepEqual(edits.map(({key}) => key), ['way/1', 'way/2'].map(entityId => roadEntry(context, entityId).key));
  assert.equal(behavior.isDerived, true);
});

test('a kept wide box is private to its cache and to its question', () => {
  const entries = [];
  const otherEntries = [];
  const reads = [];
  const find = bounds => {
    reads.push(bounds);
    return bounds;
  };
  const wide = [-0.002, -0.002, 1.002, 1.002];
  const cache = createKeptBox();
  const otherCache = createKeptBox();
  const firstWide = cache(entries, [0, 0, 1, 1], find);
  assert.deepEqual(firstWide, wide);
  assert.equal(reads.length, 1);
  assert.strictEqual(cache(entries, [0.1, 0.1, 0.9, 0.9], find), firstWide);
  assert.equal(reads.length, 1, 'a nearby question reuses the wide box');
  cache(otherEntries, [0.1, 0.1, 0.9, 0.9], find);
  assert.equal(reads.length, 2, 'replaced entries read again');
  assert.notStrictEqual(otherCache(entries, [0.1, 0.1, 0.9, 0.9], find), firstWide);
  assert.equal(reads.length, 3, 'another cache never uses the first answer');
  assert.notStrictEqual(cache(entries, [0.1, 0.1, 0.9, 0.9], find, 'other rule'), firstWide);
  assert.equal(reads.length, 4, 'another question of one cache reads again');
  assert.strictEqual(cache(entries, [0.1, 0.1, 0.9, 0.9], find), firstWide);
  assert.equal(reads.length, 4, 'the first question was not overwritten');
});
