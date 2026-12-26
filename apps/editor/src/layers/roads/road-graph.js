// The road graph, read from the roads file as the importer reads it. A road ends at a node, named by startNode and endNode,
// and passes the places of its other points. Roads join where they share a place on one level. The level of a node is the
// one of the junction record with its ID, and the ground without one; where a road passes, it is that of its layer.
// Everything here is pure; what changes the graph is in graph-changes.js.
import {distanceMetres, metricOffset, nearestPointOnLine} from '../../geometry/geometry-measures.js';
import {boundsOfPoints} from '../../geometry/ring-facts.js';

const keyDecimals = 6;
// An end this close to another road was probably meant to join it.
const nearMissMetres = 1;
// Lines that share a point touch there up to rounding, which is no crossing.
const touchMetres = 0.3;
const groundLevel = 0;
const bridgeLevel = 1;
const tunnelLevel = -1;

// Two source points this close are written alike, up to the rounding of the sources.
export const pointKey = ([longitude, latitude]) => `${longitude.toFixed(keyDecimals)} ${latitude.toFixed(keyDecimals)}`;

// The importer joins only what has the same coordinate digit for digit, so the graph is keyed by all of it.
export const placeKey = coordinate => coordinate.join(' ');

export const isRoad = ({feature}) => feature.geometry?.type === 'LineString';

// The level of a road between its ends. 0 is the ground.
export const roadLevel = ({layer}) => Number(layer ?? groundLevel);

const isSet = value => value !== undefined && value !== 'no';

// On which level a road is seen to pass over or under others. A bridge without a layer still passes over them.
function crossingLevel({layer, bridge, tunnel}) {
  if (layer !== undefined) return Number(layer);
  if (isSet(bridge)) return bridgeLevel;
  return isSet(tunnel) ? tunnelLevel : groundLevel;
}

export const endNames = {start: 'startNode', end: 'endNode'};

export function endAt(index, pointCount) {
  if (index === 0) return 'start';
  return index === pointCount - 1 ? 'end' : null;
}

export const recordLevel = record => record?.properties.level ?? groundLevel;

const indexByEntries = new WeakMap();

