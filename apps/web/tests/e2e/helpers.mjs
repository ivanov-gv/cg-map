// Shared by the browser specs. Each spec covers one area, which CI runs as its own job.
import {expect} from '@playwright/test';
import {readPinnedArtifact} from '../pinned-data.mjs';
import {entityIdsInFeature} from './support/map-feature-properties.mjs';

const HOLD_CHECK_MILLISECONDS = 50;
// Longer than the selection camera's animation, so a move that should not start has had its chance.
export const CAMERA_HOLD_MILLISECONDS = 600;

// No test may reach the real routing provider.
export const stubRouting = (page) =>
  page.route('https://routing.openstreetmap.de/**', (route) =>
    route.fulfill({status: 503, json: {code: 'Unavailable'}})
  );

let catalog;
let places;
let entityById;

export function pinnedCatalog() {
  catalog ??= JSON.parse(readPinnedArtifact('map-catalog.json'));
  return catalog;
}

export function pinnedPlaces() {
  places ??= pinnedCatalog().entities.filter(entity => entity.kind === 'place');
  return places;
}

export function pinnedEntityById() {
  entityById ??= new Map(pinnedCatalog().entities.map(entity => [entity.entityId, entity]));
  return entityById;
}

export function routePinnedCatalog(page) {
  return page.route('**/data/map-catalog.json', route => route.fulfill({json: pinnedCatalog()}));
}

const roleFactsByCategory = {
  food: {amenity: 'cafe'},
  sights: {tourism: 'museum'},
  shops: {shop: 'convenience'},
  stay: {tourism: 'hotel'},
  essentials: {amenity: 'pharmacy'}
};

export function routeTestPlaces(page, placeCollection) {
  const testEntities = placeCollection.features.map(feature => {
    const {entityId, name, category, visibilityLevel, ...facts} = feature.properties;
    delete facts.kind;
    const entityFacts = {...roleFactsByCategory[category], name, ...facts};
    if (visibilityLevel !== undefined) entityFacts.visibilityOverride = visibilityLevel;
    return {
      entityId,
      owner: 'web-tests',
      kind: 'place',
      facts: entityFacts,
      links: {},
      iconPoint: feature.geometry.coordinates
    };
  });
  const testCatalog = {version: pinnedCatalog().version, entities: testEntities};
  return page.route('**/data/map-catalog.json', route => route.fulfill({json: testCatalog}));
}
export async function openMenu(page) {
  if ((await page.locator('#menu-toggle').getAttribute('aria-expanded')) !== 'true')
    await page.locator('#menu-toggle').click();
}
export async function closeMenu(page) {
  const expanded = await page.locator('#menu-toggle').getAttribute('aria-expanded');
  if (expanded === 'true') {
    // On Flip the menu cycles through three states (menu → modes → close → menu).
    // Keep clicking until the dock is actually closed.
    while ((await page.locator('body').getAttribute('data-view')) !== 'closed') {
      await page.locator('#menu-toggle').click();
    }
  } else if ((await page.locator('body').getAttribute('data-view')) === 'search') {
    await page.keyboard.press('Escape');
  }
}
// Phones have no visible cross: activate the button the way a screen reader does.
export async function closeCard(page) {
  const isPhone = page.viewportSize().width <= 720;
  if (isPhone) await page.locator('#close-place').dispatchEvent('click');
  else await page.locator('#close-place').click();
}
export const camera = (page) =>
  page.evaluate(() => {
    const map = window.kompasDebug.map;
    return {center: map.getCenter().toArray(), zoom: map.getZoom()};
  });
export async function settled(page) {
  await expect.poll(() => page.evaluate(() => window.kompasDebug.map.isMoving())).toBe(false);
}
// Resolves once the map has drawn everything it has and nothing moves, including symbol placement after the last tile.
export const mapIdle = page =>
  page.evaluate(
    () =>
      new Promise(resolve => {
        const {map} = window.kompasDebug;
        // A repaint makes idle fire even when nothing is pending. map.loaded() would not do: it ignores symbol placement.
        map.once('idle', resolve);
        map.triggerRepaint();
      })
  );
// Checks that something does not happen. Absence has no state to wait on, so this repeats the assertion for as long as the
// app could still do it. The assertion must read once and not retry, or a brief failure in the middle would pass unseen.
export async function expectToHold(assertion, milliseconds) {
  const deadline = Date.now() + milliseconds;
  do {
    await assertion();
    await new Promise(resolve => setTimeout(resolve, HOLD_CHECK_MILLISECONDS));
  } while (Date.now() < deadline);
  await assertion();
}
export const expectCameraToHold = (page, expected, milliseconds = CAMERA_HOLD_MILLISECONDS) =>
  expectToHold(async () => expect(await camera(page)).toEqual(expected), milliseconds);
