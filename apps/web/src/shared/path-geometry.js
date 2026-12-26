// Pure measurements along a drawn path. Coordinates are WGS84 [longitude, latitude]; a position on a path names its
// segment and how far along the whole path it lies, so callers can slice, order and compare positions.
import {distanceKilometres} from './core.js';

const metresPerKilometre = 1000;
const metresPerDegree = 111320;
const radiansPerDegree = Math.PI / 180;
const fullCircleDegrees = 360;

export const distanceMetres = (first, second) => distanceKilometres(first, second) * metresPerKilometre;

// Returns the path with each vertex's distance from the start, so a position lookup does not re-measure the path.
export function measurePath(coordinates) {
  const vertexDistancesMetres = [0];
  for (let index = 1; index < coordinates.length; index++) {
    const segmentMetres = distanceMetres(coordinates[index - 1], coordinates[index]);
    vertexDistancesMetres.push(vertexDistancesMetres[index - 1] + segmentMetres);
  }
  return {coordinates, vertexDistancesMetres, lengthMetres: vertexDistancesMetres.at(-1)};
}

// Returns the point's nearest position on one segment, and whether the point lies left of the travel direction. A flat
// projection is accurate at street scale.
export function nearestOnSegment(measuredPath, segmentIndex, point) {
  const start = measuredPath.coordinates[segmentIndex];
  const end = measuredPath.coordinates[segmentIndex + 1];
  const longitudeScale = metresPerDegree * Math.cos(point[1] * radiansPerDegree);
  const startX = (start[0] - point[0]) * longitudeScale;
  const startY = (start[1] - point[1]) * metresPerDegree;
  const segmentX = (end[0] - start[0]) * longitudeScale;
  const segmentY = (end[1] - start[1]) * metresPerDegree;
  const squaredLength = segmentX ** 2 + segmentY ** 2;
  const unboundedFraction = squaredLength ? -(startX * segmentX + startY * segmentY) / squaredLength : 0;
  const fraction = Math.min(1, Math.max(0, unboundedFraction));
  const segmentStartMetres = measuredPath.vertexDistancesMetres[segmentIndex];
  const segmentMetres = measuredPath.vertexDistancesMetres[segmentIndex + 1] - segmentStartMetres;
  return {
    segmentIndex,
    fraction,
    alongMetres: segmentStartMetres + segmentMetres * fraction,
    offsetMetres: Math.hypot(startX + segmentX * fraction, startY + segmentY * fraction),
    isLeftOfTravel: segmentY * startX - segmentX * startY > 0
  };
}

export function coordinateAt(measuredPath, {segmentIndex, fraction}) {
  const start = measuredPath.coordinates[segmentIndex];
  const end = measuredPath.coordinates[segmentIndex + 1];
  return [start[0] + (end[0] - start[0]) * fraction, start[1] + (end[1] - start[1]) * fraction];
}

// Returns the position at a distance from the start; distances outside the path end at its nearest end.
export function positionAlong(measuredPath, alongMetres) {
  const {vertexDistancesMetres, lengthMetres} = measuredPath;
  const boundedMetres = Math.min(lengthMetres, Math.max(0, alongMetres));
  const lastSegmentIndex = vertexDistancesMetres.length - 2;
  const nextVertexIndex = vertexDistancesMetres.findIndex((vertexMetres, index) => index > 0 && vertexMetres >= boundedMetres);
  const segmentIndex = nextVertexIndex === -1 ? lastSegmentIndex : nextVertexIndex - 1;
  const segmentStartMetres = vertexDistancesMetres[segmentIndex];
  const segmentMetres = vertexDistancesMetres[segmentIndex + 1] - segmentStartMetres;
  const fraction = segmentMetres ? (boundedMetres - segmentStartMetres) / segmentMetres : 0;
  return {segmentIndex, fraction};
}

// Returns the part of the path between two positions, where `from` does not lie after `to`.
export function slicePath(measuredPath, from, to) {
  const innerVertices = measuredPath.coordinates.slice(from.segmentIndex + 1, to.segmentIndex + 1);
  const slice = [coordinateAt(measuredPath, from), ...innerVertices, coordinateAt(measuredPath, to)];
  return slice.filter((coordinate, index) => {
    const previous = slice[index - 1];
    return !previous || previous[0] !== coordinate[0] || previous[1] !== coordinate[1];
  });
}

// Returns the compass direction from one point to another: 0 is north and 90 is east.
export function bearingDegrees(from, to) {
  const eastDegrees = (to[0] - from[0]) * Math.cos(((from[1] + to[1]) / 2) * radiansPerDegree);
  const northDegrees = to[1] - from[1];
  const degrees = Math.atan2(eastDegrees, northDegrees) / radiansPerDegree;
  return (degrees + fullCircleDegrees) % fullCircleDegrees;
}

// Turns the short way round, so a change from 350 to 10 passes north instead of south.
export function interpolateBearing(start, end, progress) {
  const halfCircleDegrees = fullCircleDegrees / 2;
  const turnDegrees = ((end - start + halfCircleDegrees + fullCircleDegrees) % fullCircleDegrees) - halfCircleDegrees;
  return (start + turnDegrees * progress + fullCircleDegrees) % fullCircleDegrees;
}
