// What must lie inside an area: its shade, the line of its name. The importer allows nothing outside, not even by a
// rounded digit, so a point beside the outline counts as inside only when it is clearly inside or is a corner itself.
import {polygonsOf, ringsOf} from './area-magnet.js';
import {isOnGround} from './area-rings.js';
import {roundedCoordinate} from './geometry-editing.js';
import {nearestPointOnOutline} from './geometry-measures.js';
import {segmentsIntersect} from './geometry-validation.js';
import {pointOf} from './interior-point.js';
import {boundsOfPoints, cornerName, cornersOfRing, middleOf} from './ring-facts.js';
import {SideColumns} from './side-columns.js';

// Far more than rounding moves a point, and far less than anyone sees.
const clearlyInsideMetres = 0.05;
const directionCount = 12;
const shrinkingFactor = 0.8;
const shrinkingSteps = 24;
// A name does not reach from edge to edge.
const lineShareOfWidth = 0.7;

const sidesOf = geometry =>
  ringsOf(geometry).flatMap(ring => ring.slice(1).map((end, index) => ({start: ring[index], end})));

const isCornerOf = (point, geometry) => ringsOf(geometry).some(ring => cornersOfRing(ring).positions.has(cornerName(point)));

const isClearlyInside = (point, geometry) =>
  isOnGround(point, geometry) && nearestPointOnOutline(point, ringsOf(geometry)).distanceMetres >= clearlyInsideMetres;

const isInOrAtCorner = (point, geometry) => isCornerOf(point, geometry) || isClearlyInside(point, geometry);

// Whether a side between two points inside an area stays inside. Between two corners of the outline it can be a side of
// the area itself, or cut across a bay outside of it.
function isSideWithin(start, end, geometry, columns) {
  const names = [cornerName(start), cornerName(end)];
  const others = columns.near(start, end);
  const isOwnSide = others.some(other => names.includes(cornerName(other.start)) && names.includes(cornerName(other.end)));
  if (isOwnSide) return true;
  const isMet = others.some(other => {
    const isJoined = [other.start, other.end].some(corner => names.includes(cornerName(corner)));
    return !isJoined && segmentsIntersect(start, end, other.start, other.end);
  });
  return !isMet && isOnGround(middleOf([start, end]), geometry);
}

// Whether every line lies inside an area. Closed rings are lines too.
function areLinesWithin(lines, geometry) {
  if (!lines.flat().every(point => isInOrAtCorner(point, geometry))) return false;
  const columns = new SideColumns(sidesOf(geometry), lines.flat().length);
  return lines.every(line => line.slice(1).every((end, index) => isSideWithin(line[index], end, geometry, columns)));
}

export const isLineWithin = (line, geometry) => areLinesWithin([line], geometry);

const hasHoleInside = (geometry, inner) =>
  polygonsOf(geometry).some(([, ...holes]) =>
    holes.some(hole => isOnGround(hole[0], inner) && !isCornerOf(hole[0], inner))
  );

export const isAreaWithin = (inner, geometry) => areLinesWithin(ringsOf(inner), geometry) && !hasHoleInside(geometry, inner);

// The place inside an area for a point that is on its outline or outside: as near as it can be to where it was.
export function pulledInside(point, geometry) {
  if (isInOrAtCorner(point, geometry)) return point;
  const onOutline = nearestPointOnOutline(point, ringsOf(geometry)).coordinate;
  const reach = (clearlyInsideMetres * 2) / 1e5;
  const around = Array.from({length: directionCount}, (_unused, index) => {
    const angle = (2 * Math.PI * index) / directionCount;
    return roundedCoordinate([onOutline[0] + reach * Math.cos(angle), onOutline[1] + reach * Math.sin(angle)]);
  });
  return around.find(place => isClearlyInside(place, geometry)) ?? point;
}

// The longest line through a point in one direction that stays inside an area, or null.
function lineThrough(middle, direction, longest, geometry) {
  const lineOfLength = length =>
    [-1, 1].map(side => roundedCoordinate([0, 1].map(axis => middle[axis] + (side * direction[axis] * length) / 2)));
  for (let step = 0; step < shrinkingSteps; step += 1) {
    const length = longest * shrinkingFactor ** step;
    if (isLineWithin(lineOfLength(length), geometry)) return {length, line: lineOfLength(length * lineShareOfWidth)};
  }
  return null;
}

// A line along the widest way through an area, from west to east, for its name to stand on.
export function lineAcross(geometry) {
  const [west, south, east, north] = boundsOfPoints(ringsOf(geometry).flat());
  const middle = pointOf(geometry);
  // A degree of longitude is shorter than one of latitude, which a choice between directions can ignore.
  const longest = Math.hypot(east - west, north - south);
  const lines = Array.from({length: directionCount}, (_unused, index) => {
    const angle = Math.PI * (index / directionCount) - Math.PI / 2;
    return lineThrough(middle, [Math.cos(angle), Math.sin(angle)], longest, geometry);
  });
  const found = lines.filter(Boolean);
  if (found.length === 0) return undefined;
  return found.reduce((first, second) => (second.length > first.length ? second : first)).line;
}
