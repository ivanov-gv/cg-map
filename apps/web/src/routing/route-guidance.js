// Describes a planned route for navigation: one continuous path, every action placed by its distance along it, and what
// is left of it.
// Pure: no DOM, storage or network.
import {distanceMetres, measurePath, positionAlong, slicePath} from '../shared/path-geometry.js';
import {roadInstruction} from './route-instructions.js';

// A walk between two stops of the same pole is not an action worth listing or announcing.
export const minimumWalkingLegMetres = 10;
// The next leg or the arrival already names the place where a leg starts and ends.
const legBoundaryManeuvers = new Set(['depart', 'arrive']);

// Returns each leg's place on the joined path. Straight joins cover the gap between a road the provider snapped to and
// the stop beside it.
function joinLegs(legs) {
  const coordinates = [];
  const vertexRanges = legs.map(leg => {
    const firstVertex = coordinates.length;
    coordinates.push(...leg.coordinates);
    return {firstVertex, lastVertex: coordinates.length - 1};
  });
  const path = measurePath(coordinates);
  const placedLegs = legs.map((leg, legIndex) => ({
    kind: leg.kind,
    startMetres: path.vertexDistancesMetres[vertexRanges[legIndex].firstVertex],
    endMetres: path.vertexDistancesMetres[vertexRanges[legIndex].lastVertex],
    durationSeconds: leg.duration,
    isApproximate: Boolean(leg.approximate)
  }));
  return {path, legs: placedLegs};
}

// The provider measures the earth slightly differently, so its step distances are scaled to the drawn leg.
function roadSteps(leg, {startMetres, endMetres}) {
  const scale = leg.distance > 0 ? (endMetres - startMetres) / leg.distance : 1;
  let travelledMetres = 0;
  return (leg.steps ?? []).flatMap(step => {
    const atMetres = startMetres + travelledMetres * scale;
    travelledMetres += step.distance;
    if (legBoundaryManeuvers.has(step.type)) return [];
    return [{atMetres, instruction: roadInstruction(step)}];
  });
}

const busSteps = (leg, {startMetres, endMetres}) => [
  {action: 'board', atMetres: startMetres, instruction: `Board ${leg.name} at ${leg.from}`},
  {action: 'leave', atMetres: endMetres, instruction: `Get off at ${leg.to}`}
];

// Call with a complete planner result. Steps are ordered by distance, and the last one is the arrival. A route ends on
// the nearest road or path, so the guidance also says how far the destination itself still is from there.
export function routeGuidance(route, destination) {
  const {path, legs} = joinLegs(route.legs);
  const steps = route.legs.flatMap((leg, legIndex) => {
    if (leg.kind === 'bus') return busSteps(leg, legs[legIndex]);
    const isShortWalk = leg.kind === 'walk' && leg.distance < minimumWalkingLegMetres;
    return isShortWalk ? [] : roadSteps(leg, legs[legIndex]);
  });
  steps.push({
    action: 'arrive',
    atMetres: path.lengthMetres,
    instruction: `Arrive at ${destination.name}`
  });
  const destinationGapMetres = distanceMetres(path.coordinates.at(-1), destination.coordinates);
  return {path, legs, steps, destinationGapMetres};
}

function remainingCoordinates(coordinates, passedMetres) {
  if (passedMetres <= 0) return coordinates;
  const path = measurePath(coordinates);
  if (passedMetres >= path.lengthMetres) return [];
  return slicePath(path, positionAlong(path, passedMetres), positionAlong(path, path.lengthMetres));
}

// Splits a route at a distance along its path: the line already travelled, and the line still ahead for each leg. Either
// is empty where nothing of it is left.
export function splitRoute(route, passedMetres) {
  const {path, legs} = joinLegs(route.legs);
  const passedPosition = positionAlong(path, passedMetres);
  return {
    passedCoordinates: passedMetres > 0 ? slicePath(path, positionAlong(path, 0), passedPosition) : [],
    remainingLegCoordinates: route.legs.map(({coordinates}, legIndex) =>
      remainingCoordinates(coordinates, passedMetres - legs[legIndex].startMetres)
    )
  };
}
