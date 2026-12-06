import {test, expect} from '@playwright/test';
import {readPinnedSource} from '../pinned-data.mjs';
import {
  closeCard,
  closeMenu,
  openMenu,
  ready,
  stubRouting,
  mapIdle
} from './helpers.mjs';
import {nearbyPlaces} from './support/search-fixtures.mjs';
import {stubRoadProvider} from './support/routing-harness.mjs';

const SLOW_TILES_MILLISECONDS = 60000;
const placeIconTestScene = {center: [19.2627, 42.4411], zoom: 16};

async function renderedPlaceIdsAtTestScene(page) {
  await page.evaluate(scene => {
    const map = window.kompasDebug.map;
    map.jumpTo(scene);
    map.triggerRepaint();
  }, placeIconTestScene);
  await expect.poll(() => page.evaluate(() => window.kompasDebug.map.areTilesLoaded())).toBe(true);
  await mapIdle(page);

  return page.evaluate(() => {
    const map = window.kompasDebug.map;
    const iconLayers = map
      .getStyle()
      .layers.map(layer => layer.id)
      .filter(id => id.startsWith('place-icons-'));
    const placeIds = map
      .queryRenderedFeatures({layers: iconLayers})
      .flatMap(feature => JSON.parse(feature.properties.activeIds));

    return [...new Set(placeIds)].sort();
  });
}

test.beforeEach(({page}) => stubRouting(page));

test('transport toggles, renders route positions, pauses offline, and clears on disable', async ({
  page,
  context
}) => {
  let calls = 0;
  await page.route('https://cg-map-transit-relay.arcane-pond-2083.chatgpt.site/api/vehicles', route => {
    calls++;
    return route.fulfill({
      json: {
        type: 'FeatureCollection',
        fetchedAt: new Date().toISOString(),
        stale: false,
        features: [
          {type: 'Feature', geometry: {type: 'Point', coordinates: [19.26, 42.44]}, properties: {route: '6A'}}
        ]
      }
    });
  });
  await ready(page);
  expect(calls).toBe(0);
  const expectedPlaceIds = await renderedPlaceIdsAtTestScene(page);
  expect(expectedPlaceIds.length).toBeGreaterThan(0);
  const map = await page.evaluateHandle(() => window.kompasDebug.map);
  await openMenu(page);
  await page.getByRole('button', {name: 'Transport', exact: true}).click();
  await expect(page.locator('#transport-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#transport-status')).toHaveText(/1 bus position · checked/);
  await expect
    .poll(() => page.evaluate(() => window.kompasDebug.map.getSource('transport')._data.features.length))
    .toBe(1);
  // Static hosts use the bundled archive and the hosted relay.
  expect(
    await page.evaluate(() => [
      window.kompasDebug.dataMode,
      window.kompasDebug.map.getStyle().sources.basemap.url.startsWith('pmtiles://')
    ])
  ).toEqual(['mock', true]);
  // A bus that has not moved yet points along its route; the icon carries the arrow.
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.kompasDebug.map
          .queryRenderedFeatures({layers: ['transport-buses']})
          .map(feature => feature.properties.heading)
      )
    )
    .toEqual(['route']);
  expect(await page.evaluate(() => window.kompasDebug.map.hasImage('bus-arrow'))).toBe(true);
  expect(await page.evaluate(original => original === window.kompasDebug.map, map)).toBe(true);
  expect(await renderedPlaceIdsAtTestScene(page)).toEqual(expectedPlaceIds);
  await openMenu(page);
  await page.getByRole('button', {name: 'Satellite', exact: true}).click();
  await expect(page.locator('#satellite-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect
    .poll(() => page.evaluate(() => window.kompasDebug.map.getLayoutProperty('satellite-preview', 'visibility')))
    .toBe('visible');
  await expect(page.locator('#transport-toggle')).toHaveAttribute('aria-pressed', 'true');
  expect(await renderedPlaceIdsAtTestScene(page)).toEqual(expectedPlaceIds);
  await context.setOffline(true);
  await expect(page.locator('#transport-status')).toHaveText(/internet connection/);
  await expect
    .poll(() => page.evaluate(() => window.kompasDebug.map.getSource('transport')._data.features.length))
    .toBe(0);
  await openMenu(page);
  await page.getByRole('button', {name: 'Transport', exact: true}).click();
  await expect(page.locator('#transport-info')).toBeHidden();
  await expect(page.locator('#transport-toggle')).toHaveAttribute('aria-pressed', 'false');
  expect(await renderedPlaceIdsAtTestScene(page)).toEqual(expectedPlaceIds);
});