function addTo(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

const emptyIndex = () => ({
  recordByNode: new Map(),
  recordsByPlace: new Map(),
  roadsByNode: new Map(),
  roadsById: new Map(),
  restrictions: []
});

function addToIndex(index, entry) {
  const {properties, geometry} = entry.feature;
  if (isRoad(entry)) {
    addTo(index.roadsById, properties.entityId, entry);
    const nodes = new Set([properties.startNode, properties.endNode].filter(Boolean));
    for (const node of nodes) addTo(index.roadsByNode, node, entry);
  } else if (properties.kind === 'junction') {
    index.recordByNode.set(properties.entityId, entry);
    addTo(index.recordsByPlace, placeKey(geometry.coordinates), entry);
  } else if (properties.kind === 'restriction') {
    index.restrictions.push(entry);
  }
}

// How the objects of the roads file name each other. The session replaces a file's entries as a whole, so the array's
// identity says when the index must be built again.
export function graphIndexOf(entries) {
  if (!indexByEntries.has(entries)) {
    const index = emptyIndex();
    for (const entry of entries) addToIndex(index, entry);
    indexByEntries.set(entries, index);
  }
  return indexByEntries.get(entries);
}

// What tells the level of a node in this state of the roads file.
export function levelsOfNodes(entries) {
  const {recordByNode} = graphIndexOf(entries);
  return node => recordLevel(recordByNode.get(node)?.feature);
}

// The level of a road at one of its points.
export function levelAt({geometry, properties}, index, levelOfNode) {
  const end = endAt(index, geometry.coordinates.length);
  return end ? levelOfNode(properties[endNames[end]]) : roadLevel(properties);
}

// Every level an object is on, for showing one level at a time: a stairway is on those of both its ends.
export function levelsOf({geometry, properties}, levelOfNode) {
  if (geometry?.type === 'Point') return [recordLevel({properties})];
  if (geometry?.type !== 'LineString') return [groundLevel];
  const ends = [properties.startNode, properties.endNode].map(levelOfNode);
  return [...new Set([roadLevel(properties), ...ends])];
}

// The level nearest to the ground, the upper one of two as near.
export const nearestToGround = levels =>
  levels.reduce((nearest, level) => {
    const isNearer = Math.abs(level) < Math.abs(nearest) || (Math.abs(level) === Math.abs(nearest) && level > nearest);
    return isNearer ? level : nearest;
  });

const boundsByFeature = new WeakMap();

// Every point of a line or of the outlines of an area.
const nestedPointLevels = {Polygon: 1, MultiPolygon: 2};
const pointsOf = ({type, coordinates}) =>
  type === 'Point' ? [coordinates] : coordinates.flat(nestedPointLevels[type] ?? 0);

// The box around a line or an area.
export function boundsOf(feature) {
  if (!boundsByFeature.has(feature)) {
    boundsByFeature.set(feature, boundsOfPoints(pointsOf(feature.geometry)));
  }
  return boundsByFeature.get(feature);
}

// The entries whose box reaches into [west, south, east, north]. Boxes are kept, so this stays quick on every move.
export function entriesWithin(entries, [west, south, east, north]) {
  return entries.filter(({feature}) => {
    const {geometry} = feature;
    const isUnfinishedLine = geometry?.type === 'LineString' && geometry.coordinates.length < 2;
    if (!geometry || isUnfinishedLine) return false;
    const [left, bottom, right, top] = boundsOf(feature);
    return left <= east && right >= west && bottom <= north && top >= south;
  });
}

// The box on the map that a finger covers around a place.
export function boundsAround(coordinate, map, pixels = 16) {
  const {x, y} = map.project(coordinate);
  const corners = [map.unproject([x - pixels, y - pixels]), map.unproject([x + pixels, y + pixels])];
  const longitudes = corners.map(({lng}) => lng);
  const latitudes = corners.map(({lat}) => lat);
  return [Math.min(...longitudes), Math.min(...latitudes), Math.max(...longitudes), Math.max(...latitudes)];
}

const metresPerDegree = 111200;

// The box that reaches this far from a place on every side.
export function boundsAroundMetres([longitude, latitude], metres) {
  const north = metres / metresPerDegree;
  const east = north / Math.cos((latitude * Math.PI) / 180);
  return [longitude - east, latitude - north, longitude + east, latitude + north];
}

export const boxAround = ([longitude, latitude], degrees = 0.00005) => [
  longitude - degrees,
  latitude - degrees,
  longitude + degrees,
  latitude + degrees
];

export const entriesNear = (coordinate, entries) => entriesWithin(entries, boxAround(coordinate));

// A road that comes back to where it starts has no ends.
export const isRing = ({geometry: {coordinates}}) =>
  coordinates.length > 3 && placeKey(coordinates[0]) === placeKey(coordinates.at(-1));

// One road at one of its points: {entry, index, end, isRing, level, node}. end is 'start', 'end' or null where the road
// passes, and node is what it ends at. A ring is there once, at the point where its line begins.
export function memberAt(entry, index, levelOfNode) {
  const {geometry, properties} = entry.feature;
  const end = endAt(index, geometry.coordinates.length);
  return {
    entry,
    index,
    end,
    isRing: end !== null && isRing(entry.feature),
    level: levelAt(entry.feature, index, levelOfNode),
    node: end ? properties[endNames[end]] : undefined
  };
}

function membersOf(entry, levelOfNode) {
  if (!isRoad(entry)) return [];
  const {coordinates} = entry.feature.geometry;
  const points = isRing(entry.feature) ? coordinates.slice(0, -1) : coordinates;
  return points.map((_point, index) => memberAt(entry, index, levelOfNode));
}

export const coordinateOf = ({entry, index}) => entry.feature.geometry.coordinates[index];

function membersByPlace(entries, levelOfNode) {
  const members = new Map();
  for (const member of entries.flatMap(entry => membersOf(entry, levelOfNode))) {
    addTo(members, placeKey(coordinateOf(member)), member);
  }
  return members;
}

// Around what is asked for, so that the next questions of a drag find it ready. A new array of entries asks again, as for
// the index above. Each caller keeps its own answer: a road member map and a list of reshapable areas are not
// interchangeable for the same file.
const keptMarginDegrees = 0.002;

const contains = (outer, inner) =>
  outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3];

