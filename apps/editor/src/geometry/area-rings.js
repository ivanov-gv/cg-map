// Ground added to an area and taken from it: a new lake cuts its hole out of the land, and a deleted one gives the ground
// back. Outlines that meet share their corners, so the result is made of whole sides of both, and no new point is needed.
import {polygonsOf} from './area-magnet.js';
import {
  boundsOfPoints,
  boundsOfRing,
  cornerName,
  cornersOfRing,
  doBoundsMeet,
  isWithinBounds,
  middleOf,
  turningOf
} from './ring-facts.js';
import {isInside} from './interior-point.js';

const fullTurn = 2 * Math.PI;

// Outlines that should share their corners do not, so no ring can be made of their sides.
export class OpenOutlineError extends Error {
  constructor() {
    super('These outlines do not share their corners.');
    this.name = 'OpenOutlineError';
  }
}

const isWithin = ([longitude, latitude], bounds) => isWithinBounds([longitude, latitude, longitude, latitude], bounds);

// Whether a point is on the ground of an area.
export const isOnGround = (point, geometry) =>
  polygonsOf(geometry).some(rings => isWithin(point, boundsOfRing(rings[0])) && isInside(point, rings));

const reversedSide = ({start, end, startName, endName}) => ({start: end, end: start, startName: endName, endName: startName});
const nameOfSide = ({startName, endName}) => `${startName} ${endName}`;

// The sides of a ring in the direction that has the ground of its area on the left.
function sidesOfRing(ring, isHole) {
  const {names} = cornersOfRing(ring);
  const sides = ring.slice(1).map((end, index) => ({start: ring[index], end, startName: names[index], endName: names[index + 1]}));
  const isLeft = turningOf(ring) > 0 !== isHole;
  return isLeft ? sides : sides.map(reversedSide);
}

const sidesOfArea = geometry => polygonsOf(geometry).flatMap(rings => rings.flatMap((ring, index) => sidesOfRing(ring, index > 0)));

// How far around a corner, clockwise from where a line came, another one leaves.
function clockwiseTurn(side, nextSide) {
  const directionOf = (from, to) => Math.atan2(to[1] - from[1], to[0] - from[0]);
  return (directionOf(side.end, side.start) - directionOf(nextSide.start, nextSide.end) + fullTurn) % fullTurn;
}

// The side that goes on along the same ground. Where shapes touch at a corner, that is the sharpest turn to the left.
function takeNextSide(side, sidesByStart) {
  const candidates = sidesByStart.get(side.endName) ?? [];
  if (candidates.length === 0) throw new OpenOutlineError();
  const next = candidates.reduce((first, second) =>
    clockwiseTurn(side, second) < clockwiseTurn(side, first) ? second : first
  );
  candidates.splice(candidates.indexOf(next), 1);
  return next;
}

// A walk that comes back to a corner has gone around a ring, such as one of two lakes that touch there.
function simpleRings(sides) {
  const rings = [];
  const path = [];
  const positions = new Map();
  for (const side of sides) {
    positions.set(side.startName, path.length);
    path.push(side);
    const from = positions.get(side.endName);
    if (from === undefined) continue;
    const ring = path.splice(from);
    for (const {startName} of ring) positions.delete(startName);
    rings.push([...ring.map(({start}) => start), ring[0].start]);
  }
  return rings;
}

// Closed rings from sides in any order. Every side is walked once.
function ringsOfSides(sides) {
  const sidesByStart = Map.groupBy(sides, ({startName}) => startName);
  const rings = [];
  for (const candidates of sidesByStart.values()) {
    while (candidates.length > 0) {
      const walk = [candidates.pop()];
      while (walk.at(-1).endName !== walk[0].startName) walk.push(takeNextSide(walk.at(-1), sidesByStart));
      rings.push(...simpleRings(walk));
    }
  }
  return rings;
}

const isInsideRing = (ring, outer) =>
  isWithinBounds(boundsOfRing(ring), boundsOfRing(outer)) && isInside(middleOf(ring), [outer]);

// Puts loose holes into the smallest outline around them.
function addHoles(polygons, holes) {
  const sized = polygons.map(rings => ({rings, size: turningOf(rings[0])}));
  const fromSmallest = sized.toSorted((first, second) => Math.abs(first.size) - Math.abs(second.size));
  for (const hole of holes) fromSmallest.find(({rings}) => isInsideRing(hole, rings[0]))?.rings.push(hole);
}

function areaOfPolygons(polygons, {type}) {
  if (polygons.length === 0) return null;
  const isOnePart = polygons.length === 1 && type === 'Polygon';
  return isOnePart ? {type, coordinates: polygons[0]} : {type: 'MultiPolygon', coordinates: polygons};
}

