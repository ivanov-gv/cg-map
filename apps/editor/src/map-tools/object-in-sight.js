// Keeps the picked object in sight. The inspector and the panels cover a part of the map, so the map moves as far as
// the object needs to be seen beside them, and no further. Its zoom stays as it was.
// A box is [left, top, right, bottom] in pixels of the map.
import {ringsOf} from '../geometry/area-magnet.js';
import {isOnGround} from '../geometry/area-rings.js';
import {nearestPointOnLine, nearestPointOnOutline} from '../geometry/geometry-measures.js';
import {boundsOfPoints, doBoundsMeet, isWithinBounds} from '../geometry/ring-facts.js';

const coveringSelector = '.workspace-toolbar, .inspector, .utility-panel, #resolve-bar';
// The red ring of a picked point reaches this far around it.
const ringPixels = 20;
// An object that was out of sight comes back with this much room around it, so that its neighbours can be seen too.
const roomPixels = 48;
const moveMilliseconds = 300;

const widthOf = ([left, , right]) => right - left;
const heightOf = ([, top, , bottom]) => bottom - top;
const doesFit = (box, free) => widthOf(box) <= widthOf(free) && heightOf(box) <= heightOf(free);
const sizeOf = box => Math.max(0, widthOf(box)) * Math.max(0, heightOf(box));
const grownBy = ([left, top, right, bottom], pixels) => [left - pixels, top - pixels, right + pixels, bottom + pixels];

// What stays free of a box beside something that covers a part of it: the largest of its four sides.
export function freeBeside(free, cover) {
  if (!doBoundsMeet(free, cover)) return free;
  const [left, top, right, bottom] = free;
  const [coverLeft, coverTop, coverRight, coverBottom] = cover;
  const sides = [
    [left, top, coverLeft, bottom],
    [coverRight, top, right, bottom],
    [left, top, right, coverTop],
    [left, coverBottom, right, bottom]
  ];
  return sides.reduce((largest, side) => (sizeOf(side) > sizeOf(largest) ? side : largest));
}

function shiftAlongAxis([start, end], [freeStart, freeEnd]) {
  const spare = freeEnd - freeStart - (end - start);
  const room = Math.min(roomPixels, spare / 2);
  if (start < freeStart) return start - room - freeStart;
  return end > freeEnd ? end + room - freeEnd : 0;
}

// How far the map must move for a box to be seen in the free one, as [east, south] in pixels. null when all of it is in
// sight already, or when it is larger than the free part.
export function shiftIntoSight(box, free) {
  if (!doesFit(box, free) || isWithinBounds(box, free)) return null;
  const [left, top, right, bottom] = box;
  const [freeLeft, freeTop, freeRight, freeBottom] = free;
  return [shiftAlongAxis([left, right], [freeLeft, freeRight]), shiftAlongAxis([top, bottom], [freeTop, freeBottom])];
}

function freeBox(map) {
  const mapBox = map.getContainer().getBoundingClientRect();
  const covers = [...document.querySelectorAll(coveringSelector)]
    .map(element => element.getBoundingClientRect())
    .filter(({width, height}) => width > 0 && height > 0)
    .map(({left, top, right, bottom}) => [
      left - mapBox.left,
      top - mapBox.top,
      right - mapBox.left,
      bottom - mapBox.top
    ]);
  return covers.reduce(freeBeside, [0, 0, mapBox.width, mapBox.height]);
}

function pointsOf(geometry) {
  if (geometry.type === 'Point') return [geometry.coordinates];
  return geometry.type === 'LineString' ? geometry.coordinates : ringsOf(geometry).flat();
}

// The box that a shape takes on the screen, from its corners alone: a coastline has tens of thousands of points.
function screenBox(points, map) {
  const [west, south, east, north] = boundsOfPoints(points);
  const corners = [
    [west, south],
    [east, south],
    [east, north],
    [west, north]
  ];
  const pixels = corners.map(corner => map.project(corner)).map(({x, y}) => [x, y]);
  return grownBy(boundsOfPoints(pixels), ringPixels);
}

// The place of a shape that is closest to a coordinate, which is the coordinate itself when the shape is there.
function nearestPlace(geometry, coordinate) {
  if (geometry.type === 'Point') return geometry.coordinates;
  if (geometry.type === 'LineString') return nearestPointOnLine(coordinate, geometry.coordinates).coordinate;
  const isAround = isOnGround(coordinate, geometry);
  return isAround ? coordinate : nearestPointOnOutline(coordinate, ringsOf(geometry)).coordinate;
}

// Of an object that is larger than the free part of the map, the place that matters most, or else the one closest to the
// middle of that part.
function boxToShow(geometry, free, map, focus) {
  const whole = screenBox(pointsOf(geometry), map);
  if (doesFit(whole, free)) return whole;
  const [left, top, right, bottom] = free;
  const middle = map.unproject([(left + right) / 2, (top + bottom) / 2]).toArray();
  return screenBox([nearestPlace(geometry, focus ?? middle)], map);
}

// How far the map must move to show a shape in the free box, as shiftIntoSight says it. focus is the place to show of a
// shape that is too large to be seen whole, or null.
export const shiftToShow = (geometry, free, map, focus) => shiftIntoSight(boxToShow(geometry, free, map, focus), free);

// Moves the map when what covers it covers this shape too, or when the shape is outside of the window.
export function bringIntoSight(map, geometry, focus = null) {
  const shift = shiftToShow(geometry, freeBox(map), map, focus);
  if (shift) map.panBy(shift, {duration: moveMilliseconds});
}