test('stop snapshot renders and selects independently of live bus availability', async ({page}) => {
  await page.route('https://cg-map-transit-relay.arcane-pond-2083.chatgpt.site/api/vehicles', route =>
    route.fulfill({status: 503, json: {error: 'unavailable'}})
  );
  await ready(page);
  expect(
    await page.evaluate(() => window.kompasDebug.map.getLayoutProperty('transport-stops', 'visibility'))
  ).toBe('none');
  await openMenu(page);
  await page.getByRole('button', {name: 'Transport', exact: true}).click();
  await expect(page.locator('#transport-status')).toHaveText(/temporarily unavailable/);
  await closeMenu(page);
  await page.evaluate(() => window.kompasDebug.map.jumpTo({center: [19.254951, 42.446057], zoom: 17}));
  await expect
    .poll(() =>
      page.evaluate(() => window.kompasDebug.map.queryRenderedFeatures({layers: ['transport-stops']}).length)
    )
    .toBeGreaterThan(0);
  const point = await page.evaluate(() => {
    const map = window.kompasDebug.map;
    const screenPoint = map.project([19.254951, 42.446057]);
    const box = map.getCanvas().getBoundingClientRect();
    return {x: box.left + screenPoint.x, y: box.top + screenPoint.y};
  });
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('#place-card')).toContainText('Ul. 13. jula (B)');
  await expect(page.locator('#place-card')).toContainText('Stop ID: 1');
  expect(
    await page.evaluate(
      () => window.kompasDebug.map.getFeatureState({source: 'transport-stops', id: '1'}).selected
    )
  ).toBe(true);
  await openMenu(page);
  await page.getByRole('button', {name: 'Transport', exact: true}).click();
  await expect(page.locator('#place-card')).toBeHidden();
  expect(
    await page.evaluate(
      () => window.kompasDebug.map.getFeatureState({source: 'transport-stops', id: '1'}).selected
    )
  ).toBe(false);
  expect(
    await page.evaluate(() => window.kompasDebug.map.getLayoutProperty('transport-stops', 'visibility'))
  ).toBe('none');
});

