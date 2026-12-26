// Whether areas that were side by side still are after an edit: no side crosses another one, and no outline was passed
// over. The areas shared all their corners and got the same changes, so then there is neither a gap nor an overlap.
import {polygonsOf, ringsOf} from './area-magnet.js';
import {segmentsIntersect} from './geometry-validation.js';
import {isOnGround} from './area-rings.js';
import {isInside} from './interior-point.js';
import {
  boundsOfPoints,
  boundsOfRing,
  cornerName,
  cornersOfRing,
  doBoundsMeet,
  isSameCorner,
  isWithinBounds,
  middleOf
} from './ring-facts.js';
import {SideColumns} from './side-columns.js';

const boundsOfSides = sides => boundsOfPoints(sides.flat());

const isSideApart = (start, end, [west, south, east, north]) =>
  (start[0] < west && end[0] < west) ||
  (start[0] > east && end[0] > east) ||
  (start[1] < south && end[1] < south) ||
  (start[1] > north && end[1] > north);

// The sides of these areas that reach into a box, each with the area it is of: [{start, end, entry}]. Written as plain
// loops, because every frame of a drag reads tens of thousands of sides.
export function sidesWithin(areas, bounds) {
  const sides = [];
  const addSides = (ring, entry) => {
    for (let index = 1; index < ring.length; index += 1) {
      const [start, end] = [ring[index - 1], ring[index]];
      if (!isSideApart(start, end, bounds)) sides.push({start, end, entry});
    }
  };
  for (const {entry, geometry} of areas) {
    for (const ring of ringsOf(geometry)) if (doBoundsMeet(boundsOfRing(ring), bounds)) addSides(ring, entry);
  }
  return sides;
}

const isOnSide = (point, [start, end]) => segmentsIntersect(start, end, point, point);

// Whether two sides meet anywhere but at a corner that both have.
function doSidesMeet([start, end], other) {
  const isStartShared = isSameCorner(start, other.start) || isSameCorner(start, other.end);
  const isEndShared = isSameCorner(end, other.start) || isSameCorner(end, other.end);
  if (isStartShared && isEndShared) return false;
  if (!isStartShared && !isEndShared) return segmentsIntersect(start, end, other.start, other.end);
  // Two sides of one corner that lie over each other.
  const freeEnd = isStartShared ? end : start;
  const sharedEnd = isStartShared ? start : end;
  const otherFreeEnd = isSameCorner(sharedEnd, other.start) ? other.end : other.start;
  return isOnSide(freeEnd, [other.start, other.end]) || isOnSide(otherFreeEnd, [start, end]);
}

const sideName = (start, end) => [start, end].map(cornerName).toSorted().join(' ');

// The entry of an area whose outline a new side crosses, or undefined. areas is [{entry, geometry}].
export function crossedArea(newSides, areas) {
  // Areas that share a side both got the new one.
  const distinctSides = [...new Map(newSides.map(side => [sideName(...side), side])).values()];
  const columns = new SideColumns(sidesWithin(areas, boundsOfSides(newSides)), distinctSides.length);
  for (const side of distinctSides) {
    const crossed = columns.near(...side).find(other => doSidesMeet(side, other));
    if (crossed) return crossed.entry;
  }
  return undefined;
}

// Whether a ring is on another side of an outline than before. Nothing crosses, so one of its corners tells.
function isPassedOver(ring, {before, ring: after}) {
  const outlineCorners = [before, after].map(outline => cornersOfRing(outline).positions);
  const corner = ring.find(point => outlineCorners.every(positions => !positions.has(cornerName(point))));
  return corner !== undefined && isInside(corner, [before]) !== isInside(corner, [after]);
}

// The area that has a ring which a changed outline went over, or undefined. Such a ring is within the ground that the
// outline went over, and so within the box of the sides that changed.
function passedArea(changedRings, areas) {
  const rewritten = new Set(changedRings.map(({ring}) => ring));
  for (const changed of changedRings) {
    const bounds = boundsOfSides([...changed.oldSides, ...changed.newSides]);
    const passed = areas.find(({geometry}) =>
      ringsOf(geometry).some(ring => !rewritten.has(ring) && isWithinBounds(boundsOfRing(ring), bounds) && isPassedOver(ring, changed))
    );
    if (passed) return passed.entry;
  }
  return undefined;
}

const isWithinBox = ([longitude, latitude], [west, south, east, north]) =>
  longitude >= west && longitude <= east && latitude >= south && latitude <= north;

// The corners of a changed ring that stayed where they were.
function keptCorners({before, ring}, bounds) {
  const {positions} = cornersOfRing(before);
  return ring.filter(corner => isWithinBox(corner, bounds) && positions.has(cornerName(corner)));
}

