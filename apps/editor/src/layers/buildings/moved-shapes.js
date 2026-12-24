// What a changed outline takes along: the points that belong to it, and what stands on its wall.
import {roundedCoordinate, translateGeometry} from '../../geometry/geometry-editing.js';
import {distanceMetres, nearestPointOnLine, nearestPointOnOutline} from '../../geometry/geometry-measures.js';
import {isInside, pointOf} from '../../geometry/interior-point.js';
import {polygonsOf, ringsOf} from '../../geometry/area-magnet.js';
import {boundsOfPoints} from '../../geometry/ring-facts.js';
import {isSameJSON} from '../../shared/json.js';

// A corner that moved less than this, in degrees, only differs by rounding.
const roundingToleranceDegrees = 1e-6;
// A place this close to a corner is that corner. Two corners a hand apart would only make the wall harder to edit.
const cornerReachMetres = 0.3;
// The points that an area stores about itself. The importer refuses one that lies outside.
const ownPointNames = ['labelPoint', 'iconPoint'];

export const isSameShape = (first, second) => isSameJSON(first, second);

const cornersOf = geometry => polygonsOf(geometry).flat(2);

const isMovedCorner = (corner, nextCorner, offset) =>
  [0, 1].every(axis => Math.abs(nextCorner[axis] - corner[axis] - offset[axis]) < roundingToleranceDegrees);

// How far an area was moved as a whole, in degrees, or null when its corners changed relative to each other. Corners
// that were added on the way do not matter.
export function wholeOffset(before, after) {
  const nextCorners = cornersOf(after);
  const corners = cornersOf(before);
  const offset = [0, 1].map(axis => nextCorners[0][axis] - corners[0][axis]);
  let searchedFrom = 0;
  for (const corner of corners) {
    const index = nextCorners.findIndex(
      (nextCorner, position) => position >= searchedFrom && isMovedCorner(corner, nextCorner, offset)
    );
    if (index < 0) return null;
    searchedFrom = index + 1;
  }
  return offset;
}

export const movedPoint = (coordinates, offset) =>
  offset ? translateGeometry({type: 'Point', coordinates}, ...offset).coordinates : coordinates;

export const isOnArea = (coordinate, geometry) => polygonsOf(geometry).some(rings => isInside(coordinate, rings));

// A place inside an area for a label or a symbol: in the middle, unless the middle is outside or close to a wall, as in
// an L-shaped house.
export function placeInside(geometry) {
  const rings = ringsOf(geometry);
  const [west, south, east, north] = boundsOfPoints(rings.flat());
  const middle = [(west + east) / 2, (south + north) / 2];
  const other = pointOf(geometry);
  const roomAround = point => nearestPointOnOutline(point, rings).distanceMetres;
  const isMiddleBetter = isOnArea(middle, geometry) && roomAround(middle) >= roomAround(other);
  return roundedCoordinate(isMiddleBetter ? middle : other);
}

// Where a point inside an area goes when the area changes: along with it, and back in when that is outside.
export function followedPoint(coordinate, before, after) {
  const moved = movedPoint(coordinate, wholeOffset(before, after));
  return isOnArea(moved, after) ? moved : placeInside(after);
}

// A point that was put somewhere else in the same edit stays there while it is inside.
function ownPointAfter(name, feature, before) {
  const point = feature.properties[name];
  const isPutElsewhere = !isSameJSON(point, before.properties[name]);
  if (isPutElsewhere && isOnArea(point, feature.geometry)) return point;
  return followedPoint(point, before.geometry, feature.geometry);
}

// An area with its label and its icon where its new outline needs them. before is the same area as it was.
export function withFollowedPoints(feature, before) {
  const names = ownPointNames.filter(name => feature.properties[name] !== undefined);
  if (names.length === 0 || isSameShape(before.geometry, feature.geometry)) return feature;
  const followed = names.map(name => [name, ownPointAfter(name, feature, before)]);
  return {...feature, properties: {...feature.properties, ...Object.fromEntries(followed)}};
}

// An object moved by an offset in degrees, with its icon.
export function movedBy(feature, offset) {
  const {iconPoint} = feature.properties;
  const properties = iconPoint ? {...feature.properties, iconPoint: movedPoint(iconPoint, offset)} : feature.properties;
  return {...feature, properties, geometry: translateGeometry(feature.geometry, ...offset)};
}

// The same object, standing at another place.
export function movedTo(feature, coordinate) {
  const from = pointOf(feature.geometry);
  return movedBy(feature, [0, 1].map(axis => coordinate[axis] - from[axis]));
}

// The place on the wall nearest to a coordinate: {coordinate, ringIndex, segmentIndex, isCorner}.
export function wallPoint(coordinate, {coordinates: rings}) {
  const candidates = rings.map((ring, ringIndex) => ({...nearestPointOnLine(coordinate, ring), ringIndex}));
  const nearest = candidates.reduce((best, candidate) =>
    candidate.distanceMetres < best.distanceMetres ? candidate : best
  );
  const {ringIndex, segmentIndex} = nearest;
  const [start, end] = rings[ringIndex].slice(segmentIndex, segmentIndex + 2);
  const distanceTo = corner => distanceMetres(corner, nearest.coordinate);
  const corner = distanceTo(end) < distanceTo(start) ? end : start;
  const isCorner = distanceTo(corner) < cornerReachMetres;
  return {ringIndex, segmentIndex, isCorner, coordinate: isCorner ? corner : roundedCoordinate(nearest.coordinate)};
}

// The outline with a corner exactly at this place on its wall, as `wallPoint` gave it. The importer accepts an entrance only
// exactly on the outline, and a rounded coordinate is never exactly on a slanted wall. As a corner it is, which is also
// how OpenStreetMap stores every entrance. Finding the place on the wall a second time could round it to another digit.
export function withWallCorner(geometry, place) {
  const isPlace = corner => isSameShape(corner, place);
  if (cornersOf(geometry).some(isPlace)) return geometry;
  const {ringIndex, segmentIndex} = wallPoint(place, geometry);
  const ring = geometry.coordinates[ringIndex].toSpliced(segmentIndex + 1, 0, place);
  return {...geometry, coordinates: geometry.coordinates.with(ringIndex, ring)};
}
