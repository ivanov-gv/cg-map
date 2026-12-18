// Interpolate the vehicle's position and keep the earlier sample's optional bearing.
export function vehiclePositionAt(vehicle, secondsSinceStart) {
  const positions = vehicle?.positions;
  if (!Array.isArray(positions) || positions.length === 0) {
    throw new Error('Vehicle positions must contain at least one sample');
  }
  if (!Number.isFinite(secondsSinceStart)) {
    throw new Error('Seconds since vehicle start must be finite');
  }

  const lastPositionIndex = positions.length - 1;
  const elapsedSeconds = Math.max(0, secondsSinceStart);
  const previousPositionIndex = Math.min(Math.floor(elapsedSeconds), lastPositionIndex);
  const nextPositionIndex = Math.min(previousPositionIndex + 1, lastPositionIndex);
  const interpolationAmount = previousPositionIndex === nextPositionIndex ? 0 : elapsedSeconds - previousPositionIndex;
  const previousPosition = positions[previousPositionIndex];
  const nextPosition = positions[nextPositionIndex];
  const longitude =
    previousPosition.longitude + (nextPosition.longitude - previousPosition.longitude) * interpolationAmount;
  const latitude = previousPosition.latitude + (nextPosition.latitude - previousPosition.latitude) * interpolationAmount;

  return {
    coordinates: [longitude, latitude],
    bearing: previousPosition.directionDegrees
  };
}

// Return trusted vehicles as GeoJSON points, using the server-adjusted device clock.
export function vehicleFeatures(state, deviceNow) {
  const vehicles = state?.vehicles;
  if (!vehicles) return [];

  const serverNow = deviceNow + state.serverClockOffsetMilliseconds;
  if (serverNow >= vehicles.trustedUntilMilliseconds) return [];

  const secondsSinceStart = (serverNow - vehicles.startsAtMilliseconds) / 1000;
  const features = [];
  for (const vehicle of vehicles.list) {
    const position = vehiclePositionAt(vehicle, secondsSinceStart);
    const properties = {id: vehicle.id, line: vehicle.line};
    if (position.bearing !== undefined) properties.bearing = position.bearing;
    features.push({
      type: 'Feature',
      properties,
      geometry: {type: 'Point', coordinates: position.coordinates}
    });
  }
  return features;
}

// Return each car park's current free-spot count, or an empty map after its trust deadline.
export function carParkNumbers(state, deviceNow) {
  const carParks = state?.carParks;
  if (!carParks) return new Map();

  const serverNow = deviceNow + state.serverClockOffsetMilliseconds;
  if (serverNow >= carParks.trustedUntilMilliseconds) return new Map();

  return new Map(carParks.list.map(carPark => [carPark.id, carPark.freeSpots]));
}

// Convert live free-spot counts into badge points, omitting car parks without a count.
export function carParkBadgeFeatures(carParks, numbers) {
  const features = [];
  for (const carPark of carParks) {
    const freeSpots = numbers.get(carPark.ref);
    if (freeSpots === undefined) continue;

    const hasFreeSpots = freeSpots > 0;
    features.push({
      type: 'Feature',
      properties: {
        entityId: carPark.entityId,
        label: hasFreeSpots ? String(freeSpots) : 'Full',
        isFull: !hasFreeSpots
      },
      geometry: {type: 'Point', coordinates: carPark.coordinates}
    });
  }
  return features;
}