test('building house numbers start at the 100m scale and open address details', async ({page}) => {
  const labels = JSON.parse(readPinnedSource('building-labels.geojson'));
  const places = JSON.parse(readPinnedSource('places.geojson'));
  const label = labels.features.find(
    feature =>
      !places.features.some(
        neighboringPlace =>
          Math.hypot(
            neighboringPlace.geometry.coordinates[0] - feature.geometry.coordinates[0],
            neighboringPlace.geometry.coordinates[1] - feature.geometry.coordinates[1]
          ) < 0.00005
      )
  );
  expect(label).toBeTruthy();
  await ready(page);
  await page.evaluate(
    coordinates => window.kompasDebug.map.jumpTo({center: coordinates, zoom: 14.5}),
    label.geometry.coordinates
  );
  expect(
    await page.evaluate(
      () => window.kompasDebug.map.queryRenderedFeatures({layers: ['building-numbers']}).length
    )
  ).toBe(0);
  await expect(page.locator('.maplibregl-ctrl-scale')).toHaveText('200 m');
  await page.evaluate(
    coordinates => window.kompasDebug.map.jumpTo({center: coordinates, zoom: 15}),
    label.geometry.coordinates
  );
  await expect(page.locator('.maplibregl-ctrl-scale')).toHaveText('100 m');
  await expect
    .poll(() =>
      page.evaluate(
        id =>
          window.kompasDebug.map
            .queryRenderedFeatures({layers: ['building-numbers']})
            .some(feature => feature.properties.osm_id === id),
        label.id
      )
    )
    .toBe(true);
  const point = await page.evaluate(coordinates => {
    const map = window.kompasDebug.map;
    const screenPoint = map.project(coordinates);
    const canvasBounds = map.getCanvas().getBoundingClientRect();
    return {x: canvasBounds.left + screenPoint.x, y: canvasBounds.top + screenPoint.y};
  }, label.geometry.coordinates);
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('#place-category')).toHaveText('Building');
  await expect(page.locator('#place-name')).toHaveText(`Building ${label.properties['addr:housenumber']}`);
  const addresses = page.locator('#place-details .details-section--addresses');
  await expect(addresses.locator('.section-title')).toHaveText('Addresses');
  await expect(addresses.locator('.detail-value')).toHaveText(label.properties['addr:housenumber']);
  await expect(page.locator('#point-from')).toBeVisible();
});

test('Plan routes between two searched places through the full app @desktop', async ({page}) => {
  const providerRequests = await stubRoadProvider(page);
  await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
  await ready(page);

  const search = page.locator('#search');
  await search.fill('Nearby place 0');
  await expect(page.locator('.result')).toHaveCount(1);
  await page.locator('.result').first().click();
  await expect(page.locator('#place-name')).toHaveText('Nearby place 0');
  await page.locator('#point-from').click();
  await expect(page.locator('#route-from')).toContainText('Nearby place 0');

  await search.fill('Nearby place 1');
  await expect(page.locator('.result')).toHaveCount(1);
  await page.locator('.result').first().click();
  await expect(page.locator('#place-name')).toHaveText('Nearby place 1');
  await page.locator('#point-to').click();

  await expect(page.locator('#route-status')).toHaveText('3 min · 1.2 km');
  await expect
    .poll(() =>
      page.evaluate(() => {
        const routeSource = window.kompasDebug.map.getSource('planned-route');
        return routeSource._data.features.length;
      })
    )
    .toBe(1);
  expect(providerRequests).toHaveLength(1);
  expect(providerRequests[0].mode).toBe('car');
  const providerURL = new URL(providerRequests[0].url);
  expect(providerURL.pathname).toContain('/routed-car/route/v1/driving/');
  const coordinatePair = providerURL.pathname.split('/').at(-1);
  const coordinateTexts = coordinatePair.split(';');
  const routeCoordinates = coordinateTexts.map(coordinateText => {
    const [longitudeText, latitudeText] = coordinateText.split(',');
    return [Number(longitudeText), Number(latitudeText)];
  });
  expect(routeCoordinates[0][0]).toBeCloseTo(19.26, 6);
  expect(routeCoordinates[0][1]).toBeCloseTo(42.44, 6);
  expect(routeCoordinates[1][0]).toBeCloseTo(19.264, 6);
  expect(routeCoordinates[1][1]).toBeCloseTo(42.44, 6);
  const endpoints = await page.evaluate(() => window.kompasDebug.endpoints);
  expect(endpoints.from.name).toBe('Nearby place 0');
  expect(endpoints.from.coordinates[0]).toBeCloseTo(19.26, 6);
  expect(endpoints.from.coordinates[1]).toBeCloseTo(42.44, 6);
  expect(endpoints.to.name).toBe('Nearby place 1');
  expect(endpoints.to.coordinates[0]).toBeCloseTo(19.264, 6);
  expect(endpoints.to.coordinates[1]).toBeCloseTo(42.44, 6);

  await page.getByRole('button', {name: 'Clear points', exact: true}).click();

  await expect(page.locator('#route-endpoints')).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const routeSource = window.kompasDebug.map.getSource('planned-route');
        return routeSource._data.features.length;
      })
    )
    .toBe(0);
  const clearedEndpoints = await page.evaluate(() => window.kompasDebug.endpoints);
  expect(clearedEndpoints).toEqual({from: null, to: null});
});

