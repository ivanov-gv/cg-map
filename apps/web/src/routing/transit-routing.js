import {distanceKilometres} from '../shared/core.js';
import {busPathBetweenStops} from './bus-path.js';
import {measurePath} from '../shared/path-geometry.js';

// These are search heuristics, not a timetable or live departure predictions.
const walkingMetresPerKilometre = 1300;
const walkingMetresPerSecond = 1.3;
const maximumAccessWalkMetres = 1000;
const maximumTransferWalkMetres = 250;
const maximumAccessStops = 12;
const boardingPenaltySeconds = 300;
const maximumBoardings = 2;

// Straight links are deliberately marked approximate until the road router can replace them.
function walkingLeg(from, to, name) {
  const distanceMetres = distanceKilometres(from, to) * walkingMetresPerKilometre;
  return {
    kind: 'walk',
    coordinates: [from, to],
    distance: distanceMetres,
    duration: distanceMetres / walkingMetresPerSecond,
    name,
    approximate: true
  };
}

// Seed only the nearest reachable stops to keep the two boarding rounds bounded.
function accessLabels(stopsByEntityId, from) {
  const accessibleStops = [...stopsByEntityId].map(([entityId, feature]) => ({
    entityId,
    leg: walkingLeg(
      from,
      feature.geometry.coordinates,
      `Walk to ${feature.properties.name ?? entityId}`
    )
  }))
    .filter(({leg}) => leg.distance <= maximumAccessWalkMetres)
    .sort((first, second) => first.leg.distance - second.leg.distance)
    .slice(0, maximumAccessStops);
  return new Map(accessibleStops.map(({entityId, leg}) => [entityId, {cost: leg.duration, legs: [leg]}]));
}

// A ride found by the search. Its line on the map is added only for the chosen result: matching a street path for every
// ride the search considers would repeat that work thousands of times.
function busLeg(stopsByEntityId, variant, direction, line, timingProfile, boardingIndex, exitIndex) {
  const route = line.number ?? line.name ?? line.entityId;
  return {
    kind: 'bus',
    route,
    colour: line.colour ?? null,
    name: `Bus ${route} toward ${direction.headsign || line.name || route}`,
    from: stopsByEntityId.get(variant.stops[boardingIndex]).properties.name ?? variant.stops[boardingIndex],
    to: stopsByEntityId.get(variant.stops[exitIndex]).properties.name ?? variant.stops[exitIndex],
    stopCount: exitIndex - boardingIndex,
    duration: timingProfile.offsets[exitIndex] - timingProfile.offsets[boardingIndex],
    ride: {variant, stopOffsetsSeconds: timingProfile.offsets, boardingIndex, exitIndex}
  };
}

// Draws a ride along the streets the bus drives. Without a usable street path it falls back to a line between the
// stops, marked approximate so it never looks like a road.
function withBusGeometry(stopsByEntityId, leg) {
  if (leg.kind !== 'bus') return leg;
  const {ride, ...publishedLeg} = leg;
  const {variant, stopOffsetsSeconds, boardingIndex, exitIndex} = ride;
  const stopCoordinates = variant.stops.map(stopId => stopsByEntityId.get(stopId)?.geometry.coordinates);
  const hasEveryStop = stopCoordinates.every(Boolean);
  const streetPath = hasEveryStop
    ? busPathBetweenStops({path: variant.path, stopCoordinates, stopOffsetsSeconds, boardingIndex, exitIndex})
    : null;
  const coordinates = streetPath ?? stopCoordinates.slice(boardingIndex, exitIndex + 1).filter(Boolean);
  return {
    ...publishedLeg,
    coordinates,
    distance: measurePath(coordinates).lengthMetres,
    approximate: !streetPath
  };
}

