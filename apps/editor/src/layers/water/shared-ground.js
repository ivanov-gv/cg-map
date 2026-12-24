// The ground belongs to one area each: to the land, the sea or a lake, and to one municipality. Their outlines share every
// corner, and the importer refuses a gap or an overlap. So an edit of one outline is made to all that lie beside it, and
// one that they cannot follow is refused here by name.
import {isArea, polygonsOf, ringsOf} from '../../geometry/area-magnet.js';
import {doOverlap} from '../../geometry/area-overlap.js';
import {OpenOutlineError, redrawnArea, withGround, withoutGround} from '../../geometry/area-rings.js';
import {isInside} from '../../geometry/interior-point.js';
import {noChanges, outlineChanges} from '../../geometry/outline-changes.js';
import {areaInTheWay, crossedArea, overlappedArea, sidesWithin} from '../../geometry/outline-checks.js';
import {pointsPutOnSides, withMeetingPoints} from '../../geometry/outline-meeting.js';
import {boundsOfPoints, boundsOfRing, cornerName, cornersOfRing, doBoundsMeet, isWithinBounds} from '../../geometry/ring-facts.js';
import {areasWithChanges, conflictReasons} from '../../geometry/shared-shapes.js';
import {kindOf} from '../../source-data/source-records.js';
import {isSameShape, withFollowedPoints} from '../buildings/moved-shapes.js';
import {objectName, typeLabel} from '../shared/object-names.js';
import {objectTypeOf} from '../shared/object-types.js';
import {waterwaysKeepingShore} from './water-joins.js';

export const surfaceFile = 'surface.geojson';
export const administrativeFile = 'administrative.geojson';

// The importer lets these lie over each other: a pond is mapped in a lake, and a river where it runs through one.
const layeredKinds = new Set(['sea', 'lake', 'river', 'reservoir', 'pond', 'basin', 'water']);

const problems = {
  [conflictReasons.junctionRemoved]: 'More than two outlines meet at this corner, so it cannot be removed.',
  [conflictReasons.nothingLeft]: 'Nothing would be left of the shape beside this one.',
  mapEdge: 'This outline ends at the edge of the map and stays there.',
  noLand: 'No land lies beside it that could take its place.',
  apart: 'The outlines here do not share their corners, so they cannot follow.'
};

const isLand = ({feature}) => kindOf(feature) === 'land';
const isLayeredWater = ({feature}) => layeredKinds.has(kindOf(feature));

const areasByEntries = new WeakMap();

// The areas of a file. The session replaces a file's entries as a whole, so they are found once.
function areasOf(filename, context) {
  const entries = context.entriesOf(filename);
  if (!areasByEntries.has(entries)) {
    areasByEntries.set(entries, entries.filter(({feature}) => isArea(feature.geometry)));
  }
  return areasByEntries.get(entries);
}

const mapEdgesByAreas = new WeakMap();

// Together the areas of the surface fill a rectangle, which is all of the map: [west, south, east, north].
function mapEdgesOf(surfaceAreas) {
  if (!mapEdgesByAreas.has(surfaceAreas)) {
    const corners = surfaceAreas.flatMap(({feature}) =>
      ringsOf(feature.geometry).flatMap(ring => {
        const [west, south, east, north] = boundsOfRing(ring);
        return [[west, south], [east, north]];
      })
    );
    mapEdgesByAreas.set(surfaceAreas, boundsOfPoints(corners));
  }
  return mapEdgesByAreas.get(surfaceAreas);
}

export const offMapProblem = 'Draw it inside the edges of the map.';

const pointsOf = geometry => (isArea(geometry) ? ringsOf(geometry).flat() : geometry.coordinates);

// Whether a line or an area of water reaches out of the map, where the importer has no ground for it.
export const isOffMap = (geometry, context) =>
  !isWithinBounds(boundsOfPoints(pointsOf(geometry)), mapEdgesOf(areasOf(surfaceFile, context)));

// The edges of the map that a point is on, as positions in its box.
const edgesAt = (point, mapEdges) => [0, 1, 2, 3].filter(edge => point[edge % 2] === mapEdges[edge]);