test('a place inside a building keeps only its marker ring across zoom and satellite changes', async ({page}) => {
  const label = JSON.parse(readPinnedSource('building-labels.geojson')).features.find(feature => {
    const [longitude, latitude] = feature.geometry.coordinates;
    return longitude > 19.251 && longitude < 19.261 && latitude > 42.438 && latitude < 42.445;
  });
  expect(label).toBeTruthy();
  const coordinates = label.geometry.coordinates;
  // A single listing's marker key is its source id, so the marker's feature state is read under this id.
  const placeId = 'node/selection-fixture';
  await page.route('**/data/places.geojson', route =>
    route.fulfill({
      json: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            geometry: {type: 'Point', coordinates},
            properties: {id: placeId, name: 'Building cafe', category: 'food', kind: 'cafe'}
          }
        ]
      }
    })
  );
  await ready(page);
  await openMenu(page);
  await page.getByRole('button', {name: 'Satellite', exact: true}).click();
  await page.evaluate(
    coordinates => window.kompasDebug.map.jumpTo({center: coordinates, zoom: 8}),
    coordinates
  );
  await openMenu(page);
  await page.locator('.result').first().click();
  await expect(page.locator('#place-name')).toHaveText('Building cafe');
  // A picked POI gets the red ring only, even when its building is rendered underneath.
  for (const zoom of [15, 17, 20]) {
    await page.evaluate(
      ({coordinates, zoom}) => window.kompasDebug.map.jumpTo({center: coordinates, zoom}),
      {coordinates, zoom}
    );
    // Satellite tiles need their own limit under software rendering; it does not shorten selection assertions.
    await expect
      .poll(() => page.evaluate(() => window.kompasDebug.map.areTilesLoaded()), {timeout: SLOW_TILES_MILLISECONDS})
      .toBe(true);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.kompasDebug.map.queryRenderedFeatures({
              layers: ['selected-buildings-fill', 'selected-buildings-outline']
            }).length
        )
      )
      .toBe(0);
    await expect
      .poll(() =>
        page.evaluate(
          markerKey => window.kompasDebug.map.getFeatureState({source: 'places', id: markerKey}).selected,
          placeId
        )
      )
      .toBe(true);
  }
  const selectionLayerTypes = await page.evaluate(() =>
    window.kompasDebug.map
      .getStyle()
      .layers.filter(layer => layer.id.startsWith('selected-'))
      .map(layer => layer.type)
  );
  expect(selectionLayerTypes.every(layerType => layerType === 'fill' || layerType === 'line')).toBe(true);
  await closeCard(page);
  await expect
    .poll(() =>
      page.evaluate(markerKey => {
        const map = window.kompasDebug.map;
        const isMarkerSelected = !!map.getFeatureState({source: 'places', id: markerKey}).selected;
        const hasBuildingHighlight = map.queryRenderedFeatures({layers: ['selected-buildings-fill']}).length > 0;
        return isMarkerSelected || hasBuildingHighlight;
      }, placeId)
    )
    .toBe(false);
});

test.describe('building entrances', () => {
  test('invalid entrance data shows a visible address-load error', async ({page}) => {
    const labels = JSON.parse(
      readPinnedSource('building-labels.geojson')
    );
    labels.features[0].properties.entrances = [{id: 'node/1', coordinates: [200, 42]}];
    await page.route('**/data/building-labels.geojson', route => route.fulfill({json: labels}));
    await ready(page);
    await expect(page.locator('#error-text')).toContainText(
      'House numbers could not load (Invalid entrance coordinates)'
    );
  });
});
