import {test, expect} from '@playwright/test';
import {readPinnedBusStopView, readPinnedSource} from '../pinned-data.mjs';
import {closeCard, expectToHold, openMenu, ready, routeTestPlaces, stubRouting, tapMapCenter} from './helpers.mjs';
import {nearbyPlaces} from './support/search-fixtures.mjs';
import {backendDomain, liveStreamURL, stubLiveStream} from './support/live-stream-fixtures.mjs';

test.beforeEach(({page}) => stubRouting(page));

test(
  'map, canonical test search, selection, and satellite preserve the map instance',
  {tag: '@phone'},
  async ({page, isMobile}) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await routeTestPlaces(page, nearbyPlaces);
    await ready(page);
    expect(await page.evaluate(() => window.kompasDebug.placeCount)).toBe(nearbyPlaces.features.length);
    await openMenu(page);
    await page.locator('.result').first().click();
    await expect(page.locator('#place-card')).toBeVisible();
    await closeCard(page);
    await expect(page.locator('#place-card')).toBeHidden();
    // Choosing a result leaves the phone dock for compact search; the desktop dock stays. Either way the row is kept.
    await expect(page.locator('.result').first()).toBeFocused();
    await expect(page.locator('body')).toHaveAttribute('data-view', isMobile ? 'search' : 'dock');
    await page.locator('#search').fill(nearbyPlaces.features[0].properties.name);
    await expect.poll(() => page.locator('.result').count()).toBeGreaterThan(0);
    await page.locator('#search').fill('');
    await expect(page.locator('.result')).toHaveCount(nearbyPlaces.features.length);
    await page.evaluate(() => {
      window.originalMap = window.kompasDebug.map;
    });
    await openMenu(page);
    await page.getByRole('button', {name: 'Satellite', exact: true}).click();
    await expect.poll(() => page.evaluate(() => window.kompasDebug.satellite)).toBe(true);
    await expect.poll(() => page.evaluate(() => window.kompasDebug.map.areTilesLoaded())).toBe(true);
    await openMenu(page);
    await page.getByRole('button', {name: 'Satellite', exact: true}).click();
    expect(await page.evaluate(() => window.originalMap === window.kompasDebug.map)).toBe(true);
    expect(errors).toEqual([]);
  }
);

test(
  'shipped snapshot downloads and reloads offline with real archive data',
  {tag: '@phone'},
  async ({page, context}) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await ready(page);
    await openMenu(page);
    await expect(page.locator('#download')).toBeEnabled();
    await page.locator('#download').click();
    await page.waitForFunction(() => window.kompasDebug.offline, null, {timeout: 60000});
    await expect(page.locator('#download-state')).toHaveText('READY');
    await context.setOffline(true);
    await page.reload();
    await page.waitForFunction(
      () => window.kompasDebug?.offline && window.kompasDebug.map.getLayer('search-place')
    );
    await expect(page.locator('#loading')).toBeHidden();
    await page.evaluate(() => window.kompasDebug.map.jumpTo({center: [19.256, 42.442], zoom: 16}));
    await expect.poll(() => page.evaluate(() => window.kompasDebug.map.areTilesLoaded())).toBe(true);
    await openMenu(page);
    await page.getByRole('button', {name: 'Transport', exact: true}).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.kompasDebug.map.getSource('transport').serialize().data.features.length)
      )
      .toBe(0);
    await page.evaluate(() => window.kompasDebug.map.jumpTo({center: [19.254951, 42.446057], zoom: 17}));
    await expect
      .poll(() =>
        page.evaluate(
          () => window.kompasDebug.map.queryRenderedFeatures({layers: ['transport-stops']}).length
        )
      )
      .toBeGreaterThan(0);
    await tapMapCenter(page, [19.254951, 42.446057]);
    await expect(page.locator('#place-category')).toHaveText('Bus stop');
    await page.getByRole('button', {name: 'From', exact: true}).click();
    await expect(page.locator('#route-from')).toContainText('Ul. 13. jula (B)');
    const routes = JSON.parse(readPinnedSource('transit-routes.json'));
    const stops = readPinnedBusStopView();
    const stopsByEntityId = new Map(stops.features.map(feature => [feature.properties.entityId, feature]));
    const variant = routes.variants.find(candidate => {
      const profile = routes.timingProfiles.find(record => record.variantEntityId === candidate.entityId);
      return (
        profile?.offsets.length === candidate.stops.length &&
        profile.offsets.at(-1) > 0 &&
        candidate.stops.every(entityId => stopsByEntityId.has(entityId))
      );
    });
    const stopCoordinates = stopId => stopsByEntityId.get(stopId).geometry.coordinates;
    await tapMapCenter(page, stopCoordinates(variant.stops[0]));
    await page.getByRole('button', {name: 'From', exact: true}).click();
    await tapMapCenter(page, stopCoordinates(variant.stops.at(-1)));
    await page.getByRole('button', {name: 'To', exact: true}).click();
    await expect(page.locator('#route-status')).toContainText('internet connection');
    await page.getByRole('button', {name: 'Public transport', exact: true}).click();
    await expect(page.locator('#route-status')).toHaveAttribute('data-state', 'ready');
    await expect(page.locator('#route-status')).toContainText('+ waiting');
    expect(errors).toEqual([]);
  }
);

