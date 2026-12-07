import {featureCollection} from '../shared/core.js';

export function endpointFeatures(endpoints) {
  return featureCollection(
    ['from', 'to']
      .filter(role => endpoints[role])
      .map(role => ({
        type: 'Feature',
        geometry: {type: 'Point', coordinates: [...endpoints[role].coordinates]},
        properties: {role, label: role === 'from' ? 'A' : 'B', name: endpoints[role].name}
      }))
  );
}

export function installRoutePoints(map) {
  map.addSource('route-points', {type: 'geojson', data: endpointFeatures({})});
  map.addLayer({
    id: 'route-point-circles',
    type: 'circle',
    source: 'route-points',
    paint: {
      'circle-radius': 15,
      'circle-color': ['match', ['get', 'role'], 'from', '#193f36', '#a34c35'],
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 3
    }
  });
  map.addLayer({
    id: 'route-point-labels',
    type: 'symbol',
    source: 'route-points',
    layout: {
      'text-field': ['get', 'label'],
      'text-font': ['Open Sans Semibold'],
      'text-size': 12,
      'text-allow-overlap': true,
      'text-ignore-placement': true
    },
    paint: {'text-color': '#ffffff'}
  });
}
