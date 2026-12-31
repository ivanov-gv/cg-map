// Splitting, joining and connecting roads, as pure edits of their features. What else changes with them is in
// graph-changes.js and joint-edits.js.
import {insertVertex, roundedCoordinate} from '../../geometry/geometry-editing.js';
import {nearestPointOnLine} from '../../geometry/geometry-measures.js';
import {identityFields} from '../../source-data/object-identity.js';

// Two ends closer than this, in degrees, are one junction: source coordinates have six decimals.
const samePointDegrees = 1.5e-6;

export const isSamePoint = (first, second) =>
  Math.abs(first[0] - second[0]) < samePointDegrees && Math.abs(first[1] - second[1]) < samePointDegrees;

export const endsOf = ({geometry}) => [geometry.coordinates[0], geometry.coordinates.at(-1)];

function without(properties, names) {
  return Object.fromEntries(Object.entries(properties).filter(([name]) => !names.includes(name)));
}

// Returns why a road cannot be split at this point, or null.
export function splitProblem({geometry}, vertexIndex) {
  const isInner = vertexIndex > 0 && vertexIndex < geometry.coordinates.length - 1;
  return isInner ? null : 'Pick a point between the ends of the road.';
}

// The road up to a point, which keeps its identity, and a new road from that point on. Both end there at one node.
export function splitRoad(road, vertexIndex, {node, secondId}) {
  const {coordinates} = road.geometry;
  const first = {
    ...road,
    properties: {...road.properties, endNode: node},
    geometry: {...road.geometry, coordinates: coordinates.slice(0, vertexIndex + 1)}
  };
  const second = {
    type: 'Feature',
    properties: {entityId: secondId, ...without(road.properties, identityFields), startNode: node},
    geometry: {...road.geometry, coordinates: coordinates.slice(vertexIndex)}
  };
  return [first, second];
}

function reversedRoad(road) {
  const {startNode, endNode} = road.properties;
  return {
    ...road,
    properties: {...road.properties, startNode: endNode, endNode: startNode},
    geometry: {...road.geometry, coordinates: road.geometry.coordinates.toReversed()}
  };
}

// Two roads that meet end to end as one, {feature, meetingIndex}, or null when they do not meet. It has the facts of the
// first, and the second one turns around where it has to. meetingIndex is the point where they met.
export function joinedRoad(first, second) {
  const [firstStart, firstEnd] = endsOf(first);
  const [secondStart, secondEnd] = endsOf(second);
  const orders = [
    {meets: isSamePoint(firstEnd, secondStart), head: first, tail: second},
    {meets: isSamePoint(firstEnd, secondEnd), head: first, tail: reversedRoad(second)},
    {meets: isSamePoint(firstStart, secondEnd), head: second, tail: first},
    {meets: isSamePoint(firstStart, secondStart), head: reversedRoad(second), tail: first}
  ];
  const order = orders.find(({meets}) => meets);
  if (!order) return null;
  const {head, tail} = order;
  const {startNode} = head.properties;
  const {endNode} = tail.properties;
  // An end without a node, at the edge of the detailed map, stays without one.
  const farEnds = {...(startNode ? {startNode} : {}), ...(endNode ? {endNode} : {})};
  const properties = {...without(first.properties, ['startNode', 'endNode']), ...farEnds};
  const coordinates = [...head.geometry.coordinates, ...tail.geometry.coordinates.slice(1)];
  const feature = {...first, properties, geometry: {...first.geometry, coordinates}};
  return {feature, meetingIndex: head.geometry.coordinates.length - 1};
}

// The road with a point where another one meets it, or null when it has one there or passes too far away. Roads that
// share a point are joined.
export function withJunctionAt(road, coordinate, toleranceMetres) {
  const {coordinates} = road.geometry;
  if (coordinates.some(point => isSamePoint(point, coordinate))) return null;
  const nearest = nearestPointOnLine(coordinate, coordinates);
  if (nearest.distanceMetres > toleranceMetres) return null;
  const geometry = insertVertex(road.geometry, {vertexIndex: nearest.segmentIndex});
  geometry.coordinates[nearest.segmentIndex + 1] = roundedCoordinate(coordinate);
  return {...road, geometry};
}

// A point of the road about halfway, which stands for it where one place is needed.
export const middleOfRoad = ({geometry: {coordinates}}) => coordinates[Math.floor(coordinates.length / 2)];
