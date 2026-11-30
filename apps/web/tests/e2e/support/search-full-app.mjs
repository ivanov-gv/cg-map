// Setup and map readers for search card cases that need the full app, not the isolated search harness.
import {roadLayerIds} from '../../pinned-core.mjs';
import {closeMenu, mapIdle, ready, stubRouting} from '../helpers.mjs';

const CENTRE = [19.2607, 42.4419];
export const JEREVANSKA_CENTRE = [19.250864, 42.422188];
const JEREVANSKA_LABEL = {
  type: 'Feature',
  geometry: {type: 'Point', coordinates: JEREVANSKA_CENTRE},
  properties: {
    kind: 'building',
    footprintIndex: 7,
    'addr:housenumber': '4',
    'addr:street': 'Jerevanska'
  }
};
const ADDRESS = {
  type: 'Feature',
  geometry: {type: 'Point', coordinates: CENTRE},
  properties: {
    kind: 'building',
    footprintIndex: 4,
    'addr:housenumber': '18',
    'addr:street': 'Bulevar Stanka Dragojevića'
  }
};
const PLACES = [
  {
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.26065, 42.44195]},
    properties: {id: 'node/1', name: 'Bulevar Cafe', category: 'food', kind: 'cafe'}
  },
  {
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.26085, 42.44205]},
    properties: {id: 'node/2', name: 'Bulevar Market', category: 'food', kind: 'market'}
  },
  {
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.26068, 42.44192]},
    properties: {
      id: 'node/3',
      name: 'Threshold Cafe',
      category: 'food',
      kind: 'cafe',
      visibilityLevel: 1
    }
  }
];
// The published core names the selectable road lines; later releases may add '-on-bridge' copies.
const ROAD_LAYERS = roadLayerIds([
  'steps',
  'cycleways',
  'paths',
  'footways',
  'park-routes',
  'pedestrian-streets',
  'minor-roads',
  'major-roads'
]);

export async function openSearchFullApp(page, centre = CENTRE) {
  await page.addInitScript(() => {
    localStorage.clear();
    // Keep startup's update handle without installing a shell that can re-navigate mid-test.
    Object.defineProperty(navigator.serviceWorker, 'register', {
      configurable: true,
      value: async () => ({update: async () => {}})
    });
  });
  await stubRouting(page);
  await page.route('**/data/building-labels.geojson', route =>
    route.fulfill({json: {type: 'FeatureCollection', features: [ADDRESS, JEREVANSKA_LABEL]}})
  );
  await page.route('**/data/places.geojson', route =>
    route.fulfill({json: {type: 'FeatureCollection', features: PLACES}})
  );
  await ready(page);
  await page.evaluate(target => window.kompasDebug.map.jumpTo({center: target, zoom: 17}), centre);
  await mapIdle(page);
  await closeMenu(page);
}

export const detailsLines = page => page.locator('#place-details p.detail').allInnerTexts();

export const placeRingKeys = page =>
  page.evaluate(() => {
    const features = window.kompasDebug.map.querySourceFeatures('search-place-highlights') ?? [];
    return [...new Set(features.map(feature => feature.properties.markerKey))].sort();
  });

export const buildingOutlineIds = page =>
  page.evaluate(() =>
    window.kompasDebug.map
      .queryRenderedFeatures({layers: ['search-building-outline']})
      .map(feature => feature.id)
  );

export const streetHighlight = page =>
  page.evaluate(() => {
    const map = window.kompasDebug.map;
    return {
      filter: map.getFilter('search-street-outline'),
      color: map.getPaintProperty('search-street-outline', 'line-color'),
      names: [
        ...new Set(
          map.queryRenderedFeatures({layers: ['search-street-outline']}).map(feature => feature.properties.name)
        )
      ]
    };
  });

export const selectedRoad = page =>
  page.evaluate(() => {
    const map = window.kompasDebug.map;
    return {
      filter: map.getFilter('selected-roads-outline'),
      color: map.getPaintProperty('selected-roads-outline', 'line-color'),
      names: [
        ...new Set(
          map.queryRenderedFeatures({layers: ['selected-roads-outline']}).map(feature => feature.properties.name)
        )
      ]
    };
  });

// A rendered segment gives the same kind, name and details as a tap on the street itself.
export const renderedRoadPoint = page =>
  page.evaluate(
    ({name, layers}) => {
      const map = window.kompasDebug.map;
      const bounds = map.getCanvas().getBoundingClientRect();
      for (const feature of map.queryRenderedFeatures({layers})) {
        if (feature.properties.name !== name) continue;
        if (!['LineString', 'MultiLineString'].includes(feature.geometry.type)) continue;
        const lines =
          feature.geometry.type === 'LineString' ? [feature.geometry.coordinates] : feature.geometry.coordinates;
        for (const coordinates of lines.flat()) {
          const point = map.project(coordinates);
          const canvas = map.getCanvas();
          const isOnCanvas =
            point.x >= 0 && point.y >= 0 && point.x <= canvas.clientWidth && point.y <= canvas.clientHeight;
          if (!isOnCanvas) continue;
          const screenPoint = {x: bounds.left + point.x, y: bounds.top + point.y};
          if (document.elementFromPoint(screenPoint.x, screenPoint.y) !== canvas) continue;
          const hits = map.queryRenderedFeatures([point.x, point.y], {layers: ['buildings', ...layers]});
          const hasRoad = hits.some(hit => layers.includes(hit.layer.id) && hit.properties.name === name);
          const hasBuilding = hits.some(hit => hit.layer.id === 'buildings');
          if (hasRoad && !hasBuilding) return screenPoint;
        }
      }
      return null;
    },
    {name: 'Jerevanska', layers: ROAD_LAYERS}
  );
