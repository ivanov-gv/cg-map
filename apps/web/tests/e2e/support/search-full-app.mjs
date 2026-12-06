// Setup and map readers for full-app search cases against the pinned canonical catalog.
import {closeMenu, mapIdle, ready, routePinnedCatalog, stubRouting} from '../helpers.mjs';

const CENTRE = [19.2607, 42.4419];
export const JEREVANSKA_CENTRE = [19.250864, 42.422188];
export const JEREVANSKA_ENTITY_ID = 'local:b0c1248d-9321-5486-880c-27621af418d3';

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
  await routePinnedCatalog(page);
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

export const streetHighlight = page =>
  page.evaluate(() => {
    const map = window.kompasDebug.map;
    return {
      filter: map.getFilter('search-street-outline'),
      color: map.getPaintProperty('search-street-outline', 'line-color'),
      entityIds: [
        ...new Set(
          map.queryRenderedFeatures({layers: ['search-street-outline']}).map(feature => feature.properties.streetEntityId)
        )
      ]
    };
  });

export const selectedRoad = page =>
  page.evaluate(entityId => {
    const map = window.kompasDebug.map;
    const layers = window.kompasDebug.selectableLayers;
    const highlight = map.getStyle().layers.find(layer => layer.id === 'entity-highlight-roads');
    return {
      filter: map.getFilter(highlight.id),
      color: map.getPaintProperty(highlight.id, 'line-color'),
      entityIds: [
        ...new Set(
          map.queryRenderedFeatures({layers})
            .filter(feature => feature.properties.streetEntityId === entityId)
            .map(feature => feature.properties.streetEntityId)
        )
      ]
    };
  }, JEREVANSKA_ENTITY_ID);

// A rendered segment gives the same canonical identity as a tap on the street itself.
export const renderedRoadPoint = page =>
  page.evaluate(
    entityId => {
      const map = window.kompasDebug.map;
      const layers = window.kompasDebug.selectableLayers;
      const bounds = map.getCanvas().getBoundingClientRect();
      for (const feature of map.queryRenderedFeatures({layers})) {
        if (feature.properties.streetEntityId !== entityId) continue;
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
          const hits = map.queryRenderedFeatures([point.x, point.y], {layers});
          if (hits.some(hit => hit.properties.streetEntityId === entityId)) return screenPoint;
        }
      }
      return null;
    },
    JEREVANSKA_ENTITY_ID
  );