export async function pointOnMap(page, coordinates) {
  return page.evaluate((lngLat) => {
    const point = window.kompasDebug.map.project(lngLat);
    return {x: point.x, y: point.y};
  }, coordinates);
}
// A panel that closes takes its history entry back a moment later, and the browser aborts a reload in that moment. A test
// that reloads the page after closing a panel waits here for the steps that are still open.
export async function expectHistorySteps(page, stepCount) {
  await expect.poll(() => page.evaluate(() => history.state?.depth ?? 0)).toBe(stepCount);
}
export async function ready(page) {
  await page.goto('./');
  await expect(page).not.toHaveURL(/\/web\//);
  await page.waitForFunction(
    () => window.kompasDebug?.map?.isStyleLoaded() && window.kompasDebug.map.getLayer('search-place')
  );
  await expect(page.locator('#loading')).toBeHidden();
}
// A place is tapped where its icon is drawn: icons are always placed once a place reaches its level's zoom.
export async function tapRenderedPlace(page, coordinates, id) {
  await closeMenu(page);
  let point = null;
  for (const zoom of [17, 18, 19, 20, 21]) {
    await page.evaluate(({coordinates, zoom}) => window.kompasDebug.map.jumpTo({center: coordinates, zoom}), {
      coordinates,
      zoom
    });
    await expect.poll(() => page.evaluate(() => window.kompasDebug.map.areTilesLoaded())).toBe(true);
    await mapIdle(page);
    const renderedFeatures = await page.evaluate(
      ({coordinates}) => {
        const map = window.kompasDebug.map;
        const layers = window.kompasDebug.selectableLayers;
        const screenPoint = map.project(coordinates);
        const canvasBounds = map.getCanvas().getBoundingClientRect();
        return {
          properties: map.queryRenderedFeatures({layers}).map(feature => feature.properties),
          point: {x: canvasBounds.left + screenPoint.x, y: canvasBounds.top + screenPoint.y}
        };
      },
      {coordinates}
    );
    const hasEntity = renderedFeatures.properties.some(featureProperties =>
      entityIdsInFeature(featureProperties).includes(id)
    );
    point = hasEntity ? renderedFeatures.point : null;
    if (point) break;
  }
  expect(point).not.toBeNull();
  await page.mouse.click(point.x, point.y);
}
export async function tapMapCenter(page, coordinates) {
  await closeMenu(page);
  await page.evaluate((point) => window.kompasDebug.map.jumpTo({center: point, zoom: 17}), coordinates);
  await expect.poll(() => page.evaluate(() => window.kompasDebug.map.areTilesLoaded())).toBe(true);
  const point = await page.evaluate(() => {
    const map = window.kompasDebug.map;
    const screenPoint = map.project(map.getCenter());
    const canvasBounds = map.getCanvas().getBoundingClientRect();
    return {x: canvasBounds.left + screenPoint.x, y: canvasBounds.top + screenPoint.y};
  });
  await page.mouse.click(point.x, point.y);
}
export {nearbyPlaces} from './support/search-fixtures.mjs';
export const simulateKeyboard = (page, height, scale = 1, offsetTop = 0) =>
  page.evaluate(
    ({visibleHeight, pageScale, pageOffset}) => {
      const viewport = new EventTarget();
      Object.assign(viewport, {height: visibleHeight, offsetTop: pageOffset, scale: pageScale});
      Object.defineProperty(window, 'visualViewport', {configurable: true, value: viewport});
      window.dispatchEvent(new Event('resize'));
    },
    {visibleHeight: height, pageScale: scale, pageOffset: offsetTop}
  );

// Real cover-screen sizes used by card and menu tests; 340×340 remains the default for older tests.
export const FLIP_VIEWPORTS = [
  {name: '340x250', viewport: {width: 340, height: 250}},
  {name: '374x241', viewport: {width: 374, height: 241}}
];
const DEFAULT_FLIP_VIEWPORT = {width: 340, height: 340};

// Run a scenario at a Flip cover-screen viewport inside the existing mobile project.
// Restores the previous viewport even when the callback throws. Returns nothing.
export async function withFlipViewport(page, callback, viewport = DEFAULT_FLIP_VIEWPORT) {
  const previousViewport = page.viewportSize();
  await page.setViewportSize(viewport);
  try {
    await callback(page);
  } finally {
    await page.setViewportSize(previousViewport);
  }
}

// Run a check at a given viewport, restoring the previous one afterward.
// Returns whatever the callback returns.
export async function atViewport(page, viewport, check) {
  const previousViewport = page.viewportSize();
  await page.setViewportSize(viewport);
  try {
    return await check(page);
  } finally {
    await page.setViewportSize(previousViewport);
  }
}

// Wraps navigator.geolocation.watchPosition and getCurrentPosition so success callbacks are queued,
// not called, until the page calls window.releaseHeldFixes(). After release, callbacks pass straight
// through. Error callbacks pass through immediately.
// Why: it keeps the real browser geolocation but controls when the first fix arrives, so the test
// can click the follow button before any fix is delivered.
export async function holdGeolocationFixes(page) {
  await page.addInitScript(() => {
    if (window.__geolocationFixesHeld) return; // Already installed
    window.__geolocationFixesHeld = true;
    window.__geolocationFixesReleased = false;
    const successCallbacks = [];

    // Shared helper: queue a success callback or deliver it immediately after release.
    function holdSuccess(onSuccess, result) {
      if (window.__geolocationFixesReleased) {
        onSuccess(result);
      } else {
        successCallbacks.push(() => onSuccess(result));
      }
    }

    const origWatchPosition = navigator.geolocation.watchPosition.bind(navigator.geolocation);
    navigator.geolocation.watchPosition = function (onSuccess, onError, options) {
      return origWatchPosition(
        result => holdSuccess(onSuccess, result),
        onError,
        options
      );
    };

    const origGetCurrentPosition = navigator.geolocation.getCurrentPosition.bind(navigator.geolocation);
    navigator.geolocation.getCurrentPosition = function (onSuccess, onError, options) {
      return origGetCurrentPosition(
        result => holdSuccess(onSuccess, result),
        onError,
        options
      );
    };

    window.releaseHeldFixes = () => {
      window.__geolocationFixesReleased = true;
      for (const callback of successCallbacks) callback();
    };
  });
}