// Makes a private cache. The scope distinguishes different questions of one kind, such as two editing rules.
export function createKeptBox() {
  const keptByEntries = new WeakMap();
  return (entries, bounds, findWithin, scope = null) => {
    let byScope = keptByEntries.get(entries);
    if (!byScope) {
      byScope = new Map();
      keptByEntries.set(entries, byScope);
    }
    const kept = byScope.get(scope);
    if (kept && contains(kept.bounds, bounds)) return kept.value;
    const [west, south, east, north] = bounds;
    const wideBounds = [
      west - keptMarginDegrees,
      south - keptMarginDegrees,
      east + keptMarginDegrees,
      north + keptMarginDegrees
    ];
    const value = findWithin(wideBounds);
    byScope.set(scope, {bounds: wideBounds, value});
    return value;
  };
}

const keptMembersWithin = createKeptBox();

// The members of every place within bounds, from one wide read of the file.
function membersWithin(entries, bounds) {
  const levelOfNode = levelsOfNodes(entries);
  return keptMembersWithin(entries, bounds, wideBounds =>
    membersByPlace(entriesWithin(entries, wideBounds), levelOfNode)
  );
}

const isLocalNode = node => node.startsWith('local:');

// The node that the roads of one level end at. Where they only pass, it is the junction record that stands on them: a
// crossing in the middle of a road. records are those at this place.
function nodeOfGroup({level, members}, groups, records) {
  const named = members.map(({node}) => node).filter(Boolean);
  if (named.length > 0) return named.find(node => !isLocalNode(node)) ?? named[0];
  const isTaken = ({feature}) =>
    groups.some(group => group.members.some(({node}) => node === feature.properties.entityId));
  const free = records.filter(record => !isTaken(record));
  const standing = free.find(({feature}) => recordLevel(feature) === level) ?? (groups.length === 1 ? free[0] : null);
  return standing?.feature.properties.entityId ?? null;
}

// The roads of a place by level, as [{level, members, node}], the ground first.
function levelGroups(members, records) {
  const membersByLevel = Map.groupBy(members, ({level}) => level);
  const groups = [...membersByLevel].map(([level, groupMembers]) => ({level, members: groupMembers}));
  return groups
    .map(group => ({...group, node: nodeOfGroup(group, groups, records)}))
    .sort((first, second) => Math.abs(first.level) - Math.abs(second.level) || second.level - first.level);
}

// An imported road that is cut by the edge of the detailed map ends there without a node.
const isCutOff = ({entry, end, node}) =>
  end !== null && node === undefined && /^way\//.test(entry.feature.properties.entityId);

function statusOf(members, groups) {
  if (members.length === 0) return 'alone';
  if (groups.length > 1) return 'apart';
  const [first] = members;
  if (members.length > 1 || first.isRing) return 'joined';
  if (first.end === null) return 'passing';
  return isCutOff(first) ? 'cutOff' : 'deadEnd';
}

// A joint of what is at a place, or null where nothing is: {coordinate, members, groups, status}. records are the
// junction records there. One that no road has a point at, such as a light beside a road, is a group without members.
export function jointFrom(coordinate, members, records = []) {
  if (members.length === 0 && records.length === 0) return null;
  const alone = ({feature}) => ({level: recordLevel(feature), members: [], node: feature.properties.entityId});
  const groups = members.length > 0 ? levelGroups(members, records) : records.map(alone);
  return {coordinate, members, groups, status: statusOf(members, groups)};
}

export const recordsAt = (coordinate, entries) =>
  graphIndexOf(entries).recordsByPlace.get(placeKey(coordinate)) ?? [];

// The members of a place, except those of some roads.
export function membersAt(coordinate, entries, exceptKeys = new Set()) {
  const members = membersWithin(entries, boxAround(coordinate)).get(placeKey(coordinate)) ?? [];
  return members.filter(({entry}) => !exceptKeys.has(entry.key));
}

