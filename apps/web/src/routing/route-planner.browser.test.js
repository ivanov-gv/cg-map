import {expect, test} from '@playwright/test';
import {expectToHold} from '../../tests/e2e/helpers.mjs';
import {
  clearRoutingEndpoints,
  dispatchRoutingMapEvent,
  openRoutingHarness,
  openRoutingSelectionHarness,
  routingSelectionSnapshot,
  routingSnapshot,
  stubRoadProvider,
  setRoutingEndpoints,
  setRoutingMapMoving
} from '../../tests/e2e/support/routing-harness.mjs';
import {routeEndpoints} from '../../tests/e2e/support/routing-fixtures.mjs';
import {
  TAP_ACTION_WINDOW_MILLISECONDS,
  TAP_THEN_DRAG_GAP_MILLISECONDS
} from '../../tests/e2e/support/map-tap-timing.mjs';

let roadRequests;

test.beforeEach(async ({page}) => {
  roadRequests = await stubRoadProvider(page);
});

test('a single map tap opens route actions; double tap suppresses them @desktop', async ({page}, testInfo) => {
  await openRoutingSelectionHarness(page, testInfo.project.use.baseURL);

  await dispatchRoutingMapEvent(page, 'click');

  await expect(page.locator('#place-card')).toBeHidden();
  await expect(page.locator('#point-from')).toBeVisible();
  await page.locator('#point-from').click();
  expect((await routingSelectionSnapshot(page)).endpoints.from.coordinates).toEqual([19.26, 42.44]);

  await clearRoutingEndpoints(page);
  await dispatchRoutingMapEvent(page, 'click');
  await dispatchRoutingMapEvent(page, 'dblclick');
  await expectToHold(
    async () => expect(await page.locator('#place-card').isHidden()).toBe(true),
    TAP_ACTION_WINDOW_MILLISECONDS
  );
  expect((await routingSelectionSnapshot(page)).endpoints).toEqual({from: null, to: null});
});

test('tap then map movement cancels route point actions and leaves endpoints empty @desktop', async ({page}, testInfo) => {
  await openRoutingSelectionHarness(page, testInfo.project.use.baseURL);
  await dispatchRoutingMapEvent(page, 'click');
  await expectToHold(
    async () => expect(await page.locator('#place-card').isHidden()).toBe(true),
    TAP_THEN_DRAG_GAP_MILLISECONDS
  );

  await setRoutingMapMoving(page, true);
  await dispatchRoutingMapEvent(page, 'touchstart');
  await setRoutingMapMoving(page, false);
  await expectToHold(
    async () => expect(await page.locator('#place-card').isHidden()).toBe(true),
    TAP_ACTION_WINDOW_MILLISECONDS
  );

  await dispatchRoutingMapEvent(page, 'click');
  await expectToHold(
    async () => expect(await page.locator('#place-card').isHidden()).toBe(true),
    TAP_THEN_DRAG_GAP_MILLISECONDS
  );
  await setRoutingMapMoving(page, true);
  await dispatchRoutingMapEvent(page, 'movestart');
  await setRoutingMapMoving(page, false);
  await expectToHold(
    async () => expect(await page.locator('#place-card').isHidden()).toBe(true),
    TAP_ACTION_WINDOW_MILLISECONDS
  );
  expect((await routingSelectionSnapshot(page)).endpoints).toEqual({from: null, to: null});
});

test('route modes use their matching provider profiles and render a transit suggestion @desktop', async ({page}, testInfo) => {
  await openRoutingHarness(page, testInfo.project.use.baseURL);
  await setRoutingEndpoints(page, routeEndpoints);
  await expect(page.locator('#route-status')).toHaveText('3 min · 1.2 km');
  const carRequestModes = roadRequests.map(request => request.mode);
  const carRequestURL = new URL(roadRequests[0].url);
  const carRadius = carRequestURL.searchParams.get('radiuses');
  expect(carRequestModes).toEqual(['car']);
  expect(carRadius).toBe('1000;1000');

  await page.getByRole('button', {name: 'Walk', exact: true}).click();
  await expect(page.locator('#route-status')).toHaveText('11 min · 850 m');
  const roadRequestModes = roadRequests.map(request => request.mode);
  const walkingRequestURL = new URL(roadRequests[1].url);
  const walkingRadius = walkingRequestURL.searchParams.get('radiuses');
  expect(roadRequestModes).toEqual(['car', 'walk']);
  expect(walkingRadius).toBe('300;300');

  await page.getByRole('button', {name: 'Public transport', exact: true}).click();
  await expect(page.locator('#route-status')).toContainText('~10 min + waiting');
  await expect
    .poll(async () => {
      const snapshot = await routingSnapshot(page);
      return snapshot.route.features.map(feature => feature.properties.kind);
    })
    .toEqual(['walk', 'bus', 'walk']);
  const transitSnapshot = await routingSnapshot(page);
  const busFeature = transitSnapshot.route.features[1];
  expect(busFeature.properties).toEqual({kind: 'bus', approximate: true});
  await page.locator('#route-itinerary summary').click();
  await expect(page.locator('#route-steps')).toContainText('Bus 6');
  await expect(page.locator('#route-note')).toContainText('Check departures');
  expect(transitSnapshot.transitRequests).toEqual(['data/transit-routes.json', 'data/transport-stops.geojson']);
});

test('clearing route endpoints removes the rendered route @desktop', async ({page}, testInfo) => {
  await openRoutingHarness(page, testInfo.project.use.baseURL);
  await setRoutingEndpoints(page, routeEndpoints);
  await expect(page.locator('#route-status')).toHaveText('3 min · 1.2 km');
  await expect
    .poll(async () => {
      const snapshot = await routingSnapshot(page);
      return snapshot.route.features.length;
    })
    .toBe(1);

  await setRoutingEndpoints(page, {});

  await expect(page.locator('#route-status')).toHaveText('Choose From and To points on the map.');
  await expect
    .poll(async () => {
      const snapshot = await routingSnapshot(page);
      return snapshot.route.features.length;
    })
    .toBe(0);
  const clearedSnapshot = await routingSnapshot(page);
  expect(clearedSnapshot.endpoints).toEqual({});
});
