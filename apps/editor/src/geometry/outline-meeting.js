// Where a new outline meets those that are there. Both need a corner at that place, because a side that ends in the
// middle of another one leaves a gap as thin as the rounding of a coordinate.
import {roundedCoordinate} from './geometry-editing.js';
import {distanceMetres, nearestPointOnSegment} from './geometry-measures.js';
import {cornerName, isSameCorner} from './ring-facts.js';
import {SideColumns} from './side-columns.js';

// A source coordinate is rounded to about a centimetre. Twice that decides what lies on a side.
const touchMetres = 0.02;
// More than the length of a degree is worth anywhere near.
const metresPerDegree = 60000;
const touchDegrees = touchMetres / metresPerDegree;

const crossProduct = (first, second) => first[0] * second[1] - first[1] * second[0];
const between = (from, to) => [to[0] - from[0], to[1] - from[1]];

function isFarFrom([longitude, latitude], start, end) {
  return (
    longitude < Math.min(start[0], end[0]) - touchDegrees ||
    longitude > Math.max(start[0], end[0]) + touchDegrees ||
    latitude < Math.min(start[1], end[1]) - touchDegrees ||
    latitude > Math.max(start[1], end[1]) + touchDegrees
  );
}

const isEndOf = (point, start, end) => isSameCorner(point, start) || isSameCorner(point, end);

// Whether a point lies on a side, and is not one of its ends.
function isBetweenEnds(point, start, end) {
  if (isFarFrom(point, start, end) || isEndOf(point, start, end)) return false;
  return distanceMetres(nearestPointOnSegment(point, start, end), point) <= touchMetres;
}

// Where two sides cross between their ends, or null.
function crossingPoint([start, end], other) {
  const direction = between(start, end);
  const otherDirection = between(other.start, other.end);
  const denominator = crossProduct(direction, otherDirection);
  if (denominator === 0) return null;
  const offset = between(start, other.start);
  const fraction = crossProduct(offset, otherDirection) / denominator;
  const otherFraction = crossProduct(offset, direction) / denominator;
  const isCrossing = [fraction, otherFraction].every(value => value > 0 && value < 1);
  return isCrossing ? roundedCoordinate([start[0] + fraction * direction[0], start[1] + fraction * direction[1]]) : null;
}

function inOrderFrom(start, points) {
  const byName = new Map(points.map(point => [cornerName(point), point]));
  return [...byName.values()].toSorted((first, second) => distanceMetres(first, start) - distanceMetres(second, start));
}

// Points on sides of existing outlines, as the `added` of outline-changes.js has them.
class PointsOnSides {
  #pointsBySide = new Map();

  add({start, end}, point) {
    const name = [start, end].map(cornerName).toSorted().join(' ');
    if (!this.#pointsBySide.has(name)) this.#pointsBySide.set(name, {start, end, points: []});
    this.#pointsBySide.get(name).points.push(point);
  }

  toAdded() {
    const added = new Map();
    for (const {start, end, points} of this.#pointsBySide.values()) {
      for (const [from, to] of [[start, end], [end, start]]) {
        const byEnd = added.get(cornerName(from)) ?? new Map();
        byEnd.set(cornerName(to), inOrderFrom(from, points));
        added.set(cornerName(from), byEnd);
      }
    }
    return added;
  }
}

// A corner that is there already is no new point for the sides near it. They fit together as they are, also where two of
// them run a finger apart, and pulling one over to that corner would tear them open.
const cornersOfSides = sides => new Set(sides.flatMap(({start, end}) => [cornerName(start), cornerName(end)]));

// The points that existing sides need because one of these places lies on them.
export function pointsPutOnSides(places, sides) {
  const pointsOnSides = new PointsOnSides();
  const corners = cornersOfSides(sides);
  const points = places.filter(point => !corners.has(cornerName(point)));
  const columns = new SideColumns(sides, points.length);
  for (const point of points) {
    const [longitude, latitude] = point;
    const nearSides = columns.near([longitude - touchDegrees, latitude], [longitude + touchDegrees, latitude]);
    for (const side of nearSides) if (isBetweenEnds(point, side.start, side.end)) pointsOnSides.add(side, point);
  }
  return pointsOnSides.toAdded();
}

// Every point that one side of a new outline needs, telling the existing sides about those that they need too.
function meetingPoints(start, end, sides, {pointsOnSides, corners}) {
  const isNewCorner = !corners.has(cornerName(start));
  return sides.flatMap(side => {
    if (isNewCorner && isBetweenEnds(start, side.start, side.end)) pointsOnSides.add(side, start);
    const cornersOnSide = [side.start, side.end].filter(corner => isBetweenEnds(corner, start, end));
    const isTouching = cornersOnSide.length > 0 || [start, end].some(corner => isBetweenEnds(corner, side.start, side.end));
    const crossing = isTouching ? null : crossingPoint([start, end], side);
    if (!crossing) return cornersOnSide;
    // Rounded, it can be a corner that one of them already has.
    if (!isEndOf(crossing, side.start, side.end)) pointsOnSides.add(side, crossing);
    return isEndOf(crossing, start, end) ? [] : [crossing];
  });
}

// New rings and existing sides with a corner wherever they meet: {ringWithCorners, added}, where ringWithCorners gives
// what each ring becomes and added is that of outline-changes.js.
export function withMeetingPoints(rings, sides) {
  const pointsOnSides = new PointsOnSides();
  const known = {pointsOnSides, corners: cornersOfSides(sides)};
  const withCorners = ring => {
    const corners = ring.slice(0, -1).flatMap((start, index) => {
      const points = meetingPoints(start, ring[index + 1], sides, known);
      return [start, ...inOrderFrom(start, points)];
    });
    return [...corners, corners[0]];
  };
  const ringWithCorners = new Map(rings.map(ring => [ring, withCorners(ring)]));
  return {ringWithCorners, added: pointsOnSides.toAdded()};
}
