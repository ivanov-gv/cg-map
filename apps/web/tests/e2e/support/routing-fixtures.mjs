export const routeEndpoints = {
  from: {name: 'Start stop', coordinates: [19.26, 42.44]},
  to: {name: 'End stop', coordinates: [19.264, 42.44]}
};

export const transitNetwork = {
  version: 1,
  retrievedAt: '2026-10-18T19:00:00Z',
  stops: {
    a: {name: 'Start stop', coordinates: routeEndpoints.from.coordinates},
    b: {name: 'End stop', coordinates: routeEndpoints.to.coordinates}
  },
  patterns: [{route: '6', name: 'Test bus', headsign: 'End stop', stops: ['a', 'b'], offsets: [0, 600]}]
};

export function roadResponseFor(mode) {
  const isWalking = mode === 'walk';
  return {
    code: 'Ok',
    routes: [
      {
        distance: isWalking ? 850 : 1200,
        duration: isWalking ? 650 : 180,
        geometry: {
          type: 'LineString',
          coordinates: [
            routeEndpoints.from.coordinates,
            [19.262, 42.44],
            routeEndpoints.to.coordinates
          ]
        },
        legs: [{steps: [{distance: 850, name: 'Test street', maneuver: {type: 'depart'}}]}]
      }
    ]
  };
}