// An area with other sides in place of those of some rings, or null when no ground is left. Most rings of the land are
// far from an edit, so only the rings that are named are taken apart.
function withOtherSides(geometry, isTouched, sides) {
  const untouched = polygonsOf(geometry).map(([outer, ...holes]) => ({
    outer: isTouched(outer) ? null : outer,
    holes: holes.filter(hole => !isTouched(hole))
  }));
  const rings = ringsOfSides(sides);
  const isOuter = ring => turningOf(ring) > 0;
  const newPolygons = rings.filter(isOuter).map(ring => [ring]);
  const polygons = [...untouched.filter(({outer}) => outer).map(({outer, holes}) => [outer, ...holes]), ...newPolygons];
  // Holes whose outline was drawn anew. The land has a thousand, and mostly one new outline to go to.
  const waitingHoles = untouched.filter(({outer}) => !outer).flatMap(({holes}) => holes);
  if (newPolygons.length === 1) newPolygons[0].push(...waitingHoles);
  else addHoles(newPolygons, waitingHoles);
  addHoles(polygons, rings.filter(ring => !isOuter(ring)));
  return areaOfPolygons(polygons, geometry);
}

function touchedSides(geometry, isTouched) {
  return polygonsOf(geometry).flatMap(rings =>
    rings.flatMap((ring, index) => (isTouched(ring) ? sidesOfRing(ring, index > 0) : []))
  );
}

// Two sides of an area that lie on each other have no ground between them.
function withoutDoubleSides(sides) {
  const names = new Set(sides.map(nameOfSide));
  return sides.filter(side => !names.has(nameOfSide(reversedSide(side))));
}

// An area whose outline was brought to touch itself, drawn anew: rings with a side in common become one, and ground that
// was cut off becomes a part of its own.
export function redrawnArea(geometry, isTouched) {
  return withOtherSides(geometry, isTouched, withoutDoubleSides(touchedSides(geometry, isTouched)));
}

// What the sides of an area and of a region are to each other. The rings of the area away from the region stay whole.
function comparedSides(geometry, region) {
  const regionSides = sidesOfArea(region);
  const regionNames = new Set(regionSides.map(nameOfSide));
  const regionCorners = new Set(regionSides.map(({startName}) => startName));
  const regionBounds = boundsOfPoints(regionSides.map(({start}) => start));
  const isMet = corner => regionCorners.has(cornerName(corner)) || isOnGround(corner, region);
  const isTouched = ring =>
    doBoundsMeet(boundsOfRing(ring), regionBounds) && ring.some(corner => isWithin(corner, regionBounds) && isMet(corner));
  const ownSides = touchedSides(geometry, isTouched);
  const ownNames = new Set(ownSides.map(nameOfSide));
  const isShared = (side, names) => names.has(nameOfSide(side)) || names.has(nameOfSide(reversedSide(side)));
  return {
    isTouched,
    ownSides,
    isAlongRegion: side => regionNames.has(nameOfSide(side)),
    isAgainstRegion: side => regionNames.has(nameOfSide(reversedSide(side))),
    freeRegionSides: regionSides.filter(side => !isShared(side, ownNames))
  };
}

const middleOfSide = ({start, end}) => middleOf([start, end]);

// An area without the ground of a region, or null when nothing is left. Where their outlines meet, both must have a
// corner there.
export function withoutGround(geometry, region) {
  const {isTouched, ownSides, isAlongRegion, isAgainstRegion, freeRegionSides} = comparedSides(geometry, region);
  const keptSides = ownSides.filter(
    side => isAgainstRegion(side) || (!isAlongRegion(side) && !isOnGround(middleOfSide(side), region))
  );
  const cutSides = freeRegionSides.filter(side => isOnGround(middleOfSide(side), geometry)).map(reversedSide);
  const isUnchanged = keptSides.length === ownSides.length && cutSides.length === 0;
  if (isUnchanged) return geometry;
  return withOtherSides(geometry, isTouched, [...keptSides, ...cutSides]);
}

// An area with the ground of a region added. Where their outlines meet, both must have a corner there.
export function withGround(geometry, region) {
  const {isTouched, ownSides, isAlongRegion, isAgainstRegion, freeRegionSides} = comparedSides(geometry, region);
  const keptSides = ownSides.filter(
    side => isAlongRegion(side) || (!isAgainstRegion(side) && !isOnGround(middleOfSide(side), region))
  );
  const newSides = freeRegionSides.filter(side => !isOnGround(middleOfSide(side), geometry));
  const isUnchanged = keptSides.length === ownSides.length && newSides.length === 0;
  if (isUnchanged) return geometry;
  return withOtherSides(geometry, isTouched, [...keptSides, ...newSides]);
}
