import test from 'node:test';
import assert from 'node:assert/strict';
import {roadBehaviors} from '../src/layers/roads/layer-roads.js';
import {jointAt} from '../src/layers/roads/road-graph.js';
import {turnKind, turnRule, turnsAt} from '../src/layers/roads/road-junctions.js';
import {joinedRoad, splitProblem, splitRoad, withJunctionAt} from '../src/layers/roads/road-shapes.js';
import {at, stepsOf} from './e2e/fixture-city.mjs';
import {
  addedOf,
  afterOf,
  contextWith,
  editedRoad,
  pointsAt,
  record,
  road,
  roadEntries,
  roadEntry,
  rule
} from './road-support.mjs';

const drawnId = 'local:11111111-2222-4333-8444-555555555555';
const halfId = 'local:22222222-2222-4333-8444-555555555555';
const [west, centre, east, north] = [[-1, 0], [0, 0], [1, 0], [0, 1]];
const stepsOfLine = ({geometry}) => geometry.coordinates.map(stepsOf);

test('a split keeps the identity on the first half, and both end at the node where the road was cut', () => {
  const whole = road('way/1', [west, centre, east], ['node/11', 'node/12'], {ref: 'M-2'});
  whole.properties.entityPart = 1;
  const [first, second] = splitRoad(whole, 1, {node: 'node/5', secondId: halfId});
  assert.deepEqual(stepsOfLine(first), [west, centre]);
  assert.deepEqual(first.properties, {...whole.properties, endNode: 'node/5'});
  assert.deepEqual(stepsOfLine(second), [centre, east]);
  // A new object has no version and no part of what it was cut from.
  const facts = {kind: 'residential', ref: 'M-2', startNode: 'node/5', endNode: 'node/12'};
  assert.deepEqual(second.properties, {entityId: halfId, ...facts});
  assert.equal(splitProblem(whole, 1), null);
  assert.match(splitProblem(whole, 0), /between the ends/);
});

test('roads join in whichever direction they meet, keeping the nodes of the far ends', () => {
  const first = road('way/1', [west, centre], ['node/11', 'node/12']);
  const {feature, meetingIndex} = joinedRoad(first, road('way/2', [east, centre], ['node/13', 'node/12']));
  assert.deepEqual(stepsOfLine(feature), [west, centre, east]);
  assert.equal(meetingIndex, 1);
  const {entityId, startNode, endNode} = feature.properties;
  assert.deepEqual([entityId, startNode, endNode], ['way/1', 'node/11', 'node/13']);
  const atStart = joinedRoad(
    road('way/1', [centre, east], ['node/12', 'node/13']),
    road('way/2', [centre, west], ['node/12', 'node/11'])
  );
  assert.deepEqual(stepsOfLine(atStart.feature), [west, centre, east]);
  assert.deepEqual([atStart.feature.properties.startNode, atStart.feature.properties.endNode], ['node/11', 'node/13']);
  assert.equal(joinedRoad(first, road('way/2', [east, north])), null);
});

test('a road gets a point where another touches it, and none where it already has one or is too far', () => {
  const crossed = withJunctionAt(road('way/1', [west, east]), at(...centre), 0.2);
  assert.deepEqual(stepsOfLine(crossed), [west, centre, east]);
  assert.equal(withJunctionAt(road('way/1', [west, centre, east]), at(...centre), 0.2), null);
  assert.equal(withJunctionAt(road('way/1', [west, east]), at(...north), 0.2), null);
});

test('turns are named by their angle, and only roads on the same level meet', () => {
  assert.deepEqual([-90, 0, 90, 179].map(turnKind), ['left', 'straight', 'right', 'uTurn']);
  const context = contextWith(
    road('way/1', [west, centre], ['node/1', 'node/5']),
    road('way/2', [centre, east], ['node/5', 'node/2']),
    road('way/3', [north, centre], ['node/3', 'node/5']),
    road('way/4', [centre, [0, -1]], ['node/6', 'node/4']),
    record('node/6', centre, {level: 1})
  );
  const joint = jointAt(at(...centre), roadEntries(context));
  const idOf = ({member}) => member.entry.feature.properties.entityId;
  const {turns} = turnsAt(joint).find(({from}) => idOf(from) === 'way/1');
  assert.deepEqual(
    turns.map(({to, kind}) => [idOf(to), kind]),
    [
      ['way/1', 'uTurn'],
      ['way/2', 'straight'],
      ['way/3', 'left']
    ]
  );
});

