import {geometryAreaSquareMetres} from './geometry-measures.js';
import {pointInsidePolygon} from './geometry-validation.js';

// The parts of the height at which the shape is measured, from the middle outward: of equally wide places the middle one
// is the best for a label.
const scanHeights = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9];
// Widths that differ by less than this share are the same, but for rounding.
const widthTolerance = 1e-6;

function crossingsAt(latitude, rings) {
  const crossings = [];
  for (const ring of rings) {
    for (let index = 1; index < ring.length; index += 1) {
      const [start, end] = [ring[index - 1], ring[index]];
      if (start[1] > latitude === end[1] > latitude) continue;
      crossings.push(start[0] + ((latitude - start[1]) / (end[1] - start[1])) * (end[0] - start[0]));
    }
  }
  return crossings.sort((first, second) => first - second);
}

// The middle of the widest stretch inside the shape on a few parallel lines: a place for a label or a place marker that
// is inside any shape, including one with a courtyard, which a centre of corners is not.
export function interiorPoint(rings) {
  const latitudes = rings[0].map(([, latitude]) => latitude);
  const south = Math.min(...latitudes);
  const height = Math.max(...latitudes) - south;
  let widest = {width: -1, point: rings[0][0]};
  for (const share of scanHeights) {
    const latitude = south + height * share;
    const crossings = crossingsAt(latitude, rings);
    for (let index = 0; index + 1 < crossings.length; index += 2) {
      const width = crossings[index + 1] - crossings[index];
      if (width > widest.width * (1 + widthTolerance)) widest = {width, point: [(crossings[index] + crossings[index + 1]) / 2, latitude]};
    }
  }
  return widest.point;
}

export const isInside = (point, rings) => pointInsidePolygon(point, rings);

// One place that stands for a shape: the point itself, or a point inside its largest part. null without a shape, and for
// a line, which no object of the Editor is reduced to.
export function pointOf(geometry) {
  if (geometry?.type === 'Point') return geometry.coordinates.length > 0 ? geometry.coordinates : null;
  if (geometry?.type === 'Polygon') return geometry.coordinates.length > 0 ? interiorPoint(geometry.coordinates) : null;
  if (geometry?.type !== 'MultiPolygon' || geometry.coordinates.length === 0) return null;
  const areaOf = coordinates => geometryAreaSquareMetres({type: 'Polygon', coordinates});
  const largest = geometry.coordinates.reduce((first, second) => (areaOf(second) > areaOf(first) ? second : first));
  return interiorPoint(largest);
}