// What is on the edge of the map stays on it, or the map would have a gap there.
function leavesMapEdge({moved, added, removed}, mapEdges) {
  const pointNamed = name => name.split(',').map(Number);
  const isOnEdgesOf = (point, edges) => edges.every(edge => point[edge % 2] === mapEdges[edge]);
  const sharedEdges = (first, second) => edgesAt(first, mapEdges).filter(edge => isOnEdgesOf(second, [edge]));
  const isMovedOff = [...moved].some(([name, target]) => !isOnEdgesOf(target, edgesAt(pointNamed(name), mapEdges)));
  const isBentOff = [...added].some(([start, byEnd]) =>
    [...byEnd].some(([end, points]) => {
      const edges = sharedEdges(pointNamed(start), pointNamed(end));
      return points.some(point => !isOnEdgesOf(point, edges));
    })
  );
  const isCutOff = [...removed].some(([name, neighbours]) => {
    const edges = edgesAt(pointNamed(name), mapEdges);
    return neighbours.some(neighbour => !isOnEdgesOf(pointNamed(neighbour), edges));
  });
  return isMovedOff || isBentOff || isCutOff;
}

const nameOf = ({filename, feature}) => {
  const name = objectName(feature, filename);
  const type = objectTypeOf(filename, feature);
  return name === 'Unnamed' ? `the ${typeLabel(type).toLowerCase()} beside it` : name;
};

// Water that something lies over is not beside it.
const waterName = entry => (objectName(entry.feature, entry.filename) === 'Unnamed' ? 'other water' : nameOf(entry));

// A key is only unique within its file.
const isSameEntry = (entry, other) => entry.filename === other.filename && entry.key === other.key;

// Neighbours share the sides of the edited outline, so where that crosses itself they are in the way as well.
function crossingProblem(inTheWay, state, change) {
  const isOwn = ({entry}) => isSameEntry(entry, change);
  const isCrossingItself =
    isOwn({entry: inTheWay}) || areaInTheWay(state.all.filter(isOwn), state.changed.filter(isOwn)) !== undefined;
  return isCrossingItself ? 'The outline would cross itself here.' : `The outline would run into ${nameOf(inTheWay)} here.`;
}

// The areas of a file while an edit is worked out: what each has become, and which rings changed.
class ChangedAreas {
  #entries;
  #geometries = new Map();
  changed = [];

  constructor(entries) {
    this.#entries = entries;
  }

  // Everything as it is now, [{entry, geometry}]. An area without any ground left is gone.
  get all() {
    return this.#entries
      .map(entry => ({entry, geometry: this.geometryOf(entry)}))
      .filter(({geometry}) => geometry);
  }

  geometryOf(entry) {
    return this.#geometries.has(entry) ? this.#geometries.get(entry) : entry.feature.geometry;
  }

  setGeometry(entry, geometry) {
    if (geometry !== this.geometryOf(entry)) this.#geometries.set(entry, geometry);
  }