test('a drawn road gives the road it touches a point there, on its own level only', () => {
  const context = contextWith(
    road('way/1', [west, centre], ['node/1', 'node/12']),
    road('way/2', [centre, east], ['node/12', 'node/2'])
  );
  const drawn = {coordinates: pointsAt([[0.5, 0], [0.5, 0.5]]), properties: {kind: 'path'}};
  const {edits} = editedRoad(context, drawnId, drawn);
  assert.deepEqual(stepsOfLine(afterOf(edits, 'way/2', context)), [centre, [0.5, 0], east]);
  const raised = editedRoad(context, drawnId, {...drawn, extras: {levels: {start: 1}}});
  assert.equal(afterOf(raised.edits, 'way/2', context), undefined);
  assert.deepEqual(addedOf(raised.edits, 'junction').map(({properties}) => properties.level), [1]);
});

test('an "only" rule forbids the other turns of its junction, and a "no" rule its own turn', () => {
  const rulesOf = facts => roadEntries(contextWith(rule('relation/1', {from: 'way/1', viaNodes: ['node/12'], ...facts})));
  const only = rulesOf({restriction: 'only_straight_on', to: 'way/2'});
  assert.equal(turnRule(only, 'way/1', 'way/2', 'node/12').isForbidden, false);
  assert.equal(turnRule(only, 'way/1', 'way/3', 'node/12').isForbidden, true);
  assert.equal(turnRule(only, 'way/1', 'way/3', 'node/11').isForbidden, false, 'another junction');
  const forbidding = rulesOf({restriction: 'no_left_turn', to: 'way/3'});
  assert.equal(turnRule(forbidding, 'way/1', 'way/3', 'node/12').isForbidden, true);
  assert.equal(turnRule(forbidding, 'way/1', 'way/2', 'node/12').isForbidden, false);
});

// The split tool of a road in the inspector, and what it says or records.
function splitInInspector(context, entityId) {
  const {key, feature} = roadEntry(context, entityId);
  const answers = {problems: [], edits: null};
  const edit = {
    isNew: false,
    key,
    feature,
    extras: {},
    context,
    showProblem: message => answers.problems.push(message),
    hasUnappliedEdit: () => false,
    replaceWith: edits => {
      answers.edits = edits;
    }
  };
  roadBehaviors.road.vertexTools(feature, {vertexIndex: 1}, edit).find(({id}) => id === 'vertex-split').run();
  return answers;
}

test('a split gives a rule at the far end to its half, and is refused while it would lose one', () => {
  const roads = [
    road('way/1', [west, centre, east], ['node/11', 'node/12']),
    road('way/3', [east, [1, 1]], ['node/12', 'node/3'])
  ];
  const atEnd = rule('relation/1', {from: 'way/1', to: 'way/3', viaNodes: ['node/12']});
  const atStart = rule('relation/2', {restriction: 'no_u_turn', from: 'way/1', to: 'way/1', viaNodes: ['node/11']});
  const context = contextWith(...roads, atEnd, atStart);
  const {edits, problems} = splitInInspector(context, 'way/1');
  assert.deepEqual(problems, []);
  const [half] = addedOf(edits, 'residential');
  assert.equal(afterOf(edits, 'relation/1', context).properties.from, half.properties.entityId);
  assert.equal(afterOf(edits, 'relation/2', context), undefined);
  const through = rule('relation/1', {restriction: 'no_u_turn', from: 'way/1', viaWays: ['way/1'], to: 'way/1'});
  const refused = splitInInspector(contextWith(...roads, through), 'way/1');
  assert.match(refused.problems[0], /turn rules that a split would lose/);
  assert.equal(refused.edits, null);
});

test('deleting a road takes its turn rules, which would name a road that is gone', () => {
  const context = contextWith(
    road('way/1', [west, centre], ['node/1', 'node/5']),
    road('way/2', [centre, east], ['node/5', 'node/2']),
    road('way/3', [centre, north], ['node/5', 'node/3']),
    rule('relation/1', {restriction: 'no_straight_on', from: 'way/2', to: 'way/1', viaNodes: ['node/5']}),
    rule('relation/2', {restriction: 'no_right_turn', from: 'way/2', to: 'way/3', viaNodes: ['node/5']})
  );
  const {edits, message} = roadBehaviors.road.deletion(roadEntry(context, 'way/1'), context);
  assert.deepEqual(edits, [{filename: 'roads.geojson', key: roadEntry(context, 'relation/1').key, after: null}]);
  assert.equal(message, '1 turn rule goes with it.');
});
