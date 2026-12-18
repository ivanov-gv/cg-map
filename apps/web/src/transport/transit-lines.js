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

// Returns Podgorica lines whose route variants include the selected stop, sorted by route number.
export function linesAtStop(routes, stopEntityId) {
  const podgoricaLinesByNumber = podgoricaLineByNumber(routes);
  const podgoricaLines = [...podgoricaLinesByNumber.values()];
  const linesByEntityId = new Map(podgoricaLines.map(line => [line.entityId, line]));
  const linesByDirectionEntityId = new Map();
  for (const direction of routes.directions) {
    const line = linesByEntityId.get(direction.lineEntityId);
    if (line) linesByDirectionEntityId.set(direction.entityId, line);
  }

  const linesAtSelectedStop = new Map();
  for (const variant of routes.variants) {
    if (!variant.stops.includes(stopEntityId)) continue;
    const line = linesByDirectionEntityId.get(variant.directionEntityId);
    if (line) linesAtSelectedStop.set(line.number, line);
  }

  return [...linesAtSelectedStop.values()].sort((firstLine, secondLine) =>
    firstLine.number.localeCompare(secondLine.number, 'en', {numeric: true})
  );
}

// Returns route geometry and the directions for one canonical line.
export function lineRoute(line, routes, stopsByEntityId) {
  const colour = line.colour ?? defaultLineColour;
  const lineDirections = routes.directions.filter(direction => direction.lineEntityId === line.entityId);
  const stopIdsByDirection = new Map(lineDirections.map(direction => [direction.entityId, new Set()]));
  const stopIds = new Set();
  const features = [];
  let hasStreetPathForEveryVariant = true;

  for (const variant of routes.variants) {
    const directionStopIds = stopIdsByDirection.get(variant.directionEntityId);
    if (!directionStopIds) continue;

    const hasStreetPath = variant.path !== undefined;
    if (!hasStreetPath) hasStreetPathForEveryVariant = false;
    const coordinates = hasStreetPath ? variant.path : [];
    for (const variantStop of variant.stops) {
      const isTurn = typeof variantStop !== 'string';
      if (isTurn && !hasStreetPath) coordinates.push(variantStop.turn);
      if (isTurn) continue;

      stopIds.add(variantStop);
      directionStopIds.add(variantStop);
      if (hasStreetPath) continue;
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

  return {
    colour,
    directions,
    features,
    hasStreetPathForEveryVariant: features.length > 0 && hasStreetPathForEveryVariant,
    stopIds
  };
}

// Returns the eight-way compass direction, or undefined for an unknown bearing.
export function compassWord(bearingDegrees) {
  if (!Number.isFinite(bearingDegrees)) return undefined;

  const normalizedBearingDegrees = ((bearingDegrees % fullCircleDegrees) + fullCircleDegrees) % fullCircleDegrees;
  const sectorIndex = Math.floor((normalizedBearingDegrees + degreesPerCompassSector / 2) / degreesPerCompassSector);
  return compassWords[sectorIndex % compassWords.length];
}

// Returns card text and direction data for one live line selection.
function lineName(line) {
  const name = line?.name ?? line?.number ?? '';
  const namePrefix = `L${line.number} `;
  return name.startsWith(namePrefix) ? name.slice(namePrefix.length) : name;
}

function routeSource(hasStreetPathForEveryVariant, sourceDate) {
  const routeDescription = hasStreetPathForEveryVariant
    ? 'path along the streets: OpenStreetMap routing.'
    : 'drawn stop to stop.';
  return `Route: ePodgorica snapshot ${sourceDate}, ${routeDescription}`;
}

// Returns a line summary and direction data, with a bus heading only for a live vehicle selection.
export function busCard({liveLine, line, route, busCount, bearing, sourceDate}) {
  const lineNumber = liveLine ?? line?.number;
  const busNoun = busCount === 1 ? 'bus' : 'buses';
  const lineSummary = liveLine === undefined
    ? `${busCount} ${busNoun} on the map`
    : `${busCount} ${busNoun} of this line on the map`;
  const card = {
    eyebrow: liveLine === undefined ? `Line ${lineNumber}` : `Bus · line ${lineNumber}`,
    title: line ? lineName(line) : lineNumber,
    summary: lineSummary,
    directions: route?.directions ?? [],
    source: `Live positions: ePodgorica. ${routeSource(route?.hasStreetPathForEveryVariant, sourceDate)}`,
    routeKnown: Boolean(line)
  };

  const vehicleHeading = compassWord(bearing);
  if (vehicleHeading !== undefined) card.vehicleHeading = vehicleHeading;
  return card;
}

// Returns the stop card rows and line-chip data without implying arrival times.
export function stopCard({stop, lines, sourceDate}) {
  const lineCards = lines.map(({line, route, busCount}) => {
    const busNoun = busCount === 1 ? 'bus' : 'buses';
    return {
      number: line.number,
      colour: route.colour,
      heading: lineName(line),
      busCountText: `${busCount} ${busNoun} on the map`
    };
  });
  const hasStreetPathForEveryVariant = lines.length > 0 && lines.every(({route}) =>
    route?.hasStreetPathForEveryVariant
  );
  const routeSourceText = hasStreetPathForEveryVariant
    ? `${routeSource(hasStreetPathForEveryVariant, sourceDate)} `
    : '';
  const card = {
    eyebrow: 'Bus stop',
    title: stop.properties.name ?? stop.properties.entityId,
    source: `Stop: ePodgorica snapshot ${sourceDate}. Live positions: ePodgorica. ${routeSourceText}No timetable or arrival times.`,
    chips: lineCards.map(({number, colour}) => ({number, colour})),
    sections: lineCards.map(({number, heading, busCountText}) => ({
      id: `line-${number}`,
      lineNumber: number,
      heading,
      rows: [{label: '', value: busCountText}]
    }))
  };
  if (lineCards.length === 0) card.subtitle = 'No lines in the route data stop here.';
  return card;
}