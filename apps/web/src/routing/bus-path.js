// Finds where a bus variant's stops lie on its street path, so one ride can be drawn exactly where the bus drives.
import {measurePath, nearestOnSegment, slicePath} from '../shared/path-geometry.js';

// Every published stop lies within 19 m of its variant's path. A wider gap means the path does not serve the stop.
const maximumStopOffsetMetres = 60;
// Montenegro drives on the right, so a bus serves stops on its right. Where a line drives one street both ways, this
// tells the two passes apart: a pass with the stop on its left must be this much closer to win.
const leftSidePenaltyMetres = 10;
// 80 km/h, faster than buses drive between stops here. The rounded timetable is sometimes faster still, so exceeding it
// makes a pass less likely and never rules it out.
const maximumAverageMetresPerSecond = 22;

// The places where the path comes nearest to the stop before moving away again: one or a few for every time it passes.
// A bend is such a place only when neither street that meets there gets nearer to the stop.
function passesOfStop(measuredPath, stopCoordinate) {
  const segmentCount = measuredPath.coordinates.length - 1;
  const positions = Array.from({length: segmentCount}, (_, segmentIndex) =>
    nearestOnSegment(measuredPath, segmentIndex, stopCoordinate)
  );
  return positions.filter(({segmentIndex, fraction, offsetMetres}) => {
    const continuesOnNext = fraction === 1 && segmentIndex < segmentCount - 1;
    const isNearerOnPrevious = fraction === 0 && segmentIndex > 0 && positions[segmentIndex - 1].fraction < 1;
    return !continuesOnNext && !isNearerOnPrevious && offsetMetres <= maximumStopOffsetMetres;
  });
}

const stopCost = ({offsetMetres, isLeftOfTravel}) => (offsetMetres + (isLeftOfTravel ? leftSidePenaltyMetres : 0)) ** 2;

// The metres that the bus could not have driven in the scheduled time. A few of them hardly matter; a needless detour of
// hundreds outweighs the side of the street.
const scheduleCost = (previousPass, pass, scheduledSeconds) =>
  Math.max(0, pass.alongMetres - previousPass.alongMetres - scheduledSeconds * maximumAverageMetresPerSecond);

// Returns the pass with the cheapest way to have reached it. A bus serves its stops in order, so the previous stop lies
// before this pass; without such a stop the pass has an infinite cost.
function cheapestMatch(pass, previousMatches, scheduledSeconds) {
  let cheapest = {pass, cost: Infinity, previousMatch: null};
  for (const previousMatch of previousMatches) {
    if (previousMatch.pass.alongMetres > pass.alongMetres) continue;
    const cost = previousMatch.cost + stopCost(pass) + scheduleCost(previousMatch.pass, pass, scheduledSeconds);
    if (cost < cheapest.cost) cheapest = {pass, cost, previousMatch};
  }
  return cheapest;
}

// Returns each stop's position on the path, or null when the path does not serve them all in order. All stops are
// matched together because the nearest point alone picks the wrong pass where a line loops or drives a street both ways.
function stopPositions(measuredPath, stopCoordinates, stopOffsetsSeconds) {
  let matches = passesOfStop(measuredPath, stopCoordinates[0]).map(pass => ({
    pass,
    cost: stopCost(pass),
    previousMatch: null
  }));
  for (let stopIndex = 1; stopIndex < stopCoordinates.length; stopIndex++) {
    const previousMatches = matches;
    const scheduledSeconds = stopOffsetsSeconds[stopIndex] - stopOffsetsSeconds[stopIndex - 1];
    matches = passesOfStop(measuredPath, stopCoordinates[stopIndex])
      .map(pass => cheapestMatch(pass, previousMatches, scheduledSeconds))
      .filter(({cost}) => cost < Infinity);
  }

  // A path ends at its last stop, even where it passed that stop before.
  let match = matches.at(-1);
  if (!match) return null;
  const positions = [];
  while (match) {
    positions.unshift(match.pass);
    match = match.previousMatch;
  }
  return positions;
}

// Returns the street coordinates a bus drives from the boarding stop to the exit stop, or null when the variant has no
// path that serves its stops. The offsets are the variant's scheduled seconds from its first stop, one for each stop.
export function busPathBetweenStops({path, stopCoordinates, stopOffsetsSeconds, boardingIndex, exitIndex}) {
  if (!Array.isArray(path) || path.length < 2) return null;
  const measuredPath = measurePath(path);
  const positions = stopPositions(measuredPath, stopCoordinates, stopOffsetsSeconds);
  return positions && slicePath(measuredPath, positions[boardingIndex], positions[exitIndex]);
}
