const defaultLineColour = '#1769aa';
const compassWords = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const degreesPerCompassSector = 45;
const fullCircleDegrees = degreesPerCompassSector * compassWords.length;

// Returns Podgorica lines keyed by their exact published number.
export function podgoricaLineByNumber(routes) {
  const linesByNumber = new Map();
  for (const line of routes.lines) {
    const hasPodgoricaMembership = (line.sourceMemberships ?? [])
      .some(sourceMembership => sourceMembership.sourceEntityId.startsWith('epodgorica:'));
    if (!hasPodgoricaMembership) continue;
    linesByNumber.set(line.number, line);
  }
  return linesByNumber;
}

// Returns stop-to-stop line geometry and the directions for one canonical line.
export function lineRoute(line, routes, stopsByEntityId) {
  const colour = line.colour ?? defaultLineColour;
  const lineDirections = routes.directions.filter(direction => direction.lineEntityId === line.entityId);
  const stopIdsByDirection = new Map(lineDirections.map(direction => [direction.entityId, new Set()]));
  const stopIds = new Set();
  const features = [];

  for (const variant of routes.variants) {
    const directionStopIds = stopIdsByDirection.get(variant.directionEntityId);
    if (!directionStopIds) continue;

    const coordinates = [];
    for (const variantStop of variant.stops) {
      if (typeof variantStop !== 'string') {
        coordinates.push(variantStop.turn);
        continue;
      }

      stopIds.add(variantStop);
      directionStopIds.add(variantStop);
      const stop = stopsByEntityId.get(variantStop);
      if (!stop) continue;
      coordinates.push(stop.geometry.coordinates);
    }

    features.push({
      type: 'Feature',
      properties: {lineEntityId: line.entityId, colour},
      geometry: {type: 'LineString', coordinates}
    });
  }

  // Count each stop once per direction, even when several variants include it.
  const directions = lineDirections.map(direction => ({
    headsign: direction.headsign,
    stopCount: stopIdsByDirection.get(direction.entityId).size
  }));

  return {colour, directions, features, stopIds};
}

// Returns the eight-way compass direction, or undefined for an unknown bearing.
export function compassWord(bearingDegrees) {
  if (!Number.isFinite(bearingDegrees)) return undefined;

  const normalizedBearingDegrees = ((bearingDegrees % fullCircleDegrees) + fullCircleDegrees) % fullCircleDegrees;
  const sectorIndex = Math.floor((normalizedBearingDegrees + degreesPerCompassSector / 2) / degreesPerCompassSector);
  return compassWords[sectorIndex % compassWords.length];
}

// Returns card text and direction data for one live line selection.
export function busCard({liveLine, line, route, busCount, bearing, sourceDate}) {
  const lineName = line?.name ?? liveLine;
  const namePrefix = `L${liveLine} `;
  const title = lineName.startsWith(namePrefix) ? lineName.slice(namePrefix.length) : lineName;
  const busNoun = busCount === 1 ? 'bus' : 'buses';
  const card = {
    eyebrow: `Bus · line ${liveLine}`,
    title,
    summary: `${busCount} ${busNoun} of this line on the map`,
    directions: route?.directions ?? [],
    source: `Live positions: ePodgorica. Route: ePodgorica snapshot ${sourceDate}, drawn stop to stop.`,
    routeKnown: Boolean(line)
  };

  const thisBus = compassWord(bearing);
  if (thisBus !== undefined) card.thisBus = thisBus;
  return card;
}