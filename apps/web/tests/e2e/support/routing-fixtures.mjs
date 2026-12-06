export const routeEndpoints = {
  from: {name: 'Start stop', coordinates: [19.26, 42.44]},
  to: {name: 'End stop', coordinates: [19.264, 42.44]}
};

export const transitRoutes = {
  version: 2,
  retrievedAt: '2026-10-18T19:00:00Z',
  lines: [{entityId: 'line/6', number: '6', name: 'Test bus'}],
  directions: [{entityId: 'direction/6/a', lineEntityId: 'line/6', headsign: 'End stop'}],
  variants: [{entityId: 'variant/6/a', directionEntityId: 'direction/6/a', stops: ['a', 'b']}],
  timingProfiles: [{variantEntityId: 'variant/6/a', offsets: [0, 600]}]
};

export const transitStops = {
  type: 'FeatureCollection',
  features: [
    {type: 'Feature', geometry: {type: 'Point', coordinates: routeEndpoints.from.coordinates}, properties: {entityId: 'a', name: 'Start stop'}},
    {type: 'Feature', geometry: {type: 'Point', coordinates: routeEndpoints.to.coordinates}, properties: {entityId: 'b', name: 'End stop'}}
  ]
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
