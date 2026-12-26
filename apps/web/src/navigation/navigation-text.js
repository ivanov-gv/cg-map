// What the route card says while navigating. Pure: no DOM, storage or network.
import {positionMessage} from '../shared/status-messages.js';
import {formatDuration, formatRouteDistance} from '../shared/route-text.js';
import {NAVIGATION_PHASE} from './navigation-session.js';

const nowMetres = 15;
const roundingMetres = 10;
// Closer than this, the end of the route and the destination look like the same place.
const destinationGapWorthNamingMetres = 40;
const metresPerKilometre = 1000;

// A fix is rarely exact to the metre, so the countdown moves in steps of ten.
function approachText(metres) {
  if (metres < nowMetres) return 'Now';
  const roundedMetres = metres < metresPerKilometre ? Math.round(metres / roundingMetres) * roundingMetres : metres;
  return `In ${formatRouteDistance(roundedMetres)}`;
}

function remainingText({remainingMetres, remainingSeconds, hasBusAhead}) {
  const waiting = hasBusAhead ? ' + waiting' : '';
  return `~${formatDuration(remainingSeconds)}${waiting} · ${formatRouteDistance(remainingMetres)} left`;
}

// No path is invented between the person and the route: the line on the map shows where to go.
function offRouteText({hasJoinedRoute, routeDistanceMetres}) {
  const approach = `${formatRouteDistance(routeDistanceMetres)} from the route`;
  if (hasJoinedRoute)
    return {approach, instruction: 'You are off the route', progress: 'Go back to the line, or ask for a new route.'};
  return {approach, instruction: 'Go to the route', progress: 'Navigation begins when you reach the line.'};
}

function arrivalText({destinationGapMetres}) {
  const isDestinationAway = destinationGapMetres > destinationGapWorthNamingMetres;
  const gap = isDestinationAway ? `The destination is ${formatRouteDistance(destinationGapMetres)} from here. ` : '';
  return `${gap}Press Finish to close the route.`;
}

export function navigationText(status, snapshot) {
  const instruction = status.nextStep.instruction;
  switch (status.phase) {
    case NAVIGATION_PHASE.WAITING:
      return {approach: 'Waiting for location', instruction: positionMessage(snapshot), progress: remainingText(status)};
    case NAVIGATION_PHASE.LOST:
      return {approach: 'Location lost', instruction, progress: positionMessage(snapshot)};
    case NAVIGATION_PHASE.OFF_ROUTE:
      return offRouteText(status);
    case NAVIGATION_PHASE.ARRIVED:
      return {approach: 'End of the route', instruction, progress: arrivalText(status)};
    default: {
      const uncertainty = snapshot.state === 'approximate' ? ' · approximate location' : '';
      return {approach: approachText(status.nextStepMetres), instruction, progress: remainingText(status) + uncertainty};
    }
  }
}
