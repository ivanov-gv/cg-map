import {segmentsIntersect} from './geometry-validation.js';
import {boundsOfPoints, doBoundsMeet, isWithinBounds} from './ring-facts.js';

// A segment with both ends outside of a box passes through it exactly when it meets one of the diagonals of the box.
function doesSegmentMeet(start, end, bounds) {
  if (!doBoundsMeet(boundsOfPoints([start, end]), bounds)) return false;
  if ([start, end].some(point => isWithinBounds([...point, ...point], bounds))) return true;
  const [west, south, east, north] = bounds;
  const diagonals = [
    [[west, south], [east, north]],
    [[west, north], [east, south]]
  ];
  return diagonals.some(diagonal => segmentsIntersect(start, end, ...diagonal));
}

// Whether a line runs through a box, given as [west, south, east, north]. A line can also be a single point.
export const isLineInBounds = (line, bounds) =>
  line.some((point, index) => doesSegmentMeet(line[Math.max(0, index - 1)], point, bounds));