test.describe('server mode', () => {
  // The service worker forwards same-origin /api requests itself, out of reach of request routing;
  // it never caches them, so blocking it here changes nothing the test checks.
  test.use({serviceWorkers: 'block'});
  test(
    'config.json selects server mode: layers come from the Kompas API and vehicles from the live stream',
    {tag: '@phone'},
    async ({page, baseURL}) => {
      const requests = [];
      await stubLiveStream(
        page,
        {
          vehicles: {
            vehicles: [
              {
                id: 'vehicle-6a',
                line: '6A',
                positions: [{longitude: 19.26, latitude: 42.44, directionDegrees: 90}]
              }
            ]
          }
        },
        () => requests.push('watch')
      );
      await page.route('**/api/v1/layers', route => {
        requests.push('layers');
        return route.fulfill({
          json: {
            tilejson: '3.0.0',
            scheme: 'xyz',
            minzoom: 0,
            maxzoom: 16,
            bounds: [17.8, 41.3, 21, 44.1],
            tiles: [new URL('api/v1/layers/test-0123456789abcdef/tiles/{z}/{x}/{y}.mvt', baseURL).href],
            vector_layers: []
          }
        });
      });
      await page.route('**/api/v1/layers/test-0123456789abcdef/tiles/**', route => {
        requests.push('tile');
        return route.fulfill({status: 204});
      });
      await page.route('**/api/v1/transport/vehicles', route => {
        requests.push('vehicles');
        return route.abort();
      });
      await page.route('**/api/vehicles', route => {
        requests.push('external vehicles feed');
        return route.abort();
      });
      // The host config selects server mode and names the backend domain.
      await page.route('**/config.json', route => route.fulfill({json: {api: 'server', backendDomain}}));
      await page.goto('./');
      await page.waitForFunction(
        () => window.kompasDebug?.map?.isStyleLoaded() && window.kompasDebug.map.getLayer('search-place')
      );
      expect(await page.evaluate(() => window.kompasDebug.dataMode)).toBe('server');
      await expect.poll(() => requests.includes('tile')).toBe(true);
      await openMenu(page);
      await page.getByRole('button', {name: 'Transport', exact: true}).click();
      await expect
        .poll(() =>
          page.evaluate(() => window.kompasDebug.map.getSource('transport').serialize().data.features.length)
        )
        .toBe(1);
      expect(requests).toContain('layers');
      expect(requests).toContain('watch');
      expect(requests).not.toContain('vehicles');
      expect(requests).not.toContain('external vehicles feed');
      // The stream's direction bearing is drawn as a solid arrow, rotated as reported.
      await page.evaluate(() => window.kompasDebug.map.jumpTo({center: [19.26, 42.44], zoom: 15}));
      await expect
        .poll(() =>
          page.evaluate(() =>
            window.kompasDebug.map
              .queryRenderedFeatures({layers: ['transport-buses']})
              .map(feature => feature.properties.bearing)
          )
        )
        .toEqual([90]);
    }
  );

  test('buses appear without a restart when config.json could not be loaded at startup', async ({page}) => {
    await stubLiveStream(page, {
      vehicles: {vehicles: [{id: 'vehicle-6a', line: '6A', positions: [{longitude: 19.26, latitude: 42.44}]}]}
    });
    let isConfigReachable = false;
    await page.route('**/config.json', route => (isConfigReachable ? route.fallback() : route.abort()));
    await ready(page);
    isConfigReachable = true;
    await openMenu(page);
    await page.getByRole('button', {name: 'Transport', exact: true}).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.kompasDebug.map.getSource('transport').serialize().data.features.length)
      )
      .toBe(1);
  });

  test(
    'mock mode without a live stream shows no buses or transport status',
    {tag: '@phone'},
    async ({page}) => {
      const requests = [];
      await page.route('**/config.json', route => route.fulfill({json: {api: 'mock'}}));
      await page.route(liveStreamURL, route => {
        requests.push('watch');
        return route.abort();
      });
      await ready(page);
      await openMenu(page);
      const transportToggle = page.getByRole('button', {name: 'Transport', exact: true});
      await transportToggle.click();
      await expect(transportToggle).toHaveAttribute('aria-pressed', 'true');
      await expect
        .poll(() =>
          page.evaluate(() => window.kompasDebug.map.getSource('transport').serialize().data.features.length)
        )
        .toBe(0);
      await expectToHold(async () => {
        expect(requests).not.toContain('watch');
        await expect(page.locator('#transport-status')).toHaveCount(0);
      }, 600);
    }
  );
});

