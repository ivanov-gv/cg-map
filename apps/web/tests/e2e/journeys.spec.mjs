import {test, expect} from '@playwright/test';
import {readPinnedSource} from '../pinned-data.mjs';
import {
  closeCard,
  closeMenu,
  openMenu,
  ready,
  stubRouting,
  tapMapCenter,
  expectToHold,
  mapIdle
} from './helpers.mjs';
import {TAP_BLOCK_AFTER_MOVE_MILLISECONDS} from './support/map-tap-timing.mjs';

const TAP_ACTION_WINDOW_MILLISECONDS = 650;
const TAP_THEN_DRAG_GAP_MILLISECONDS = 60;
const DRAG_STEP_MILLISECONDS = 25;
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

test.describe('isolated routing provider checks', () => {
  test.use({serviceWorkers: 'block'});
  // These tests deliberately make offline setup unavailable. Acknowledge its recoverable notice before routing.
  async function readyForRouting(page) {
    await ready(page);
    await expect(page.locator('#error-text')).toContainText('Offline setup failed:');
    await page.getByRole('button', {name: 'Dismiss notice', exact: true}).click();
    await expect(page.locator('#error')).toBeHidden();
  }
  test(
    'route modes draw different street routes and a bus itinerary; clearing removes the line',
    {tag: '@phone'},
    async ({page}) => {
      const calls = [];
      await page.route('https://routing.openstreetmap.de/**', route => {
        const isWalking = route.request().url().includes('routed-foot');
        calls.push(isWalking ? 'walk' : 'car');
        const roadResponse = {
          code: 'Ok',
          routes: [
            {
              distance: isWalking ? 850 : 1200,
              duration: isWalking ? 650 : 180,
              geometry: {
                type: 'LineString',
                coordinates: [
                  [19.254951, 42.446057],
                  [19.26, 42.445],
                  [19.26345, 42.443523]
                ]
              },
              legs: [{steps: [{distance: 850, name: 'Test street', maneuver: {type: 'depart'}}]}]
            }
          ]
        };
        return route.fulfill({
          json: roadResponse
        });
      });
      const transitNetwork = {
        version: 1,
        retrievedAt: '2026-10-18T19:00:00Z',
        stops: {
          a: {name: 'Start stop', coordinates: [19.254951, 42.446057]},
          b: {name: 'End stop', coordinates: [19.26345, 42.443523]}
        },
        patterns: [{route: '6', name: 'Test bus', headsign: 'End stop', stops: ['a', 'b'], offsets: [0, 600]}]
      };
      await page.route('**/data/transit-network.json', route =>
        route.fulfill({
          json: transitNetwork
        })
      );
      await readyForRouting(page);
      await tapMapCenter(page, [19.254951, 42.446057]);
      await page.getByRole('button', {name: 'From', exact: true}).click();
      await tapMapCenter(page, [19.26345, 42.443523]);
      await page.getByRole('button', {name: 'To', exact: true}).click();
      await expect(page.locator('#route-status')).toHaveText('3 min · 1.2 km');
      await expect
        .poll(() =>
          page.evaluate(() => window.kompasDebug.map.getSource('planned-route')._data.features.length)
        )
        .toBe(1);
      await page.getByRole('button', {name: 'Walk', exact: true}).click();
      await expect(page.locator('#route-status')).toHaveText('11 min · 850 m');
      expect(calls).toContain('walk');
      expect(calls).toContain('car');
      await page.getByRole('button', {name: 'Public transport', exact: true}).click();
      await expect(page.locator('#route-status')).toHaveText(/10 min \+ waiting/);
      await page.locator('#route-itinerary summary').click();
      await expect(page.locator('#route-steps')).toContainText('Bus 6');
      await expect(page.locator('#route-note')).toContainText('Check departures');
      await page.getByRole('button', {name: 'Clear points', exact: true}).click();
      expect(
        await page.evaluate(() => window.kompasDebug.map.getSource('planned-route')._data.features.length)
      ).toBe(0);
    }
  );

});

test(
  'single tap opens point actions after a delay; double tap zooms without opening them',
  {tag: '@phone'},
  async ({page, isMobile}) => {
    await ready(page);
    await page.evaluate(() => window.kompasDebug.map.jumpTo({center: [20.8, 43.7], zoom: 14}));
    // Input timing: a tap is ignored until this long after a camera move, including a programmatic one.
    await page.waitForTimeout(TAP_BLOCK_AFTER_MOVE_MILLISECONDS);
    const screenPoint = await page.evaluate(() => {
      const canvasBounds = window.kompasDebug.map.getCanvas().getBoundingClientRect();
      return {x: canvasBounds.left + canvasBounds.width / 2, y: canvasBounds.top + canvasBounds.height / 2};
    });
    if (isMobile) await page.touchscreen.tap(screenPoint.x, screenPoint.y);
    else await page.mouse.click(screenPoint.x, screenPoint.y);
    await expect(page.locator('#place-card')).toBeHidden();
    await expect(page.locator('#place-card')).toBeVisible();
    await expect(page.locator('#point-from')).toBeVisible();
    await closeCard(page);
    const zoom = await page.evaluate(() => window.kompasDebug.map.getZoom());
    if (isMobile) {
      await page.touchscreen.tap(screenPoint.x, screenPoint.y);
      await page.touchscreen.tap(screenPoint.x, screenPoint.y);
    } else await page.mouse.dblclick(screenPoint.x, screenPoint.y);
    await expect
      .poll(() => page.evaluate(() => window.kompasDebug.map.getZoom()))
      .toBeGreaterThan(zoom + 0.2);
    await expectToHold(
      async () => expect(await page.locator('#place-card').isHidden()).toBe(true),
      TAP_ACTION_WINDOW_MILLISECONDS
    );
  }
);

test(
  'one-finger tap then drag zooms and never opens point actions',
  {tag: ['@phone', '@phone-only']},
  async ({page, context}) => {
    await ready(page);
    await page.evaluate(() => window.kompasDebug.map.jumpTo({center: [20.8, 43.7], zoom: 14}));
    await page.waitForTimeout(TAP_BLOCK_AFTER_MOVE_MILLISECONDS);
    const screenPoint = await page.evaluate(() => {
      const canvasBounds = window.kompasDebug.map.getCanvas().getBoundingClientRect();
      return {x: canvasBounds.left + canvasBounds.width / 2, y: canvasBounds.top + canvasBounds.height / 2};
    });
    const zoom = await page.evaluate(() => window.kompasDebug.map.getZoom());
    const cdp = await context.newCDPSession(page);
    const touch = (type, screenY = screenPoint.y) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{x: screenPoint.x, y: screenY, id: 7}]
      });
    await touch('touchStart');
    await touch('touchEnd');
    // Input timing: the gap between tap and drag, and the pace of the drag.
    await page.waitForTimeout(TAP_THEN_DRAG_GAP_MILLISECONDS);
    await touch('touchStart');
    for (const verticalOffsetPixels of [15, 35, 60, 90]) {
      await touch('touchMove', screenPoint.y + verticalOffsetPixels);
      await page.waitForTimeout(DRAG_STEP_MILLISECONDS);
    }
    await touch('touchEnd');
    await expect
      .poll(() => page.evaluate(() => window.kompasDebug.map.getZoom()))
      .toBeGreaterThan(zoom + 0.2);
    await expectToHold(
      async () => expect(await page.locator('#place-card').isHidden()).toBe(true),
      TAP_ACTION_WINDOW_MILLISECONDS
    );
    expect(await page.evaluate(() => window.kompasDebug.endpoints)).toEqual({from: null, to: null});
  }
);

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
