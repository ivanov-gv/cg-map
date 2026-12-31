// Roads that come to a place, whether an end is drawn there or a whole joint is moved: what they meet, and how both are
// joined. Everything is recorded in the given GraphChanges.
import {placeKey, entriesNear, isRoad, jointAt, levelAtPlace, levelsOfNodes, nearestToGround} from './road-graph.js';
import {withCoordinates} from './graph-changes.js';
import {isSamePoint, withJunctionAt} from './road-shapes.js';

// A point put on another road lies on it up to rounding.
const touchMetres = 0.2;

const levelProblem = 'A road passes here on another level, so these cannot be joined. Disconnect it first.';

// The point that another road has here, when nobody could tell both apart. The importer joins only equal coordinates.
export function exactPlace(coordinate, entries, exceptKeys = new Set()) {
  const others = entriesNear(coordinate, entries).filter(entry => isRoad(entry) && !exceptKeys.has(entry.key));
  const points = others.flatMap(({feature}) => feature.geometry.coordinates);
  return points.find(point => isSamePoint(point, coordinate)) ?? coordinate;
}

const isTouched = ({feature}, coordinate) => withJunctionAt(feature, coordinate, touchMetres) !== null;

// What roads that come to a place meet there: [{level, node, members}]. A road without a point there has no member yet.
function meetingsAt(coordinate, entries, exceptKeys) {
  const joint = jointAt(coordinate, entries, exceptKeys);
  if (joint?.members.length > 0) return joint.groups;
  const levelOfNode = levelsOfNodes(entries);
  const passing = entriesNear(coordinate, entries)
    .filter(entry => isRoad(entry) && !exceptKeys.has(entry.key) && isTouched(entry, coordinate))
    .map(({feature}) => ({level: levelAtPlace(feature, coordinate, levelOfNode), node: null, members: []}));
  return [...(joint?.groups ?? []), ...passing];
}

// Which of them a road joins: the one on the first of these levels that has any, or else the one nearest to the ground.
function chosenMeeting(meetings, levels) {
  if (meetings.length === 0) return null;
  const level = levels.find(candidate => meetings.some(meeting => meeting.level === candidate));
  const chosenLevel = level ?? nearestToGround(meetings.map(meeting => meeting.level));
  const chosen = meetings.filter(meeting => meeting.level === chosenLevel);
  return chosen.find(({node}) => node !== null) ?? chosen[0];
}

// What someone who comes to a place on a level joins there, or null. With keepsLevel it is only what is on that level.
// Otherwise a road goes to the level of what it meets: of its own level first, then of the shown one.
function meetingFor({coordinate, level, keepsLevel, exceptKeys}, {entries}, context) {
  const everyMeeting = meetingsAt(coordinate, entries, exceptKeys);
  const meetings = keepsLevel ? everyMeeting.filter(meeting => meeting.level === level) : everyMeeting;
  return chosenMeeting(meetings, [level, context.shownLevel?.() ?? null]);
}

// The nodes that roads of one level end at, usually one.
const nodesOfGroup = ({node, members}) => [node, ...members.map(member => member.node)];

// Joins the roads that came to a place to what they meet there. group is {level, members, node}, and a level of null takes
// any. Returns {problem} when that cannot be, otherwise {level}, the one they are on then.
export function joinToPlace(changes, group, {coordinate, exceptKeys, keepsLevel = false}, context) {
  const meeting = meetingFor({coordinate, level: group.level, keepsLevel, exceptKeys}, changes, context);
  const level = meeting?.level ?? group.level ?? context.shownLevel?.() ?? 0;
  // The level of a road that passes is that of the road itself.
  if (group.members.some(member => !member.end && member.level !== level)) return {problem: levelProblem};
  changes.joinAt(coordinate, {
    members: [...group.members, ...(meeting?.members ?? [])],
    // What was there comes first: of two equal nodes that one stays.
    nodes: [...(meeting ? nodesOfGroup(meeting) : []), group.node],
    level
  });
  return {level};
}

const withPointMoved = (feature, from, to) =>
  withCoordinates(
    feature,
    feature.geometry.coordinates.map(point => (placeKey(point) === placeKey(from) ? to : point))
  );

// Moves the roads of one level of a joint to a place with what stands there. They are not joined to anything yet.
export function moveGroup(changes, {members, node}, from, to) {
  for (const {entry} of members) changes.change(entry, feature => withPointMoved(feature, from, to));
  changes.moveRecord(node, to);
}

// The other roads get a point at a place, because roads of this level now touch them there.
export function touchRoads(changes, coordinate, level, exceptKeys) {
  const levelOfNode = levelsOfNodes(changes.entries);
  for (const entry of entriesNear(coordinate, changes.entries)) {
    if (!isRoad(entry) || exceptKeys.has(entry.key) || !isTouched(entry, coordinate)) continue;
    if (levelAtPlace(entry.feature, coordinate, levelOfNode) !== level) continue;
    changes.change(entry, feature => withJunctionAt(feature, coordinate, touchMetres) ?? feature);
  }
}