// One boarding round joins canonical records and retains the cheapest arrival at each stop.
function rideVariants(routes, stopsByEntityId, labels) {
  const arrivals = new Map();
  for (const variant of routes.variants) {
    const direction = routes.directions.find(record => record.entityId === variant.directionEntityId);
    const line = routes.lines.find(record => record.entityId === direction?.lineEntityId);
    const timingProfile = routes.timingProfiles.find(record => record.variantEntityId === variant.entityId);
    const hasCompleteTiming = timingProfile?.offsets?.length === variant.stops.length;
    if (!direction || !line || !hasCompleteTiming) continue;
    addVariantArrivals(stopsByEntityId, variant, direction, line, timingProfile, labels, arrivals);
  }
  return arrivals;
}

// The immutable input labels keep one variant scan from becoming an extra boarding round.
function addVariantArrivals(stopsByEntityId, variant, direction, line, timingProfile, labels, arrivals) {
  for (let boardingIndex = 0; boardingIndex < variant.stops.length - 1; boardingIndex++) {
    const beforeBoarding = labels.get(variant.stops[boardingIndex]);
    if (!beforeBoarding) continue;
    for (let exitIndex = boardingIndex + 1; exitIndex < variant.stops.length; exitIndex++) {
      const duration = timingProfile.offsets[exitIndex] - timingProfile.offsets[boardingIndex];
      if (duration <= 0) continue;
      const stopId = variant.stops[exitIndex];
      const cost = beforeBoarding.cost + boardingPenaltySeconds + duration;
      if (arrivals.has(stopId) && arrivals.get(stopId).cost <= cost) continue;
      const leg = busLeg(stopsByEntityId, variant, direction, line, timingProfile, boardingIndex, exitIndex);
      arrivals.set(stopId, {cost, legs: [...beforeBoarding.legs, leg]});
    }
  }
}

// Keep the best previous result when the next round offers no cheaper exit walk.
function bestDestination(stopsByEntityId, arrivals, to, best) {
  for (const [stopId, label] of arrivals) {
    const exit = walkingLeg(stopsByEntityId.get(stopId).geometry.coordinates, to, 'Walk to destination');
    if (exit.distance > maximumAccessWalkMetres) continue;
    const cost = label.cost + exit.duration;
    if (!best || cost < best.cost) best = {cost, legs: [...label.legs, exit]};
  }
  return best;
}

// Transfers start from bus arrivals only, so walking links cannot chain into an unbounded walk.
function transferLabels(stopsByEntityId, arrivals) {
  const labels = new Map(arrivals);
  for (const [stopId, label] of arrivals) {
    for (const [otherStopId, stop] of stopsByEntityId) {
      if (otherStopId === stopId) continue;
      const leg = walkingLeg(
        stopsByEntityId.get(stopId).geometry.coordinates,
        stop.geometry.coordinates,
        `Transfer on foot to ${stop.properties.name ?? otherStopId}`
      );
      if (leg.distance > maximumTransferWalkMetres) continue;
      const cost = label.cost + leg.duration;
      if (!labels.has(otherStopId) || cost < labels.get(otherStopId).cost) {
        labels.set(otherStopId, {cost, legs: [...label.legs, leg]});
      }
    }
  }
  return labels;
}

// Two boarding rounds: direct buses or one transfer. Search penalties choose the result but are
// excluded from its displayed duration: timetables/live positions do not predict waiting time.
export function planTransit(routes, stopsByEntityId, from, to) {
  let labels = accessLabels(stopsByEntityId, from);
  let best = null;
  for (let round = 0; round < maximumBoardings; round++) {
    const arrivals = rideVariants(routes, stopsByEntityId, labels);
    best = bestDestination(stopsByEntityId, arrivals, to, best);
    labels = round === 0 ? transferLabels(stopsByEntityId, arrivals) : new Map(arrivals);
  }
  if (!best) {
    throw new Error(
      'No bus suggestion found within a 1 km walk of these points. Try stops nearer the bus network.'
    );
  }
  const legs = best.legs.map(leg => withBusGeometry(stopsByEntityId, leg));
  return {
    mode: 'transit',
    legs,
    duration: legs.reduce((total, leg) => total + leg.duration, 0),
    distance: legs.reduce((total, leg) => total + leg.distance, 0),
    retrievedAt: routes.retrievedAt
  };
}
