import test from 'node:test';
import assert from 'node:assert/strict';
import {behaviorContextOf, lineOf, pointAt, sessionWith, sourceFeature} from '../../../tests/session-support.mjs';
import {entryOnShownLevel, jointOnShownLevel, layerJoints, levelFacts, levelsOfRoadEnds} from './layer-joints.js';

const start = [19.25, 42.44];
const end = [19.26, 42.44];
const everything = [19.2, 42.4, 19.3, 42.5];

const roadFeature = (entityId, {nodes: [startNode, endNode] = [], ...properties} = {}) =>
  sourceFeature(entityId, {kind: 'residential', ...properties, startNode, endNode}, lineOf(start, end));
const entryFor = feature => ({filename: 'roads.geojson', key: feature.properties.entityId, feature});
const roadOn = level => entryFor(roadFeature('way/1', {layer: String(level), nodes: ['node/1', 'node/2']}));
const levelsOfNodes = levels => node => levels[node] ?? 0;
const jointOf = (...levels) => ({members: levels.map(level => ({entry: roadOn(level)})), groups: []});
const crossing = entryFor(sourceFeature('node/5', {kind: 'junction', junctionKind: 'crossing'}, pointAt(start)));

test('one shown level keeps only the roads on it, and files without levels stay', () => {
  const [ground, below] = [roadOn(0), roadOn(-1)];
  // The ends of the road below are there too.
  const levelOfNode = levelsOfNodes({'node/1': -1, 'node/2': -1});
  const light = {filename: 'lights.geojson', key: '0', feature: {properties: {}}};
  assert.equal(entryOnShownLevel(ground, null), true);
  assert.equal(entryOnShownLevel(below, null), true);
  assert.equal(entryOnShownLevel(ground, 0), true);
  assert.equal(entryOnShownLevel(below, 0, levelOfNode), false);
  assert.equal(entryOnShownLevel(below, -1, levelOfNode), true);
  assert.equal(entryOnShownLevel(crossing, 0), true, 'a crossing is kept with the ground');
  assert.equal(entryOnShownLevel(crossing, -1), false, 'a crossing does not follow a road onto another level');
  assert.equal(entryOnShownLevel(light, -1), true, 'a file without levels stays on every level');
});

test('a road that climbs is on the levels of both its ends', () => {
  const ramp = entryFor(roadFeature('way/1', {nodes: ['node/1', 'node/2']}));
  const levelOfNode = levelsOfNodes({'node/2': 1});
  assert.deepEqual([0, 1, 2].map(level => entryOnShownLevel(ramp, level, levelOfNode)), [true, true, false]);
  assert.deepEqual(levelFacts(ramp, levelOfNode), {levelKeys: ',0,1,', ownLevel: 0});
});

test('a joint stays with any road that stays on the shown level', () => {
  const levelOfNode = levelsOfNodes({'node/1': 0, 'node/2': 0});
  const joint = jointOf(0, -1);
  assert.equal(jointOnShownLevel(joint, null, levelOfNode), true);
  assert.equal(jointOnShownLevel(joint, 0, levelOfNode), true);
  assert.equal(jointOnShownLevel(joint, -1, levelOfNode), true);
  assert.equal(jointOnShownLevel(joint, 2, levelOfNode), false);
  assert.equal(jointOnShownLevel({level: -1}, -1), true, 'a crossing joint without members uses its own level');
  assert.equal(jointOnShownLevel({level: -1}, 0), false);
  const alone = {members: [], groups: [{level: 1, members: [], node: 'node/5'}]};
  assert.deepEqual([0, 1].map(level => jointOnShownLevel(alone, level)), [false, true]);
});

test('canonical junction points keep their own level and restrictions stay on the ground', () => {
  const junction = entryFor(sourceFeature('node/5', {kind: 'junction', level: 2}, pointAt(start)));
  const restriction = entryFor(sourceFeature('relation/1', {kind: 'restriction'}));
  assert.deepEqual(levelFacts(junction), {levelKeys: ',2,', ownLevel: 2});
  assert.deepEqual(levelFacts(restriction), {levelKeys: ',0,', ownLevel: 0});
});

test('the levels in view are those of roads and of what is recorded at their ends', () => {
  const session = sessionWith({
    'roads.geojson': [
      roadFeature('way/1', {nodes: ['node/1', 'node/2']}),
      sourceFeature('node/2', {kind: 'junction', level: 1}, pointAt(end))
    ]
  });
  const context = behaviorContextOf(session);
  assert.deepEqual(layerJoints.roads.levels(everything, context).toSorted(), [0, 1]);
  assert.deepEqual(['node/1', 'node/2'].map(levelsOfRoadEnds(context)), [0, 1]);
});