// The joint at a place, or null where nothing is.
export const jointAt = (coordinate, entries, exceptKeys) =>
  jointFrom(coordinate, membersAt(coordinate, entries, exceptKeys), recordsAt(coordinate, entries));

// The joint at a point of a road as it is being edited. ownLevel is the level its end was put on, if any.
export function jointWith({key, feature}, index, entries, ownLevel = null) {
  const own = memberAt({filename: 'roads.geojson', key, feature}, index, levelsOfNodes(entries));
  const coordinate = feature.geometry.coordinates[index];
  const others = membersAt(coordinate, entries, new Set([key]));
  return jointFrom(coordinate, [{...own, level: ownLevel ?? own.level}, ...others], recordsAt(coordinate, entries));
}

// The points of a road that other roads share on the same level.
export function sharedPointsOf({key, feature}, entries) {
  const members = membersWithin(entries, boundsOf(feature));
  const levelOfNode = levelsOfNodes(entries);
  return feature.geometry.coordinates.filter((coordinate, index) => {
    const others = members.get(placeKey(coordinate)) ?? [];
    return others.some(other => other.entry.key !== key && other.level === levelAt(feature, index, levelOfNode));
  });
}

// The road that an end should probably join: one that passes close by on the same level without sharing the place.
export function missedRoad({entry, index, level}, entries, levelOfNode) {
  const coordinate = entry.feature.geometry.coordinates[index];
  const candidates = entriesNear(coordinate, entries).filter(other => isRoad(other) && other.key !== entry.key);
  for (const other of candidates) {
    const nearest = nearestPointOnLine(coordinate, other.feature.geometry.coordinates);
    if (nearest.distanceMetres > nearMissMetres) continue;
    const otherLevel = levelAtPlace(other.feature, nearest.coordinate, levelOfNode);
    if (otherLevel === level) return {entry: other, ...nearest, level: otherLevel};
  }
  return null;
}

// The level of a road where another one comes close: that of its end when it comes close to that.
export function levelAtPlace(feature, coordinate, levelOfNode) {
  const {coordinates} = feature.geometry;
  const lastIndex = coordinates.length - 1;
  const nearEnd = [0, lastIndex].find(index => distanceMetres(coordinate, coordinates[index]) < nearMissMetres);
  return nearEnd === undefined ? roadLevel(feature.properties) : levelAt(feature, nearEnd, levelOfNode);
}

// Where two segments cross between their ends, or null.
function crossingOf(start, end, otherStart, otherEnd) {
  const side = metricOffset(end, start);
  const otherSide = metricOffset(otherEnd, otherStart);
  const between = metricOffset(otherStart, start);
  const divisor = side[0] * otherSide[1] - side[1] * otherSide[0];
  if (divisor === 0) return null;
  const along = (between[0] * otherSide[1] - between[1] * otherSide[0]) / divisor;
  const otherAlong = (between[0] * side[1] - between[1] * side[0]) / divisor;
  const isInner = (fraction, [east, north]) => {
    const length = Math.hypot(east, north);
    return fraction * length > touchMetres && (1 - fraction) * length > touchMetres;
  };
  const isCrossing = isInner(along, side) && isInner(otherAlong, otherSide);
  return isCrossing ? [start[0] + along * (end[0] - start[0]), start[1] + along * (end[1] - start[1])] : null;
}

const mayOverlap = (first, second) =>
  first[0] <= second[2] && first[2] >= second[0] && first[1] <= second[3] && first[3] >= second[1];

const segmentBounds = (start, end) => [
  Math.min(start[0], end[0]),
  Math.min(start[1], end[1]),
  Math.max(start[0], end[0]),
  Math.max(start[1], end[1])
];