test('server mode switches the basemap to an offline download made during the session', async ({page}) => {
  await page.goto('./?api=server');
  await page.waitForFunction(() => window.kompasDebug?.map?.getLayer('search-place'));
  expect(await page.evaluate(() => window.kompasDebug.map.getSource('basemap').url)).toMatch(
    /\/api\/v1\/layers$/
  );
  await openMenu(page);
  await expect(page.locator('#download')).toBeEnabled();
  await page.locator('#download').click();
  await page.waitForFunction(() => window.kompasDebug.offline, null, {timeout: 60000});
  await expect
    .poll(() => page.evaluate(() => window.kompasDebug.map.getSource('basemap').url))
    .toMatch(/^pmtiles:\/\/.*\.pmtiles$/);
  await page.locator('#remove-download').click();
  await expect
    .poll(() => page.evaluate(() => window.kompasDebug.map.getSource('basemap').url))
    .toMatch(/\/api\/v1\/layers$/);
});

test('a failed canonical catalog request names the failure and keeps the map usable', async ({page}) => {
  await page.route('**/data/map-catalog.json', route => route.fulfill({status: 500, body: 'no'}));
  await page.goto('./');
  await page.waitForFunction(() => window.kompasDebug?.map?.getLayer('search-place'));
  await expect(page.locator('#error-text')).toContainText('Map catalog: HTTP 500');
  await expect(page.locator('#loading')).toBeHidden();
  // Not presented as an empty search result, before or after moving the map.
  await page.evaluate(() => window.kompasDebug.map.jumpTo({center: [19.25, 42.44], zoom: 16}));
  await expect(page.locator('#results')).toContainText('Places could not load (Map catalog: HTTP 500)');
  await expect(page.locator('#results')).not.toContainText('No places found');
  expect(await page.evaluate(() => window.kompasDebug.map.getLayer('search-place') !== undefined)).toBe(true);
  await openMenu(page);
  expect(
    await page.evaluate(() => {
      const notice = document.getElementById('error').getBoundingClientRect();
      const dock = document.querySelector('.sidebar').getBoundingClientRect();
      const x = Math.min(notice.left + 4, dock.right - 4);
      return !!document.elementFromPoint(x, notice.top + 4)?.closest('#error');
    })
  ).toBe(true);
  await page.getByRole('button', {name: 'Dismiss notice', exact: true}).click();
  await expect(page.locator('#error')).toBeHidden();
  await expect(page.locator('#search')).toBeFocused();
});
