// Edits of the road graph at one place: joining, disconnecting and splitting what meets there, and everything that is
// chosen in the panel of a junction. Each function returns {edits: [{filename, key, after}], problem}, and what it
// records is whole: roads that join share one node, and every turn rule can still be driven.
import {insertVertex, roundedCoordinate} from '../../geometry/geometry-editing.js';
import {distanceMetres} from '../../geometry/geometry-measures.js';
import {withoutJoin} from '../../geometry/line-joining.js';
import {GraphChanges, newLocalId, nodesOf, withCoordinates} from './graph-changes.js';
import {
  isRing,
  jointAt,
  jointFrom,
  memberAt,
  membersAt,
  nearestToGround,
  placeKey,
  recordsAt,
  roadLevel
} from './road-graph.js';
import {restrictionFor, ruleOfTurn, turnKey, turnsAt} from './road-junctions.js';
import {exactPlace, joinToPlace, moveGroup, touchRoads} from './road-meetings.js';
import {joinedRoad, splitRoad} from './road-shapes.js';
import {canDriveRule, followRules, renameJoinedRoad, renameSplitRoad} from './turn-rules.js';

const roadsFile = 'roads.geojson';
// A road passing this close has a point of its own to join.
const ownPointMetres = 0.5;

const refused = problem => ({edits: [], problem});
const changesOf = context => new GraphChanges(context.entriesOf(roadsFile));

// The edits of everything that was changed, with what follows from it.
export function finishedEdits(changes) {
  changes.dropEmptyRecords();
  followRules(changes);
  return {edits: changes.edits(), problem: null};
}

// --- Taking a road out of a joint

const ringProblem = 'A ring has no end to pull back here. Disconnect the other roads instead.';
const shortProblem = 'This road is too short to be pulled back.';

// Why a road cannot be taken out of a joint at this point, or null.
export function disconnectProblem(feature, index) {
  const isWhereRingBegins = isRing(feature) && (index === 0 || index === feature.geometry.coordinates.length - 1);
  if (isWhereRingBegins) return ringProblem;
  return withoutJoin(feature.geometry, index) ? null : shortProblem;
}

// Takes one road out of a joint. An end is pulled back to a node of its own; a road that passes loses its point.
export function disconnectEdits(member, context) {
  const {entry, index, end, level} = member;
  const problem = disconnectProblem(entry.feature, index);
  if (problem) return refused(problem);
  const changes = changesOf(context);
  const geometry = withoutJoin(entry.feature.geometry, index);
  changes.change(entry, feature => ({...feature, geometry}));
  if (end) changes.joinAt(geometry.coordinates[index], {members: [member], nodes: [], level});
  return finishedEdits(changes);
}

// --- Joining what is there

const passingProblem = 'Roads pass here on different levels. Split one here, or change its layer.';

// Puts every road of a joint on one level. A road that passes decides, because its level is that of the road itself.
function joinLevels({coordinate, members, groups}, context) {
  const passingLevels = [...new Set(members.filter(({end}) => !end).map(({level}) => level))];
  if (passingLevels.length > 1) return refused(passingProblem);
  const level = passingLevels[0] ?? nearestToGround(members.map(member => member.level));
  const changes = changesOf(context);
  changes.joinAt(coordinate, {members, nodes: groups.map(({node}) => node), level});
  return finishedEdits(changes);
}

function withPointAt(feature, coordinate, segmentIndex) {
  const geometry = insertVertex(feature.geometry, {vertexIndex: segmentIndex});
  return withCoordinates(feature, geometry.coordinates.with(segmentIndex + 1, coordinate));
}