function crossingsOfRoads(first, second) {
  const crossings = [];
  const firstPoints = first.feature.geometry.coordinates;
  const secondPoints = second.feature.geometry.coordinates;
  for (let index = 1; index < firstPoints.length; index += 1) {
    const bounds = segmentBounds(firstPoints[index - 1], firstPoints[index]);
    if (!mayOverlap(bounds, boundsOf(second.feature))) continue;
    for (let otherIndex = 1; otherIndex < secondPoints.length; otherIndex += 1) {
      const otherSegment = [secondPoints[otherIndex - 1], secondPoints[otherIndex]];
      if (!mayOverlap(bounds, segmentBounds(...otherSegment))) continue;
      const coordinate = crossingOf(firstPoints[index - 1], firstPoints[index], ...otherSegment);
      if (coordinate) crossings.push({coordinate, segmentIndex: index - 1, otherSegmentIndex: otherIndex - 1});
    }
  }
  return crossings;
}

// Places where two roads of one level cross without sharing a point: {coordinate, status: 'crossing', roads}.
export function unjoinedCrossings(entries) {
  const crossings = [];
  // From west to east, so each road meets only those that begin before it ends.
  const ordered = entries.toSorted((first, second) => boundsOf(first.feature)[0] - boundsOf(second.feature)[0]);
  ordered.forEach((road, index) => {
    const bounds = boundsOf(road.feature);
    const level = crossingLevel(road.feature.properties);
    for (let next = index + 1; next < ordered.length && boundsOf(ordered[next].feature)[0] <= bounds[2]; next += 1) {
      const other = ordered[next];
      if (!mayOverlap(bounds, boundsOf(other.feature)) || crossingLevel(other.feature.properties) !== level) continue;
      for (const {coordinate, ...segments} of crossingsOfRoads(road, other)) {
        crossings.push({coordinate, status: 'crossing', roads: [road, other], segments, level});
      }
    }
  });
  return crossings;
}

export const isWithin = ([longitude, latitude], [west, south, east, north]) =>
  longitude >= west && longitude <= east && latitude >= south && latitude <= north;

// A dead end beside a road that it does not join is worth a look.
function withMissedRoad(joint, entries, levelOfNode) {
  const missed = joint.status === 'deadEnd' ? missedRoad(joint.members[0], entries, levelOfNode) : null;
  return missed ? {...joint, status: 'near', missed} : joint;
}

// A point of one road alone, which neither ends nor begins as a ring there, is no joint.
const isPlainPoint = ({members}) => members.length === 1 && (members[0].end === null || members[0].isRing);

// Every joint in a view: where roads join or end, where they touch or cross without joining, and where a crossing or a
// light stands.
export function jointsIn(bounds, allEntries) {
  const entries = entriesWithin(allEntries, bounds);
  const levelOfNode = levelsOfNodes(allEntries);
  const joints = [];
  for (const members of membersByPlace(entries, levelOfNode).values()) {
    const coordinate = coordinateOf(members[0]);
    if (!isWithin(coordinate, bounds)) continue;
    const records = recordsAt(coordinate, allEntries);
    const joint = jointFrom(coordinate, members, records);
    if (records.length > 0 || !isPlainPoint(joint)) joints.push(withMissedRoad(joint, entries, levelOfNode));
  }
  const crossings = unjoinedCrossings(entries.filter(isRoad));
  return [...joints, ...crossings, ...lonelyRecords(entries, joints)].filter(({coordinate}) => isWithin(coordinate, bounds));
}

// The junction records that no road has a point at.
function lonelyRecords(entries, joints) {
  const places = new Set(joints.map(({coordinate}) => placeKey(coordinate)));
  return entries
    .filter(({feature}) => feature.properties.kind === 'junction' && !places.has(placeKey(feature.geometry.coordinates)))
    .map(record => jointFrom(record.feature.geometry.coordinates, [], [record]));
}

// The joint someone picked, as it stands now. A crossing is no joint yet, so it is found again by its place.
export function jointNear(coordinate, entries) {
  const joint = jointAt(coordinate, entries);
  if (joint) return withMissedRoad(joint, entries, levelsOfNodes(entries));
  const crossings = unjoinedCrossings(entriesNear(coordinate, entries).filter(isRoad));
  return crossings.find(crossing => placeKey(crossing.coordinate) === placeKey(coordinate)) ?? null;
}
