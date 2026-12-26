// Finds where on a route a GPS fix lies. Pure: no DOM, storage or network.
import {bearingDegrees, coordinateAt, distanceMetres, nearestOnSegment, positionAlong} from '../shared/path-geometry.js';

// How far from the drawn line someone may be and still follow it. A road is wider than a footpath, and a bus stop or a
// parallel lane can lie well beside a mapped road.
const toleranceMetresByKind = {walk: 35, car: 45, bus: 60};
// An approximate leg joins its points with straight lines, so the real way may lie up to about half its length aside.
const approximateOffsetRatio = 0.5;
const maximumApproximateToleranceMetres = 250;
// A very uncertain fix must not match everything around it.
const maximumAccuracyAllowanceMetres = 50;
// Between two fixes a person may turn back, or follow a bend that is longer than the straight distance moved.
const backwardAllowanceMetres = 60;
const forwardAllowanceMetres = 120;
const pathToStraightDistanceRatio = 3;
// Of two nearly equal passes of the same street, the one that fits the movement so far wins.
const continuityWeight = 0.1;
// GPS errors easily put a fix nearer to the other side of a street, so on a street used both ways the direction of
// travel must outweigh them.
const oppositeDirectionPenaltyMetres = 40;
const samePassMetres = 15;
const lookAheadMetres = 25;
const radiansPerDegree = Math.PI / 180;

const legAt = (legs, alongMetres) => legs.find(leg => alongMetres <= leg.endMetres) ?? legs.at(-1);

function legToleranceMetres({kind, isApproximate, startMetres, endMetres}) {
  if (!isApproximate) return toleranceMetresByKind[kind];
  const possibleOffsetMetres = Math.min(
    maximumApproximateToleranceMetres,
    (endMetres - startMetres) * approximateOffsetRatio
  );
  return Math.max(toleranceMetresByKind[kind], possibleOffsetMetres);
}

// Nothing when the person moves the way the route goes here, or in an unknown direction; most when they move against it.
function directionCostMetres({path}, segmentIndex, heading) {
  if (heading === null) return 0;
  const segmentBearing = bearingDegrees(path.coordinates[segmentIndex], path.coordinates[segmentIndex + 1]);
  const againstRouteShare = (1 - Math.cos((segmentBearing - heading) * radiansPerDegree)) / 2;
  return againstRouteShare * oppositeDirectionPenaltyMetres;
}

// Returns the nearest place on every segment that is near enough to belong to the fix, in the order of the route.
function candidatesWithin(guidance, coordinates, accuracyMetres) {
  const accuracyAllowanceMetres = Math.min(accuracyMetres, maximumAccuracyAllowanceMetres);
  const candidates = [];
  for (let segmentIndex = 0; segmentIndex < guidance.path.coordinates.length - 1; segmentIndex++) {
    const position = nearestOnSegment(guidance.path, segmentIndex, coordinates);
    const leg = legAt(guidance.legs, position.alongMetres);
    if (position.offsetMetres <= legToleranceMetres(leg) + accuracyAllowanceMetres) candidates.push(position);
  }
  return candidates;
}

// Returns the route position reached after moving from the previous fix, or null when the movement does not fit the
// route. The position never jumps to a distant pass of the same street. The heading is null while it is unknown.
export function matchNextPosition(guidance, {coordinates, accuracyMetres, heading, previous}) {
  const movedMetres = distanceMetres(previous.coordinates, coordinates);
  const earliestMetres = previous.alongMetres - Math.max(backwardAllowanceMetres, movedMetres * pathToStraightDistanceRatio);
  const latestMetres = previous.alongMetres + forwardAllowanceMetres + movedMetres * pathToStraightDistanceRatio;
  const expectedMetres = previous.alongMetres + movedMetres;
  const cost = position =>
    position.offsetMetres +
    Math.abs(position.alongMetres - expectedMetres) * continuityWeight +
    directionCostMetres(guidance, position.segmentIndex, heading);
  return candidatesWithin(guidance, coordinates, accuracyMetres)
    .filter(position => position.alongMetres >= earliestMetres && position.alongMetres <= latestMetres)
    .reduce((best, position) => (!best || cost(position) < cost(best) ? position : best), null);
}

// Returns where someone joins the route: the first pass that is about as near as the nearest one. A route that uses one
// street twice is rejoined on the part still ahead of passedMetres, unless only the part behind is near.
export function matchFirstPosition(guidance, {coordinates, accuracyMetres, passedMetres = 0}) {
  const allCandidates = candidatesWithin(guidance, coordinates, accuracyMetres);
  const candidatesAhead = allCandidates.filter(
    position => position.alongMetres >= passedMetres - backwardAllowanceMetres
  );
  const candidates = candidatesAhead.length ? candidatesAhead : allCandidates;
  const passLimitMetres = Math.min(...candidates.map(position => position.offsetMetres)) + samePassMetres;
  let match = null;
  for (const position of candidates) {
    if (position.offsetMetres > passLimitMetres) continue;
    // One pass stays near the person all the way, so it also turns the corner between its segments near them.
    const segmentStart = guidance.path.coordinates[position.segmentIndex];
    const continuesPass =
      match?.lastSegmentIndex === position.segmentIndex - 1 &&
      distanceMetres(segmentStart, coordinates) <= passLimitMetres;
    if (match && !continuesPass) break;
    const isNearer = !match || position.offsetMetres < match.position.offsetMetres;
    match = {position: isNearer ? position : match.position, lastSegmentIndex: position.segmentIndex};
  }
  return match?.position ?? null;
}

export function distanceToRouteMetres(guidance, coordinates) {
  let nearestMetres = Infinity;
  for (let segmentIndex = 0; segmentIndex < guidance.path.coordinates.length - 1; segmentIndex++)
    nearestMetres = Math.min(nearestMetres, nearestOnSegment(guidance.path, segmentIndex, coordinates).offsetMetres);
  return nearestMetres;
}

// Returns the direction the route takes from here, for a camera that has no movement to follow yet.
export function routeBearing(guidance, alongMetres) {
  const startMetres = Math.min(alongMetres, guidance.path.lengthMetres - lookAheadMetres);
  const start = positionAlong(guidance.path, startMetres);
  const end = positionAlong(guidance.path, Math.max(0, startMetres) + lookAheadMetres);
  return bearingDegrees(coordinateAt(guidance.path, start), coordinateAt(guidance.path, end));
}
