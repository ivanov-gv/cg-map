import {openComponentHarness} from './interface-harness.mjs';
import {roadResponseFor, transitRoutes, transitStops} from './routing-fixtures.mjs';
import {openSelectionHarness, selectionSnapshot} from './selection-harness.mjs';

const moduleName = 'routing-harness-browser.mjs';
const pageName = 'routing-harness.html';

export async function openRoutingHarness(page, appBase) {
  await openComponentHarness(page, appBase, {
    moduleName,
    pageName,
    installerName: 'installRoutingHarness',
    options: {transitRoutes, transitStops}
  });
  await page.waitForFunction(() => window.routingHarness !== undefined);
}

export const setRoutingEndpoints = (page, endpoints) =>
  page.evaluate(value => window.routingHarness.setEndpoints(value), endpoints);

export const routingSnapshot = page => page.evaluate(() => window.routingHarness.snapshot());

export async function stubRoadProvider(page) {
  const requests = [];
  await page.route('https://routing.openstreetmap.de/**', route => {
    const url = route.request().url();
    const mode = url.includes('/routed-foot/') ? 'walk' : 'car';
    requests.push({mode, url});
    return route.fulfill({json: roadResponseFor(mode)});
  });
  return requests;
}

export const openRoutingSelectionHarness = (page, appBase) =>
  openSelectionHarness(page, appBase, {mapTaps: true});

export const routingSelectionSnapshot = selectionSnapshot;

export const dispatchRoutingMapEvent = (page, type, detail = 1) =>
  page.evaluate(
    value => window.selectionHarness.dispatchMapEvent(value.type, {detail: value.detail}),
    {type, detail}
  );

export const setRoutingMapMoving = (page, isMoving) =>
  page.evaluate(value => window.selectionHarness.setMoving(value), isMoving);

export const clearRoutingEndpoints = page =>
  page.evaluate(() => window.selectionHarness.clearRouteEndpoints());