// Whether a point is in the ground between where these sides were and where they are: a line from there to the north
// meets an odd number of them.
function isGoneOver([longitude, latitude], sides) {
  const isNorth = ({start, end}) => {
    if (start[0] > longitude === end[0] > longitude) return false;
    return start[1] + ((longitude - start[0]) / (end[0] - start[0])) * (end[1] - start[1]) > latitude;
  };
  return new Set(sides.filter(isNorth)).size % 2 === 1;
}

// Water may lie over other water, and then a neighbour has corners of its own within the edited area. An outline that goes
// over one of those leaves a gap without crossing any side. Gives the entry of that neighbour, or undefined.
function areaWithPassedCorner(changed) {
  const rings = changed.flatMap(({entry, rings: ofEntry}) => ofEntry.map(ring => ({...ring, entry})));
  for (const changedRing of rings) {
    const {positions} = cornersOfRing(changedRing.before);
    // Naming every corner of the new ring would take longer than all the rest.
    const newNames = new Set(changedRing.newSides.flat().map(cornerName));
    const isOwnCorner = corner => positions.has(cornerName(corner)) || newNames.has(cornerName(corner));
    const sides = [...changedRing.oldSides, ...changedRing.newSides];
    const bounds = boundsOfSides(sides);
    const columns = new SideColumns(sides.map(([start, end]) => ({start, end})), sides.length);
    const isPassed = corner => isGoneOver(corner, columns.near(corner)) && !isOwnCorner(corner);
    const passed = rings.find(other => other !== changedRing && keptCorners(other, bounds).some(isPassed));
    if (passed) return passed.entry;
  }
  return undefined;
}

// Whether a side is on the ground of an area. Its own outline is not, wherever rounding puts the middle of a side.
function isSideOnGround({start, end}, geometry) {
  const names = [start, end].map(cornerName);
  const isOwnSide = ringsOf(geometry).some(ring => {
    const {names: ringNames, positions} = cornersOfRing(ring);
    const position = positions.get(names[0]);
    if (position === undefined) return false;
    const beside = [ringNames[position + 1], ringNames[position === 0 ? ringNames.length - 2 : position - 1]];
    return beside.includes(names[1]);
  });
  return !isOwnSide && isOnGround(middleOf([start, end]), geometry);
}

// Where a corner was put on another outline, the sides from there can run into an area without crossing any side. Gives
// the entry of an area that now has such a side on its ground, or undefined. changed is what areasWithChanges() made of
// the areas, and names are the corners where outlines met.
export function overlappedArea(areas, changed, names) {
  const bounds = boundsOfPoints([...names].map(name => name.split(',').map(Number)));
  const nearAreas = areas.filter(({geometry}) => polygonsOf(geometry).some(([outer]) => doBoundsMeet(boundsOfRing(outer), bounds)));
  const sides = sidesWithin(nearAreas, bounds).filter(({start, end}) => names.has(cornerName(start)) || names.has(cornerName(end)));
  const changedRings = changed.flatMap(({rings}) => rings);
  const newNames = new Set(changedRings.flatMap(({newSides}) => newSides.map(ends => sideName(...ends))));
  const oldSides = changedRings.flatMap(ring => ring.oldSides).map(([start, end]) => ({start, end}));
  // Water may lie over other water, so an edit within such a place is none of its problems.
  const wasOnGround = (side, geometry) => {
    const sidesBefore = newNames.has(sideName(side.start, side.end)) ? oldSides : [side];
    return sidesBefore.some(before => isSideOnGround(before, geometry));
  };
  const overlaps = nearAreas.flatMap(({entry, geometry}) =>
    sides
      .filter(side => isSideOnGround(side, geometry) && !wasOnGround(side, entry.feature.geometry))
      .flatMap(side => [entry, side.entry])
  );
  // The edited area and those that followed it lie over the one that did not.
  const changedEntries = new Set(changed.map(({entry}) => entry));
  return overlaps.find(entry => !changedEntries.has(entry)) ?? overlaps[0];
}

// The entry of an area that the changed outlines cross or pass over, or undefined. areas is everything of one file as
// the edit leaves it, and changed is what areasWithChanges() made of it.
export function areaInTheWay(areas, changed) {
  const changedRings = changed.flatMap(({rings}) => rings);
  const newSides = changedRings.flatMap(ring => ring.newSides);
  if (newSides.length === 0) return undefined;
  return crossedArea(newSides, areas) ?? passedArea(changedRings, areas) ?? areaWithPassedCorner(changed);
}