  // Makes corner changes to every area that has the corners. Gives the reason when one of them cannot follow.
  follow(changes) {
    this.changed = areasWithChanges(this.#entries, changes);
    const conflict = this.changed.find(area => area.conflict)?.conflict;
    if (!conflict) for (const {entry, geometry} of this.changed) this.setGeometry(entry, geometry);
    return conflict ? problems[conflict] : null;
  }

  editsExcept(own) {
    return [...this.#geometries]
      .filter(([entry]) => !isSameEntry(entry, own))
      .map(([entry, geometry]) => ({
        filename: entry.filename,
        key: entry.key,
        after: geometry && withFollowedPoints({...entry.feature, geometry}, entry.feature.geometry)
      }));
  }
}

const placesOf = ({moved, added}) => [...moved.values(), ...[...added.values()].flatMap(byEnd => [...byEnd.values()].flat())];

// A corner put on the side of a neighbour, where the magnet brings it, becomes a corner of that one too. Gives the
// changes with those, and the names of the corners where outlines now meet.
function withMetSides(changes, areas) {
  const places = placesOf(changes);
  if (places.length === 0) return {changes, metNames: new Set()};
  const isChanging = corner => [changes.moved, changes.added, changes.removed].some(byName => byName.has(cornerName(corner)));
  const sides = sidesWithin(
    areas.map(entry => ({entry, geometry: entry.feature.geometry})),
    boundsOfPoints(places)
  ).filter(({start, end}) => !isChanging(start) && !isChanging(end));
  const put = pointsPutOnSides(places, sides);
  const corners = new Set(sides.flatMap(({start, end}) => [cornerName(start), cornerName(end)]));
  const putNames = [...put.values()].flatMap(byEnd => [...byEnd.values()].flat()).map(cornerName);
  const metNames = new Set([...putNames, ...places.map(cornerName).filter(name => corners.has(name))]);
  return {changes: {...changes, added: new Map([...changes.added, ...put])}, metNames};
}

const hasCornerOf = (ring, names) => {
  const {positions} = cornersOfRing(ring);
  return [...names].some(name => positions.has(name));
};

// Whether an area has one of these corners twice: two lakes that touch are two holes of the land with a corner in common.
function meetsItself(geometry, names) {
  const rings = ringsOf(geometry).filter(ring => hasCornerOf(ring, names));
  const isRepeated = name => {
    const count = rings.reduce((sum, ring) => sum + cornersOfRing(ring).names.slice(0, -1).filter(other => other === name).length, 0);
    return count > 1;
  };
  return [...names].some(isRepeated);
}

function redrawWhereMet(state, metNames, change) {
  if (metNames.size === 0) return;
  for (const {entry} of state.changed) {
    const geometry = state.geometryOf(entry);
    if (isSameEntry(entry, change) || !meetsItself(geometry, metNames)) continue;
    state.setGeometry(entry, redrawnArea(geometry, ring => hasCornerOf(ring, metNames)));
  }
}

// How many corners two areas have in common.
function sharedCornerCount(geometry, other) {
  const names = new Set(ringsOf(other).flatMap(ring => cornersOfRing(ring).names));
  const bounds = boundsOf(other);
  const nearRings = ringsOf(geometry).filter(ring => doBoundsMeet(boundsOfRing(ring), bounds));
  return nearRings.reduce((count, ring) => count + cornersOfRing(ring).names.filter(name => names.has(name)).length, 0);
}

// The land that lies along most of an area, or null when none does.
function landBeside(geometry, state) {
  const candidates = state.all
    .filter(({entry}) => isLand(entry))
    .map(land => ({...land, count: sharedCornerCount(land.geometry, geometry)}));
  const nearest = candidates.reduce((first, second) => (second.count > first.count ? second : first), {count: 0});
  return nearest.count > 0 ? nearest : null;
}

const polygonOf = (...rings) => ({type: 'Polygon', coordinates: rings});

function takeFromLand(region, state) {
  const bounds = boundsOf(region);
  for (const {entry, geometry} of state.all) {
    const isNear = isLand(entry) && polygonsOf(geometry).some(([outer]) => doBoundsMeet(boundsOfRing(outer), bounds));
    if (isNear) state.setGeometry(entry, withoutGround(geometry, region));
  }
}

// An island is land, so a hole cut into water becomes land, and one that is filled again is land no more.
function changeIslands({addedHoles, removedHoles}, change, state) {
  const {geometry: ownGeometry} = change.feature;
  for (const hole of addedHoles) {
    const isInHole = ring => ring !== hole && isWithinBounds(boundsOfRing(ring), boundsOfRing(hole)) && isInside(ring[0], [hole]);
    const inside = state.all.find(({entry, geometry}) =>
      ringsOf(isSameEntry(entry, change) ? ownGeometry : geometry).some(isInHole)
    );
    if (inside) return isSameEntry(inside.entry, change) ? 'Another island is there already.' : `${nameOf(inside.entry)} is there already.`;
    const land = landBeside(ownGeometry, state);
    if (!land) return problems.noLand;
    state.setGeometry(land.entry, withGround(land.geometry, polygonOf(hole)));
  }
  for (const hole of removedHoles) takeFromLand(polygonOf(hole), state);
  return null;
}

// A region and the areas around it with a corner wherever it meets one of these sides.
function metRegion(geometry, sides, {surface, borders}) {
  const met = withMeetingPoints(ringsOf(geometry), sides);
  const changes = {...noChanges(), added: met.added};
  const conflict = surface.follow(changes) ?? borders.follow(changes);
  const polygons = polygonsOf(geometry).map(polygon => polygon.map(ring => met.ringWithCorners.get(ring)));
  const region = {type: geometry.type, coordinates: geometry.type === 'Polygon' ? polygons[0] : polygons};
  return {region, conflict};
}

const sidesOf = geometry => ringsOf(geometry).flatMap(ring => ring.slice(1).map((end, index) => [ring[index], end]));

const sideName = side => side.map(cornerName).toSorted().join(' ');

// Whether two areas have the very same sides.
function isSameOutline(geometry, other) {
  const names = new Set(sidesOf(geometry).map(sideName));
  const otherSides = sidesOf(other);
  return names.size === otherSides.length && otherSides.every(side => names.has(sideName(side)));
}

// Other water under a new area is fine for most kinds, and a canal or a stream must be beside it.
function overlaidWater(feature, region, surface) {
  const isLayered = isLayeredWater({feature});
  const waters = surface.all.filter(({entry}) => !isLand(entry) && !(isLayered && isLayeredWater(entry)));
  return waters.find(({geometry}) => {
    const isApart = !doBoundsMeet(boundsOf(geometry), boundsOf(region));
    if (isApart) return false;
    const rest = withoutGround(region, geometry);
    return rest === null || !isSameOutline(region, rest);
  })?.entry;
}

const isNewlyUnlayered = ({feature, before}) => isLayeredWater({feature: before}) && !isLayeredWater({feature});

// Why an area that lies over other water cannot become a canal or a stream, or null. surface has the areas as the edit
// leaves them. The outlines of the sources can be a hair apart, so their ground is compared and not their corners.
function kindProblem(change, surface) {
  if (change.filename !== surfaceFile || !isNewlyUnlayered(change)) return null;
  const isOtherWater = ({entry}) => !isLand(entry) && !isSameEntry(entry, change);
  const overlaid = surface.all.filter(isOtherWater).find(({geometry}) => doOverlap(change.feature.geometry, geometry, false));
  return overlaid ? `It lies over ${waterName(overlaid.entry)}, and a canal or a stream must lie beside it.` : null;
}

// What an edit of one outline makes of those beside it: {problem} or {edits}.
function findFollowers(change, context) {
  const {filename, feature, before} = change;
  const surface = new ChangedAreas(areasOf(surfaceFile, context));
  const borders = new ChangedAreas(areasOf(administrativeFile, context));
  const own = filename === surfaceFile ? surface : borders;
  const cornerChanges = outlineChanges(before.geometry, feature.geometry);
  const {changes, metNames} = withMetSides(cornerChanges, areasOf(filename, context));
  const conflict = surface.follow(changes) ?? borders.follow(changes);
  if (conflict) return {problem: conflict};
  const isAtMapEdge = surface.changed.length > 0 && leavesMapEdge(changes, mapEdgesOf(areasOf(surfaceFile, context)));
  if (isAtMapEdge) return {problem: problems.mapEdge};
  const inTheWay =
    areaInTheWay(surface.all, surface.changed) ??
    areaInTheWay(borders.all, borders.changed) ??
    (metNames.size > 0 ? overlappedArea(own.all, own.changed, metNames) : undefined);
  if (inTheWay) return {problem: crossingProblem(inTheWay, own, change)};
  redrawWhereMet(own, metNames, change);
  const lastProblem = changeIslands(changes, change, surface) ?? kindProblem(change, surface);
  if (lastProblem) return {problem: lastProblem};
  const changedRings = [...surface.changed, ...borders.changed].flatMap(({rings}) => rings);
  const waterways = waterwaysKeepingShore(changes, changedRings, context.entriesOf(surfaceFile));
  return {edits: [...surface.editsExcept(change), ...borders.editsExcept(change), ...waterways]};
}

function orProblem(find) {
  try {
    return find();
  } catch (error) {
    if (error instanceof OpenOutlineError) return {problem: problems.apart};
    throw error;
  }
}

const answersByGeometry = new WeakMap();

// A drag asks for the problem and for the edits of the same shape, so the latest answer about it is kept.
function keptAnswer(change, context, find) {
  const {geometry} = change.feature;
  const asked = [change.before?.geometry, context.entriesOf(surfaceFile), context.entriesOf(administrativeFile), kindOf(change.feature)];
  const kept = answersByGeometry.get(geometry);
  if (kept?.asked.every((value, index) => value === asked[index])) return kept.answer;
  const answer = orProblem(() => find(change, context));
  answersByGeometry.set(geometry, {asked, answer});
  return answer;
}

// A shape that stays has nothing to follow it, and may still be in the way of its new kind.
function findKindProblem(change, context) {
  const problem = kindProblem(change, new ChangedAreas(areasOf(surfaceFile, context)));
  return problem ? {problem} : {edits: []};
}

// What follows a changed outline of the surface or of a border: {problem} or {edits}.
export function outlineFollowers(change, context) {
  const {geometry} = change.feature;
  const isShapeKept = geometry === change.before.geometry || isSameShape(change.before.geometry, geometry);
  return keptAnswer(change, context, isShapeKept ? findKindProblem : findFollowers);
}

const boundsOf = geometry => boundsOfPoints(ringsOf(geometry).flat());

// A new water area takes its ground from the land: {problem} or {geometry, edits}. geometry is the drawn one with a corner
// wherever it meets another outline.
function findNewGround(change, context) {
  const {feature} = change;
  const surface = new ChangedAreas(areasOf(surfaceFile, context));
  const borders = new ChangedAreas(areasOf(administrativeFile, context));
  if (isOffMap(feature.geometry, context)) return {problem: offMapProblem};
  const sides = sidesWithin(surface.all, boundsOf(feature.geometry));
  const {region, conflict} = metRegion(feature.geometry, sides, {surface, borders});
  if (conflict) return {problem: conflict};
  const overlaid = overlaidWater(feature, region, surface);
  if (overlaid) return {problem: `It would lie over ${waterName(overlaid)}. Draw it beside that.`};
  const inTheWay = crossedArea(sidesOf(region), surface.all);
  if (inTheWay) return {problem: `The outline runs into ${nameOf(inTheWay)} here.`};
  takeFromLand(region, surface);
  return {geometry: region, edits: [...surface.editsExcept(change), ...borders.editsExcept(change)]};
}

export const newGroundOf = (change, context) => keptAnswer(change, context, findNewGround);

// The sides of other water that lie in water on both sides. Only there can outlines meet without a corner: everywhere else
// the areas fit together exactly.
function sidesInWater(areas, bounds) {
  const nameOfSide = ({start, end}) => sideName([start, end]);
  const sides = sidesWithin(areas, bounds);
  const shores = new Set(sides.filter(({entry}) => isLand(entry)).map(nameOfSide));
  return sides.filter(side => !isLand(side.entry) && !shores.has(nameOfSide(side)));
}

// The land gets the ground of a deleted water area, apart from what other water covers: {problem} or {edits}.
function findGroundGivenBack(entry, context) {
  const others = new ChangedAreas(areasOf(surfaceFile, context).filter(other => !isSameEntry(other, entry)));
  const borders = new ChangedAreas(areasOf(administrativeFile, context));
  const bounds = boundsOf(entry.feature.geometry);
  const {region, conflict} = metRegion(entry.feature.geometry, sidesInWater(others.all, bounds), {surface: others, borders});
  if (conflict) return {problem: conflict};
  const waters = others.all.filter(
    water => !isLand(water.entry) && ringsOf(water.geometry).some(ring => doBoundsMeet(boundsOfRing(ring), bounds))
  );
  const free = waters.reduce((rest, {geometry}) => rest && withoutGround(rest, geometry), region);
  if (free) {
    const land = landBeside(free, others);
    if (!land) return {problem: problems.noLand};
    others.setGeometry(land.entry, withGround(land.geometry, free));
  }
  return {edits: [...others.editsExcept(entry), ...borders.editsExcept(entry)]};
}

export const groundGivenBack = (entry, context) => orProblem(() => findGroundGivenBack(entry, context));