// Moves an end onto the road it nearly meets, at a point of that road if there is one close by.
function joinNearMiss({coordinate, groups: [group], missed}, context) {
  const {coordinates} = missed.entry.feature.geometry;
  const known = coordinates.find(point => distanceMetres(point, missed.coordinate) <= ownPointMetres);
  const meeting = known ?? roundedCoordinate(missed.coordinate);
  const changes = changesOf(context);
  moveGroup(changes, group, coordinate, meeting);
  const exceptKeys = new Set(group.members.map(({entry}) => entry.key));
  const {problem} = joinToPlace(changes, group, {coordinate: meeting, exceptKeys}, context);
  if (problem) return refused(problem);
  if (!known) changes.change(missed.entry, feature => withPointAt(feature, meeting, missed.segmentIndex));
  return finishedEdits(changes);
}

function joinCrossing({coordinate, roads: [first, second], segments}, context) {
  // A bridge without a layer is on the ground for the importer, whatever it looks like.
  if (roadLevel(first.feature.properties) !== roadLevel(second.feature.properties)) return refused(passingProblem);
  const meeting = roundedCoordinate(coordinate);
  const changes = changesOf(context);
  changes.change(first, feature => withPointAt(feature, meeting, segments.segmentIndex));
  changes.change(second, feature => withPointAt(feature, meeting, segments.otherSegmentIndex));
  return finishedEdits(changes);
}

const joinByStatus = {apart: joinLevels, near: joinNearMiss, crossing: joinCrossing};

// Joins what touches, nearly touches or crosses here without being joined.
export const joinEdits = (joint, context) => joinByStatus[joint.status](joint, context);

// --- Splitting roads, and joining two into one

// Splits one road that passes at a node. Returns why that cannot be, or null.
function splitMember(changes, {entry, index}, node) {
  const secondId = newLocalId();
  const problem = renameSplitRoad(entry, index, secondId, changes);
  if (problem) return problem;
  const [first, second] = splitRoad(changes.afterOf(entry), index, {node, secondId});
  changes.change(entry, () => first);
  changes.add(secondId, second);
  return null;
}

// The roads of one level that end here get one node with those that are split.
function splitGroup(changes, coordinate, {level, members, node}, passing) {
  const meeting = changes.nodeAt(coordinate, {nodes: [node], level});
  changes.joinAt(coordinate, {members: members.filter(({end}) => end), nodes: [meeting], level});
  for (const member of passing) {
    const problem = splitMember(changes, member, meeting);
    if (problem) return problem;
  }
  return null;
}

// Ends every road that passes here, so that its turns can have rules. One step.
export function splitEdits({coordinate, groups}, context) {
  const changes = changesOf(context);
  for (const group of groups) {
    const passing = group.members.filter(({end}) => !end);
    if (passing.length === 0) continue;
    if (new Set(passing.map(({entry}) => entry.key)).size < passing.length) {
      return refused('A road passes here twice. Split it in Edit points instead.');
    }
    const problem = splitGroup(changes, coordinate, group, passing);
    if (problem) return refused(problem);
  }
  return finishedEdits(changes);
}

// Splits only this road at one of its points.
export function splitRoadEdits({key, feature}, index, context) {
  const coordinate = feature.geometry.coordinates[index];
  const {groups} = jointAt(coordinate, context.entriesOf(roadsFile));
  const isWanted = member => member.entry.key === key && member.index === index;
  const group = groups.find(({members}) => members.some(isWanted));
  const changes = changesOf(context);
  const problem = splitGroup(changes, coordinate, group, group.members.filter(isWanted));
  return problem ? refused(problem) : finishedEdits(changes);
}

const joinedLevelProblem = 'Other roads join here on another level than that of this road. Change its layer first.';

// The end of a road that lies at a place.
const endIndexAt = ({geometry: {coordinates}}, place) =>
  placeKey(coordinates[0]) === placeKey(place) ? 0 : coordinates.length - 1;

// Makes one road of two that meet end to end. The first one goes on and keeps its facts. Where they met it passes from
// then on, at the level of the road.
export function joinRoadsEdits(kept, gone, context) {
  const joined = joinedRoad(kept.feature, gone.feature);
  if (!joined) return refused('These roads do not meet end to end.');
  const {feature: road, meetingIndex} = joined;
  const place = road.geometry.coordinates[meetingIndex];
  const changes = changesOf(context);
  const {level} = memberAt(kept, endIndexAt(kept.feature, place), changes.levelOf);
  const others = membersAt(place, changes.entries, new Set([kept.key, gone.key]));
  const isLosingOthers = roadLevel(road.properties) !== level && others.some(other => other.level === level);
  if (isLosingOthers) return refused(joinedLevelProblem);
  const {entityId} = kept.feature.properties;
  const problem = renameJoinedRoad(entityId, gone.feature.properties.entityId, place, changes);
  if (problem) return refused(problem);
  changes.change(kept, () => road);
  changes.remove(gone);
  return finishedEdits(changes);
}

// --- What is chosen in the panel of a junction

export const levelChoiceKey = ({entry, index}) => `level:${entry.key}/${index}`;

// The nodes that go to each level once some roads left theirs, {level: [node]}: a node stays with the roads that stayed,
// and goes along with the first ones when nobody did.
function nodesByLevel(groups, levelOf) {
  const nodes = new Map();
  for (const {level, members, node} of groups.filter(group => group.node)) {
    const nextLevel = members.some(member => levelOf(member) === level) ? level : levelOf(members[0]);
    nodes.set(nextLevel, [...(nodes.get(nextLevel) ?? []), node]);
  }
  return nodes;
}

function applyLevelChoices(changes, {coordinate, members, groups}, choices) {
  const levelOf = member => choices[levelChoiceKey(member)] ?? member.level;
  const nodes = nodesByLevel(groups.filter(group => group.members.length > 0), levelOf);
  for (const [level, group] of Map.groupBy(members, levelOf)) {
    const hasMoved = group.some(member => member.level !== level);
    if (hasMoved) changes.joinAt(coordinate, {members: group, nodes: nodes.get(level) ?? [], level});
  }
}

// The same roads as they are after the changes, which have not moved any point yet.
function jointAfter({coordinate, members}, changes) {
  const membersAfter = members.map(({entry, index}) =>
    memberAt({...entry, feature: changes.afterOf(entry)}, index, changes.levelOf)
  );
  return jointFrom(coordinate, membersAfter, changes.recordsAt(coordinate));
}

// The joint and the turn rules as the chosen levels leave them: on other levels other roads meet.
function withLevelChoices(joint, choices, context) {
  const changes = changesOf(context);
  applyLevelChoices(changes, joint, choices);
  followRules(changes);
  return {changes, joint: jointAfter(joint, changes), restrictions: changes.restrictions};
}

export function jointWithChoices(joint, choices, context) {
  const {joint: chosen, restrictions} = withLevelChoices(joint, choices, context);
  return {joint: chosen, restrictions};
}

// The facts of what stands at a junction that only one kind has.
const furnitureFacts = ['crossing', 'traffic_signals'];

// What a junction record says once its choices are applied: {junctionKind, crossing, traffic_signals}.
function furnitureAfter(known, choices) {
  // Nothing recorded is no value.
  const kind = (choices.furniture ?? known.junctionKind) || undefined;
  // A source can say both of a crossing with lights. Only another kind makes the facts of the one before wrong.
  const isSameKind = kind === known.junctionKind;
  const kept = isSameKind ? known : {};
  const facts = Object.fromEntries(furnitureFacts.map(name => [name, kept[name]]));
  if (furnitureFacts.includes(kind) && choices[kind] !== undefined) facts[kind] = choices[kind] || undefined;
  return {junctionKind: kind, ...facts};
}

function applyFurnitureChoices(changes, {coordinate, groups}, choices) {
  const isChosen = ['furniture', ...furnitureFacts].some(name => choices[name] !== undefined);
  if (!isChosen) return;
  const [record] = changes.recordsAt(coordinate);
  const place = record ? {node: record.feature.properties.entityId, level: 0} : groups[0];
  changes.setFacts(place, coordinate, furnitureAfter(record?.feature.properties ?? {}, choices));
}

// Takes back the rules of turns that are allowed again. Returns the turns that need a rule, [{restriction, from, to}].
function applyTurnChoices(changes, joint, restrictions, choices) {
  const forbidden = [];
  for (const {from, node, turns} of turnsAt(joint)) {
    for (const {to, kind, canRecord} of turns) {
      const isAllowed = choices[turnKey(from, to)];
      if (isAllowed === undefined || !canRecord) continue;
      const {recorded, onlyRule} = ruleOfTurn(restrictions, from, to, node);
      if (onlyRule || Boolean(recorded) === !isAllowed) continue;
      if (recorded) changes.remove(recorded);
      else forbidden.push({restriction: restrictionFor(kind), from: from.member, to: to.member});
    }
  }
  return forbidden;
}

// Ends of roads that are cut off by the map have no node. They get one for their first rule.
function nameNodes(changes, {coordinate, groups}, forbidden) {
  const isNeeded = ({members}) => forbidden.some(({from}) => members.some(({entry}) => entry.key === from.entry.key));
  for (const {level, members, node} of groups.filter(isNeeded)) changes.joinAt(coordinate, {members, nodes: [node], level});
}

// Adds the rules at the node where their roads are once everything is moved.
function addRules(changes, forbidden) {
  for (const {restriction, from, to} of forbidden) {
    const [startNode, endNode] = nodesOf(changes.afterOf(from.entry));
    const localId = newLocalId();
    const properties = {
      entityId: localId,
      kind: 'restriction',
      restriction,
      from: from.entry.feature.properties.entityId,
      to: to.entry.feature.properties.entityId,
      viaNodes: [from.end === 'start' ? startNode : endNode]
    };
    if (canDriveRule(properties, changes)) changes.add(localId, {type: 'Feature', properties, geometry: null});
  }
}

// Moves everything of a joint. Its levels are not mixed: with several of them each joins only what is on its own.
function moveJoint(changes, {coordinate, members, groups}, place, context) {
  const exceptKeys = new Set(members.map(({entry}) => entry.key));
  const keepsLevel = groups.length > 1;
  for (const group of groups) {
    moveGroup(changes, group, coordinate, place);
    const {problem, level} = joinToPlace(changes, group, {coordinate: place, exceptKeys, keepsLevel}, context);
    if (problem) return problem;
    touchRoads(changes, place, level, exceptKeys);
  }
  return null;
}

// Everything one Apply of a junction records: levels, lights, turns and its place.
export function junctionEdits(joint, coordinate, choices, context) {
  const {changes, joint: chosen, restrictions} = withLevelChoices(joint, choices, context);
  const forbidden = applyTurnChoices(changes, chosen, restrictions, choices);
  nameNodes(changes, chosen, forbidden);
  applyFurnitureChoices(changes, jointAfter(joint, changes), choices);
  const isMoved = placeKey(coordinate) !== placeKey(joint.coordinate);
  if (isMoved) {
    const ownKeys = new Set(joint.members.map(({entry}) => entry.key));
    const place = exactPlace(roundedCoordinate(coordinate), changes.entries, ownKeys);
    const problem = moveJoint(changes, jointAfter(joint, changes), place, context);
    if (problem) return refused(problem);
  }
  addRules(changes, forbidden);
  return finishedEdits(changes);
}

// --- Taking a road away

// What goes with a road: the rules that name it, and the lights and crossings that no other road is at.
export function deletionOfRoad(entry, context) {
  const changes = changesOf(context);
  changes.remove(entry);
  for (const coordinate of entry.feature.geometry.coordinates) {
    const isShared = membersAt(coordinate, changes.entries, new Set([entry.key])).length > 0;
    if (!isShared) recordsAt(coordinate, changes.entries).forEach(record => changes.remove(record));
  }
  const {edits} = finishedEdits(changes);
  return edits.filter(({key}) => key !== entry.key);
}
