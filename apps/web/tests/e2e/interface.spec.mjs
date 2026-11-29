import {test, expect} from '@playwright/test';
import fileSystem from 'node:fs';
import {
  atViewport,
  camera,
  closeCard,
  closeMenu,
  fixture,
  holdGeolocationFixes,
  nearbyPlaces,
  openMenu,
  pointOnMap,
  ready,
  settled,
  simulateKeyboard,
  stubRouting,
  tapMapCenter,
  tapRenderedPlace,
  withFlipViewport,
  CAMERA_HOLD_MILLISECONDS,
  expectCameraToHold,
  expectToHold,
  FLIP_VIEWPORTS,
  mapIdle
} from './helpers.mjs';
import {TAP_BLOCK_AFTER_MOVE_MILLISECONDS} from './support/map-tap-timing.mjs';
import {
  buildingOutlineIds,
  detailsLines,
  JEREVANSKA_CENTRE,
  openSearchFullApp,
  placeRingKeys,
  renderedRoadPoint,
  selectedRoad,
  streetHighlight
} from './support/search-full-app.mjs';

const RESORT_WINDOW_MILLISECONDS = 200;
// A little over the card's own WHEEL_GESTURE_MILLISECONDS.
const WHEEL_GESTURE_GAP_MILLISECONDS = 650;
const TAP_ACTION_WINDOW_MILLISECONDS = 650;
const TOUCH_DRAG_STEP_MILLISECONDS = 25;
// The scale bar and OSM credit share MapLibre's bottom-left corner.
const SCALE_BOX_TOLERANCE_PIXELS = 1;
const SCALE_CORNER_LIMIT_PIXELS = 24;

const SWIPE_EDGE_INSET_PIXELS = 8;
const SWIPE_HEADER_OFFSET_PIXELS = 16;
const SWIPE_MOVE_STEPS = 5;
const SWIPE_STEP_SECONDS = 0.012;

// A step swipe is sized from the measured card and the viewport edge, not from a fixed pixel count.
// Every settled card step lies between that edge and the finger, so the distance alone crosses the
// half-travel threshold; a slow runner cannot turn the release into a non-stepping drag.
async function swipeCard(page, touch, deltaY, {fromHeader = true} = {}) {
  const box = await page.locator('#place-card').boundingBox();
  const screenX = box.x + box.width / 2;
  const screenY = fromHeader ? box.y + SWIPE_HEADER_OFFSET_PIXELS : box.y + box.height / 2;
  const edgeYPixels =
    deltaY < 0 ? SWIPE_EDGE_INSET_PIXELS : page.viewportSize().height - SWIPE_EDGE_INSET_PIXELS;
  const distancePixels = edgeYPixels - screenY;
  const baseTimestampSeconds = Date.now() / 1000;
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{x: screenX, y: screenY, id: 1}],
    timestamp: baseTimestampSeconds
  });
  for (let step = 1; step <= SWIPE_MOVE_STEPS; step++)
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{x: screenX, y: screenY + (distancePixels * step) / SWIPE_MOVE_STEPS, id: 1}],
      timestamp: baseTimestampSeconds + step * SWIPE_STEP_SECONDS
    });
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
    timestamp: baseTimestampSeconds + (SWIPE_MOVE_STEPS + 1) * SWIPE_STEP_SECONDS
  });
}

// A short pull keeps its fixed distance: these assertions are that the card does not step.
async function shortCardPull(page, touch, deltaY, {fromHeader = true} = {}) {
  const box = await page.locator('#place-card').boundingBox();
  const screenX = box.x + box.width / 2;
  const screenY = fromHeader ? box.y + 30 : box.y + box.height / 2;
  const baseTimestampSeconds = Date.now() / 1000;
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{x: screenX, y: screenY, id: 1}],
    timestamp: baseTimestampSeconds
  });
  for (let step = 1; step <= SWIPE_MOVE_STEPS; step++)
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{x: screenX, y: screenY + (deltaY * step) / SWIPE_MOVE_STEPS, id: 1}],
      timestamp: baseTimestampSeconds + step * SWIPE_STEP_SECONDS
    });
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
    timestamp: baseTimestampSeconds + (SWIPE_MOVE_STEPS + 1) * SWIPE_STEP_SECONDS
  });
}

// Leaves the finger down after the last move so a test can read the card's mid-drag geometry.
// A slower step interval makes a deliberate pull settle by distance instead of flick velocity.
async function holdCardDrag(
  page,
  touch,
  deltaY,
  {selector = '#place-card', fromHeader = true, steps = 6, stepMilliseconds = 12} = {}
) {
  const box = await page.locator(selector).boundingBox();
  const screenX = box.x + box.width / 2;
  const screenY = fromHeader ? box.y + 24 : box.y + box.height / 2;
  const baseTimestampSeconds = Date.now() / 1000;
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{x: screenX, y: screenY, id: 1}],
    timestamp: baseTimestampSeconds
  });
  for (let step = 1; step <= steps; step++)
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{x: screenX, y: screenY + (deltaY * step) / steps, id: 1}],
      timestamp: baseTimestampSeconds + (step * stepMilliseconds) / 1000
    });
  return {screenX, screenY};
}

async function releaseCardDrag(touch) {
  await touch.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
}

// A flick is about velocity, so dispatch DOM touches with the timeStamp the gesture code actually reads.
// CDP timestamps are advisory on a busy runner; an explicit value keeps the flick speed deterministic.
async function flickCard(page, deltaY) {
  await page.evaluate((distancePixels) => {
    const card = document.getElementById('place-card');
    const box = card.getBoundingClientRect();
    const clientX = box.left + box.width / 2;
    const startY = box.top + 24;
    const send = (type, yPixels, timeMilliseconds, isEnd = false) => {
      const touch = new Touch({identifier: 1, target: card, clientX, clientY: yPixels});
      const event = new TouchEvent(type, {
        bubbles: true,
        cancelable: true,
        touches: isEnd ? [] : [touch],
        changedTouches: [touch],
        targetTouches: isEnd ? [] : [touch]
      });
      Object.defineProperty(event, 'timeStamp', {value: timeMilliseconds});
      card.dispatchEvent(event);
    };
    const startMilliseconds = 1000;
    send('touchstart', startY, startMilliseconds);
    [0.25, 0.65, 1].forEach((fraction, index) =>
      send('touchmove', startY + distancePixels * fraction, startMilliseconds + (index + 1) * 12)
    );
    send('touchend', startY + distancePixels, startMilliseconds + 48, true);
  }, deltaY);
}

// Card geometry is read after its CSS transition; a state attribute alone can still be mid-flight.
async function cardSettled(page, state) {
  const card = page.locator('#place-card');
  await expect(card).toHaveAttribute('data-state', state);
  await expect.poll(() => card.evaluate((element) => element.getAnimations().length)).toBe(0);
}

// One browser-side box reader for geometry assertions.
const readBoxes = (page, selectors) =>
  page.evaluate(namedSelectors => {
    const box = selector => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const {x, y, width, height} = element.getBoundingClientRect();
      return {x, y, width, height};
    };
    return Object.fromEntries(
      Object.entries(namedSelectors).map(([name, selector]) => [name, box(selector)])
    );
  }, selectors);

const webPackage = JSON.parse(fileSystem.readFileSync(new URL('../../package.json', import.meta.url)));
const builtManifest = JSON.parse(
  fileSystem.readFileSync(new URL('../../../../dist/web/data/manifest.json', import.meta.url))
);
const appName = 'Kompas';
const buildCommit = builtManifest.build?.commit;
const compactFooterPrefix = `${appName} ${webPackage.version} · `;
const fullFooterPrefix = `${compactFooterPrefix}${buildCommit ? `${buildCommit} · ` : ''}`;
const licenceText = '© OpenStreetMap contributors · ODbL · Natural Earth';
const SHORT_TEST_COMMIT = 'a';
// Long enough that the full line cannot fit any supported viewport, whatever the font metrics.
const LONG_TEST_COMMIT = 'a'.repeat(200);

async function expectFooterOnOneLine(page) {
  const metrics = await page.locator('#map-attribution').evaluate(element => {
    const style = getComputedStyle(element);
    return {
      whiteSpace: style.whiteSpace,
      height: element.getBoundingClientRect().height,
      lineHeight: parseFloat(style.lineHeight),
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth
    };
  });
  expect(metrics.whiteSpace).toBe('nowrap');
  expect(metrics.height).toBeLessThanOrEqual(metrics.lineHeight + 1);
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
}

// Controls the manifest commit so the fit decision does not depend on the commit made by the test build.
async function routeFooterCommit(page, commitForRequest) {
  await page.route('**/data/manifest.json', async route => {
    const response = await route.fetch();
    const manifest = await response.json();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ...manifest,
        build: {...manifest.build, name: appName, version: webPackage.version, commit: commitForRequest()}
      })
    });
  });
}

// Checks that the commit is dropped only when the full line would overflow, while the one-line rule still holds.
async function expectFooterVersionState(page, commit, {keepCommit}) {
  const fullText = `${compactFooterPrefix}${commit} · ${licenceText}`;
  const compactText = `${compactFooterPrefix}${licenceText}`;
  const attribution = page.locator('#map-attribution');
  await expect(attribution).toHaveText(keepCommit ? fullText : compactText);

  const fullLineOverflows = await attribution.evaluate((element, text) => {
    const originalNodes = [...element.childNodes];
    element.textContent = text;
    const overflows = element.scrollWidth > element.clientWidth + 1;
    element.replaceChildren(...originalNodes);
    return overflows;
  }, fullText);
  expect(fullLineOverflows).toBe(!keepCommit);

  await expect(attribution.locator('a[href="https://www.openstreetmap.org/copyright"]')).toHaveCount(1);
  await expectFooterOnOneLine(page);
}

async function showFlipModesScreen(page) {
  for (let step = 0; step < 3; step++) {
    if ((await page.evaluate(() => window.kompasDebug.flipDockScreen)) === 'modes') break;
    await page.locator('#menu-toggle').click();
  }
  await expect.poll(() => page.evaluate(() => window.kompasDebug.flipDockScreen)).toBe('modes');
}

test.beforeEach(({page}) => stubRouting(page));

test('dock expands around a stationary header and keeps layer/download options anchored', async ({page}, testInfo) => {
  await page.route('**/data/places.geojson', route => route.fulfill({json: fixture}));
  await ready(page);
  const header = await page.locator('.search-bar').boundingBox();
  const burger = await page.locator('#menu-toggle').boundingBox();
  const search = await page.locator('#search').boundingBox();
  const locate = await page.locator('#position-action').boundingBox();
  // Zoom buttons are hidden via CSS; the position button sits alone in the bottom-right corner.
  await expect(page.locator('.maplibregl-ctrl-zoom-in')).toBeHidden();
  await expect(page.locator('.maplibregl-ctrl-zoom-out')).toBeHidden();
  const viewport = page.viewportSize();
  const rightGap = viewport.width - (locate.x + locate.width);
  const bottomGap = viewport.height - (locate.y + locate.height);
  expect(rightGap).toBeLessThanOrEqual(24);
  expect(bottomGap).toBeLessThanOrEqual(24);
  await page.screenshot({path: testInfo.outputPath('opening.png')});
  await openMenu(page);
  expect(await page.locator('.search-bar').boundingBox()).toEqual(header);
  expect(await page.locator('#menu-toggle').boundingBox()).toEqual(burger);
  // Open results reveal × in its reserved slot; the input keeps the same box.
  await expect(page.locator('#clear-search')).toBeVisible();
  expect(await page.locator('#search').boundingBox()).toEqual(search);
  await expect(page.locator('.layer-tile')).toHaveCount(2);
  await expect(page.locator('#download-title')).toHaveText('Download for offline use');
  await expect(page.getByRole('heading', {name: /Map layers|Offline map/})).toHaveCount(0);
  await expect(page.locator('#toggle-results, #reset')).toHaveCount(0);
  await expect(page.locator('#categories').getByRole('button', {name: 'All categories'})).toHaveAttribute('aria-pressed', 'true');
  const footer = await page.locator('.dock-footer').boundingBox();
  await page.locator('#categories').getByRole('button', {name: 'Eat & drink', exact: true}).click();
  await expect(page.locator('.result')).toHaveCount(0);
  expect(await page.locator('.dock-footer').boundingBox()).toEqual(footer);
  await page.locator('#categories').getByRole('button', {name: 'Eat & drink', exact: true}).click();
  await expect(page.locator('#categories').getByRole('button', {name: 'All categories'})).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#categories [aria-pressed="true"]')).toHaveCount(1);
  await expect(page.locator('.result')).toHaveCount(3);
  expect(await page.locator('.dock-footer').boundingBox()).toEqual(footer);
  await page.screenshot({path: testInfo.outputPath('dock.png')});
  await closeMenu(page);
  expect(await page.locator('.search-bar').boundingBox()).toEqual(header);
  expect(await page.locator('#menu-toggle').boundingBox()).toEqual(burger);
  await expect(page.locator('#clear-search')).toBeHidden();
  expect(await page.locator('#search').boundingBox()).toEqual(search);
});


test('opening search, typing, and choosing a category leave the map still', async ({page}) => {
  await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
  await ready(page);
  await settled(page);
  await page.evaluate(() => window.kompasDebug.map.jumpTo({center: [19.3, 42.5], zoom: 16}));
  const before = await camera(page);
  await page.locator('#search').click();
  await page.locator('#categories').getByRole('button', {name: 'Eat & drink', exact: true}).click();
  await expect(page.locator('.result')).toHaveCount(3);
  await page.locator('#search').fill('Nearby place 3');
  await expect(page.locator('.result')).toHaveCount(1);
  await expectCameraToHold(page, before);
});

test('choosing a result moves the map only when the result is outside the focus zone', {tag: '@phone'}, async ({page, isMobile}) => {
  await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
  await ready(page);
  await settled(page);
  const target = nearbyPlaces.features[0].geometry.coordinates;
  await page.evaluate(
    lngLat => window.kompasDebug.map.jumpTo({center: [lngLat[0] + 0.02, lngLat[1] + 0.01], zoom: 16}),
    target
  );
  if (isMobile) await page.locator('#search').click();
  else await openMenu(page);
  const row = page.locator('.result', {hasText: 'Nearby place 0'});
  const outside = await camera(page);
  await row.click();
  await expect.poll(async () => (await camera(page)).center).not.toEqual(outside.center);
  await settled(page);
  const revealed = await camera(page);
  expect(revealed.zoom).toBe(16);
  await closeCard(page);
  await expect(page.locator('#place-card')).toBeHidden();
  await row.click();
  await expect(page.locator('#place-card')).toBeVisible();
  await expectCameraToHold(page, revealed);
});

test('a chosen result still zooms in to street level from far out', async ({page}) => {
  await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
  await ready(page);
  await settled(page);
  await page.evaluate(() => window.kompasDebug.map.jumpTo({center: [19.26, 42.44], zoom: 11}));
  // Open the dock to access the results list.
  await openMenu(page);
  await page.locator('.result', {hasText: 'Nearby place 0'}).click();
  await expect.poll(async () => (await camera(page)).zoom).toBe(15);
});


test.describe('Desktop floating card', () => {


  test('reveals a place chosen near the bottom of the map above the card', {tag: '@desktop'}, async ({page}) => {
    await page.setViewportSize({width: 1440, height: 900});
    const place = fixture.features[1];
    await page.route('**/data/places.geojson', route => route.fulfill({json: fixture}));
    await ready(page);
    // Put the place just inside the old focus zone but under the new floating card.
    await page.evaluate(coordinates => {
      const map = window.kompasDebug.map;
      map.jumpTo({zoom: 16});
      const target = map.project(coordinates);
      const {width, height} = map.getCanvas().getBoundingClientRect();
      const centre = map.unproject([width / 2 + target.x - 900, height / 2 + target.y - 650]);
      map.jumpTo({center: centre.toArray(), zoom: 16});
    }, place.geometry.coordinates);
    await mapIdle(page);
    const before = await pointOnMap(page, place.geometry.coordinates);
    expect(before.y).toBeGreaterThan(600);
    expect(before.y).toBeLessThan(690);
    await page.locator('#search').fill('Mimoza');
    await expect(page.locator('.result')).toHaveCount(1);
    await page.locator('.result').first().click();
    await settled(page);
    await mapIdle(page);
    const card = await page.locator('#place-card').boundingBox();
    const panel = await page.locator('#desktop-search-panel').boundingBox();
    const after = await pointOnMap(page, place.geometry.coordinates);
    expect(card.x).toBeCloseTo(220, 0);
    expect(panel.y + panel.height).toBeLessThan(card.y - 16);
    expect(after.x).toBeGreaterThan(panel.x + panel.width + 16);
    expect(after.y).toBeLessThan(card.y - 8);
    expect(after.y).toBeGreaterThan(96);
  });



});

test(
  'phone place card from search steps through peek, full, fullscreen and back',
  {tag: ['@phone', '@phone-only']},
  async ({page}, testInfo) => {
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    await ready(page);
    const touch = await page.context().newCDPSession(page);
    const card = page.locator('#place-card');
    const cardSettled = async (state) => {
      await expect(card).toHaveAttribute('data-state', state);
      await expect.poll(() => card.evaluate((element) => element.getAnimations().length)).toBe(0);
    };
    const viewport = page.viewportSize();
    const searchBar = page.locator('.search-bar');
    const locate = page.locator('#position-badge');

    await page.locator('#search').click();
    await page.locator('#categories').getByRole('button', {name: 'Shops', exact: true}).click();
    // Read in the click's own task: the card must open as a peek, not shrink down from full height.
    const opening = await page.locator('.result', {hasText: 'Nearby place 0'}).evaluate((row) => {
      row.click();
      const element = document.getElementById('place-card');
      return {height: element.getBoundingClientRect().height, animations: element.getAnimations().length};
    });
    expect(opening.animations).toBe(0);
    expect(opening.height).toBeLessThan(100);

    await cardSettled('peek');
    await expect(page.locator('#search-bubble')).toBeVisible();
    await expect(page.locator('#results-strip')).toBeHidden();
    const peek = await card.boundingBox();
    expect(peek.height).toBeLessThan(100);
    expect(peek.x).toBeLessThanOrEqual(12);
    expect(peek.x + peek.width).toBeGreaterThanOrEqual(viewport.width - 12);
    await expect(page.locator('#place-body')).toHaveJSProperty('inert', true);
    const clippedBody = await page.locator('#place-body').boundingBox();
    // Allows the 1px border and sub-pixel text layout.
    expect(clippedBody.y).toBeGreaterThanOrEqual(peek.y + peek.height - 2);
    const closeBox = await page.locator('#close-place').boundingBox();
    expect(closeBox.width).toBeLessThanOrEqual(1);
    await expect(locate).toBeVisible();
    const locatePeek = await locate.boundingBox();
    const peekGap = peek.y - (locatePeek.y + locatePeek.height);
    expect(peekGap).toBeGreaterThanOrEqual(8);
    expect(peekGap).toBeLessThanOrEqual(24);
    await page.screenshot({path: testInfo.outputPath('phone-peek.png')});

    // Peek -> Full.
    await swipeCard(page, touch, -160);
    await cardSettled('full');
    await expect(page.locator('#search-bubble')).toBeHidden();
    await expect(page.locator('#results-strip')).toBeVisible();
    await expect(page.locator('#results-strip-label')).toHaveText('Shops');
    await expect(searchBar).toBeVisible();
    await expect(page.locator('#point-from')).toBeVisible();
    await expect(locate).toBeVisible();
    await settled(page);
    const place = await pointOnMap(page, nearbyPlaces.features[0].geometry.coordinates);
    const strip = await page.locator('#results-strip').boundingBox();
    const full = await card.boundingBox();
    expect(place.y).toBeGreaterThan(strip.y + strip.height);
    expect(place.y).toBeLessThan(full.y);
    const locateFull = await locate.boundingBox();
    const fullGap = full.y - (locateFull.y + locateFull.height);
    expect(fullGap).toBeGreaterThanOrEqual(8);
    expect(fullGap).toBeLessThanOrEqual(24);
    await page.screenshot({path: testInfo.outputPath('phone-full.png')});

    // Full -> Fullscreen (swipe up) hides search and the map, and covers the viewport.
    await swipeCard(page, touch, -180);
    await cardSettled('fullscreen');
    await expect(searchBar).toBeHidden();
    await expect(page.locator('#results-strip')).toBeHidden();
    await expect(locate).toBeHidden();
    await expect(page.locator('#point-from')).toBeVisible();
    const fullScreen = await card.boundingBox();
    expect(fullScreen.x).toBe(0);
    expect(fullScreen.y).toBe(0);
    expect(fullScreen.width).toBe(viewport.width);
    expect(fullScreen.height).toBeGreaterThanOrEqual(viewport.height - 1);
    await page.screenshot({path: testInfo.outputPath('phone-fullscreen.png')});

    // Fullscreen -> Full (swipe down) restores the strip.
    await swipeCard(page, touch, 180);
    await cardSettled('full');
    await expect(searchBar).toBeVisible();
    await expect(page.locator('#results-strip')).toBeVisible();
    await expect(locate).toBeVisible();

    // Tapping the strip brings the list back with the card in Peek.
    await page.locator('#results-strip').click();
    await cardSettled('peek');
    await expect(page.locator('#search-bubble')).toBeVisible();

    // The handle steps the card up: Peek -> Full -> Fullscreen.
    await page.locator('#card-handle').click();
    await cardSettled('full');
    await page.locator('#card-handle').click();
    await cardSettled('fullscreen');

    // Fullscreen -> Full -> Peek (swipe down steps back).
    await swipeCard(page, touch, 180);
    await cardSettled('full');
    await swipeCard(page, touch, 140);
    await cardSettled('peek');
    await expect(page.locator('#search-bubble')).toBeVisible();

    // A short full card also swipes from its body, not only the header.
    await page.locator('#card-handle').click();
    await cardSettled('full');
    await swipeCard(page, touch, 120, {fromHeader: false});
    await cardSettled('peek');
    await expect(page.locator('#search-bubble')).toBeVisible();

    // Peek -> closed, leaving search open.
    await swipeCard(page, touch, 60);
    await expect(card).toBeHidden();
    await expect(page.locator('#search-bubble')).toBeVisible();
    await expect(page.locator('body')).toHaveAttribute('data-view', 'search');
  }
);

test(
  'phone map pick opens the card in Full and swipes through Fullscreen and closed',
  {tag: ['@phone', '@phone-only']},
  async ({page}) => {
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    await ready(page);
    const touch = await page.context().newCDPSession(page);
    const card = page.locator('#place-card');
    const cardSettled = async (state) => {
      await expect(card).toHaveAttribute('data-state', state);
      await expect.poll(() => card.evaluate((element) => element.getAnimations().length)).toBe(0);
    };

    await tapRenderedPlace(
      page,
      nearbyPlaces.features[0].geometry.coordinates,
      nearbyPlaces.features[0].properties.id
    );
    await cardSettled('full');
    await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');
    await expect(page.locator('#results-strip')).toBeHidden();
    await expect(page.locator('#search-bubble')).toBeHidden();
    await expect(page.locator('#point-from')).toBeVisible();
    const locate = page.locator('#position-badge');
    await expect(locate).toBeVisible();
    const full = await card.boundingBox();
    const locateFull = await locate.boundingBox();
    const fullGap = full.y - (locateFull.y + locateFull.height);
    expect(fullGap).toBeGreaterThanOrEqual(8);
    expect(fullGap).toBeLessThanOrEqual(24);

    // Full -> Fullscreen (tap the handle steps up, no search behind).
    await page.locator('#card-handle').click();
    await cardSettled('fullscreen');
    await expect(page.locator('.search-bar')).toBeHidden();
    await expect(locate).toBeHidden();
    await expect(page.locator('#point-from')).toBeVisible();

    // Fullscreen -> Full.
    await swipeCard(page, touch, 180);
    await cardSettled('full');
    await expect(page.locator('.search-bar')).toBeVisible();

    // Full -> closed (no Peek when opened from the map).
    await swipeCard(page, touch, 140);
    await expect(card).toBeHidden();
    await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');
  }
);

test(
  'phone card top follows the finger between Full and Fullscreen',
  {tag: ['@phone', '@phone-only']},
  async ({page}) => {
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    await ready(page);
    const touch = await page.context().newCDPSession(page);
    const card = page.locator('#place-card');
    const settled = async (state) => {
      await expect(card).toHaveAttribute('data-state', state);
      await expect.poll(() => card.evaluate((element) => element.getAnimations().length)).toBe(0);
    };

    await page.locator('#search').click();
    await page.locator('.result', {hasText: 'Nearby place 0'}).click();
    await settled('peek');
    const peek = await card.boundingBox();
    await holdCardDrag(page, touch, -60, {stepMilliseconds: 100});
    const rising = await card.boundingBox();
    expect(rising.y).toBeLessThan(peek.y);
    expect(rising.height).toBeGreaterThan(peek.height);
    // The Peek max-height must not cap the rectangle while the finger owns it.
    expect(await card.evaluate(element => element.style.maxHeight)).toBe('none');
    // Capture the release state in the same task; a slow runner can finish the animation before the next CDP reply.
    await card.evaluate(element => {
      element.releaseSnapshot = null;
      element.addEventListener('touchend', () => {
        element.releaseSnapshot = {
          animations: element.getAnimations().length,
          topPixels: element.getBoundingClientRect().top
        };
      }, {once: true});
    });
    await releaseCardDrag(touch);
    // Release animates from the dragged pixels to the settled step, not from auto.
    const release = await card.evaluate(element => element.releaseSnapshot);
    expect(release.animations).toBeGreaterThan(0);
    expect(release.topPixels).toBeGreaterThanOrEqual(rising.y);
    expect(release.topPixels).toBeLessThan(peek.y);
    await settled('peek');
    await swipeCard(page, touch, -160);
    await settled('full');
    const full = await card.boundingBox();
    const viewport = page.viewportSize();

    // Halfway through the pull the card is taller, with its top still between Full and the screen edge.
    await holdCardDrag(page, touch, -125);
    const raised = await card.boundingBox();
    expect(raised.y).toBeLessThan(full.y);
    expect(raised.y).toBeGreaterThan(0);
    expect(raised.height).toBeGreaterThan(full.height);
    expect(raised.height).toBeLessThan(viewport.height + 1);
    await releaseCardDrag(touch);
    await settled('fullscreen');

    // Coming back down, the top edge sinks and uncovers the map above it.
    await holdCardDrag(page, touch, 125);
    const sinking = await card.boundingBox();
    expect(sinking.y).toBeGreaterThan(0);
    expect(sinking.y).toBeLessThan(full.y);
    const isMapAboveCard = await page.evaluate(
      ({x, y}) => !document.elementFromPoint(x, y)?.closest('#place-card'),
      {x: viewport.width / 2, y: sinking.y / 2}
    );
    expect(isMapAboveCard).toBe(true);
    await releaseCardDrag(touch);
    await settled('full');
  }
);

test(
  'phone Full does not scroll but Fullscreen does and pulls down from the top',
  {tag: ['@phone', '@phone-only']},
  async ({page}) => {
    const tall = structuredClone(nearbyPlaces);
    tall.features[0].properties.opening_hours = Array.from({length: 40}, () => 'Mo-Fr 08:00-17:00').join('; ');
    tall.features[0].properties.website = 'https://example.com';
    await page.route('**/data/places.geojson', route => route.fulfill({json: tall}));
    await ready(page);
    const touch = await page.context().newCDPSession(page);
    const card = page.locator('#place-card');
    const cardSettled = async (state) => {
      await expect(card).toHaveAttribute('data-state', state);
      await expect.poll(() => card.evaluate((element) => element.getAnimations().length)).toBe(0);
    };

    await page.locator('#search').click();
    await page.locator('.result', {hasText: 'Nearby place 0'}).click();
    await cardSettled('peek');
    await swipeCard(page, touch, -160);
    await cardSettled('full');
    expect(await card.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
    // A tall Full card has no scroll range; a drag on its body steps it instead.
    expect(await card.evaluate((element) => {
      element.scrollTop = 80;
      return element.scrollTop;
    })).toBe(0);
    await swipeCard(page, touch, 180, {fromHeader: false});
    await cardSettled('peek');
    expect(await card.evaluate((element) => element.scrollTop)).toBe(0);

    await page.locator('#card-handle').click();
    await cardSettled('full');
    const restingFull = await card.boundingBox();
    await holdCardDrag(page, touch, -100, {stepMilliseconds: 100});
    const growing = await card.boundingBox();
    expect(growing.y).toBeLessThan(restingFull.y);
    expect(growing.height).toBeGreaterThan(restingFull.height);
    expect(await card.evaluate(element => element.style.maxHeight)).toBe('none');
    await releaseCardDrag(touch);
    await cardSettled('full');
    await page.locator('#card-handle').click();
    await cardSettled('fullscreen');
    expect(await card.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeGreaterThan(0);
    const visibleCard = await card.boundingBox();
    const screenX = visibleCard.x + visibleCard.width / 2;
    const screenY = visibleCard.y + visibleCard.height / 2;
    await touch.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [{x: screenX, y: screenY, id: 1}]});
    for (let step = 1; step <= 6; step++)
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{x: screenX, y: screenY - step * 20, id: 1}]
      });
    await touch.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
    expect(await card.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await expect(card).toHaveAttribute('data-state', 'fullscreen');

    // A downward touch while content remains scrolled only scrolls it; it must not pull the card.
    const scrolledTop = await card.evaluate((element) => element.scrollTop);
    const scrollTimestampSeconds = Date.now() / 1000;
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{x: screenX, y: screenY, id: 1}],
      timestamp: scrollTimestampSeconds
    });
    for (let step = 1; step <= 2; step++)
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{x: screenX, y: screenY + step * 20, id: 1}],
        timestamp: scrollTimestampSeconds + step * 0.012
      });
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
      timestamp: scrollTimestampSeconds + 3 * 0.012
    });
    await expect(card).toHaveAttribute('data-state', 'fullscreen');
    expect(await card.evaluate((element) => element.scrollTop)).toBeLessThan(scrolledTop);

    // Once the content is back at the top, a further downward pull returns to Full.
    await card.evaluate((element) => {
      element.scrollTop = 0;
    });
    await swipeCard(page, touch, 180, {fromHeader: false});
    await cardSettled('full');
  }
);

test(
  'focusing content clipped by a tall Full card opens Fullscreen',
  {tag: ['@phone', '@phone-only']},
  async ({page}) => {
    const tall = structuredClone(nearbyPlaces);
    tall.features[0].properties.phone = Array.from({length: 80}, () => '+381 11 1234567').join('; ');
    tall.features[0].properties.website = 'https://example.com';
    await page.route('**/data/places.geojson', route => route.fulfill({json: tall}));
    await ready(page);
    const touch = await page.context().newCDPSession(page);
    const card = page.locator('#place-card');

    await page.locator('#search').click();
    await page.locator('.result', {hasText: 'Nearby place 0'}).click();
    await swipeCard(page, touch, -160);
    await expect(card).toHaveAttribute('data-state', 'full');
    const link = card.locator('a[href^="https://example.com"]');
    await expect(link).toHaveCount(1);
    const fullBox = await card.boundingBox();
    const hiddenBox = await link.boundingBox();
    expect(hiddenBox.y).toBeGreaterThan(fullBox.y + fullBox.height);

    await link.focus();
    await expect(card).toHaveAttribute('data-state', 'fullscreen');
    await expect.poll(() => link.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return box.top >= -1 && box.bottom <= innerHeight + 1;
    })).toBe(true);
  }
);

test(
  'a quick flick moves a phone card one step and reduced motion keeps the same end states',
  {tag: ['@phone', '@phone-only']},
  async ({page}) => {
    await page.emulateMedia({reducedMotion: 'reduce'});
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    await ready(page);
    const card = page.locator('#place-card');

    await page.locator('#search').click();
    await page.locator('.result', {hasText: 'Nearby place 0'}).click();
    await expect(card).toHaveAttribute('data-state', 'peek');

    // 20 px is below the slow-drag halfway threshold; only the flick's velocity moves the card.
    await flickCard(page, -20);
    await expect(card).toHaveAttribute('data-state', 'full');
    const durations = await card.evaluate((element) => getComputedStyle(element).transitionDuration);
    expect(durations.split(',').map((value) => value.trim())).toEqual(['0s']);
    await flickCard(page, 20);
    await expect(card).toHaveAttribute('data-state', 'peek');
  }
);


test(
  'phone results strip names the active category and query',
  {tag: ['@phone', '@phone-only']},
  async ({page}) => {
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    await ready(page);
    const touch = await page.context().newCDPSession(page);
    const card = page.locator('#place-card');
    const stripLabel = page.locator('#results-strip-label');

    await page.locator('#search').click();
    await page.locator('#categories').getByRole('button', {name: 'Shops', exact: true}).click();
    await page.locator('#search').fill('Nearby');
    await page.locator('.result', {hasText: 'Nearby place 0'}).click();
    await expect(card).toHaveAttribute('data-state', 'peek');
    await swipeCard(page, touch, -160);
    await expect(card).toHaveAttribute('data-state', 'full');
    await expect(stripLabel).toHaveText('Shops · “Nearby”');

    await page.locator('#results-strip').click();
    await expect(card).toHaveAttribute('data-state', 'peek');
    await page.locator('#categories').getByRole('button', {name: 'All categories'}).click();
    await page.locator('.result', {hasText: 'Nearby place 0'}).click();
    await expect(card).toHaveAttribute('data-state', 'peek');
    await swipeCard(page, touch, -160);
    await expect(stripLabel).toHaveText('All · “Nearby”');

    await page.locator('#results-strip').click();
    await expect(card).toHaveAttribute('data-state', 'peek');
    await page.locator('#clear-search').click();
    await page.locator('#categories').getByRole('button', {name: 'Shops', exact: true}).click();
    await page.locator('.result', {hasText: 'Nearby place 0'}).click();
    await expect(card).toHaveAttribute('data-state', 'peek');
    await swipeCard(page, touch, -160);
    await expect(stripLabel).toHaveText('Shops');
  }
);



test(
  'phone keyboard: the focus zone is judged after it closes, and the map stays still while it is open',
  {tag: ['@phone', '@phone-only']},
  async ({page}) => {
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    await ready(page);
    await settled(page);
    const place = nearbyPlaces.features[0].geometry.coordinates;
    await page.evaluate(lngLat => window.kompasDebug.map.jumpTo({center: lngLat, zoom: 16}), place);
    await page.locator('#search').click();
    const row = page.locator('.result', {hasText: 'Nearby place 0'});

    // First choice with no keyboard puts the place in the resting zone.
    await row.click();
    await expect(page.locator('#place-card')).toBeVisible();
    await settled(page);
    await mapIdle(page);
    const resting = await camera(page);
    await closeCard(page);

    // With the keyboard up, the same place would be outside the shrunken zone; the camera must not react to that.
    await simulateKeyboard(page, 420);
    await row.click();
    await expect(page.locator('#place-card')).toBeVisible();
    await simulateKeyboard(page, 840);
    await expectCameraToHold(page, resting);

    // A keyboard raised over an open card leaves the camera still, and closing it leaves the place uncovered.
    await simulateKeyboard(page, 420);
    await expectCameraToHold(page, resting);
    await simulateKeyboard(page, 840);
    await settled(page);
    await expect(async () => {
      const point = await pointOnMap(page, place);
      const bubble = await page.locator('#search-bubble').boundingBox();
      const card = await page.locator('#place-card').boundingBox();
      expect(point.y).toBeGreaterThan(bubble.y + bubble.height);
      expect(point.y).toBeLessThan(card.y);
    }).toPass({timeout: 15000});
  }
);

test(
  'a small visual viewport without a phone keyboard does not hold the camera back',
  {tag: '@phone'},
  async ({page, isMobile}) => {
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    await ready(page);
    await settled(page);
    const place = nearbyPlaces.features[0].geometry.coordinates;
    await page.evaluate(
      lngLat => window.kompasDebug.map.jumpTo({center: [lngLat[0] + 0.02, lngLat[1] + 0.01], zoom: 16}),
      place
    );
    if (isMobile) {
      await page.locator('#search').click();
    } else {
      // On desktop, results are in the search panel; typing a query makes them visible.
      await page.locator('#search').fill('Nearby');
    }
    // A pinch-zoomed phone page, or a desktop window's visual viewport: neither is a keyboard.
    await simulateKeyboard(page, 420, isMobile ? 1.5 : 1);
    const before = await camera(page);
    await page.locator('.result', {hasText: 'Nearby place 0'}).click();
    await expect.poll(async () => (await camera(page)).center).not.toEqual(before.center);
  }
);

test('the result list keeps its order while a chosen place is open and re-sorts after', {tag: '@phone'}, async ({page, isMobile}) => {
  await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
  await ready(page);
  await settled(page);
  const lastPlace = nearbyPlaces.features[5].geometry.coordinates;
  await page.evaluate(lngLat => window.kompasDebug.map.jumpTo({center: lngLat, zoom: 16}), lastPlace);
  if (isMobile) await page.locator('#search').click();
  else await openMenu(page);
  const names = page.locator('.result strong');
  await expect(names.first()).toHaveText('Nearby place 5');
  const order = await names.allTextContents();

  // The far row is outside the zone, so the map travels to the other end of the list.
  await page.locator('.result', {hasText: 'Nearby place 0'}).click();
  await expect.poll(async () => (await camera(page)).center[0]).toBeLessThan(lastPlace[0] - 0.01);
  await settled(page);
  await expectToHold(async () => expect(await names.allTextContents()).toEqual(order), RESORT_WINDOW_MILLISECONDS);

  await closeCard(page);
  await page.evaluate(() => window.kompasDebug.map.panBy([1, 0], {duration: 0}));
  await expect(names.first()).toHaveText('Nearby place 0');
});

test('panning the map changes the first result to the place nearest the new centre', async ({page}) => {
  // Create places at known positions so nearest ordering is deterministic.
  const places = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: {type: 'Point', coordinates: [19.25, 42.44]},
        properties: {id: 'near-west', name: 'West Place', category: 'shops', kind: 'shop', visibilityLevel: 4}
      },
      {
        type: 'Feature',
        geometry: {type: 'Point', coordinates: [19.28, 42.44]},
        properties: {id: 'near-east', name: 'East Place', category: 'shops', kind: 'shop', visibilityLevel: 4}
      },
      {
        type: 'Feature',
        geometry: {type: 'Point', coordinates: [19.30, 42.44]},
        properties: {id: 'far-east', name: 'Far East', category: 'shops', kind: 'shop', visibilityLevel: 4}
      }
    ]
  };
  await page.route('**/data/places.geojson', route => route.fulfill({json: places}));
  await ready(page);
  await openMenu(page);

  // Default centre is near [19.26, 42.437]; West Place (19.25) is nearest.
  await expect(page.locator('.result').first()).toContainText('West Place');

  // Pan the map east so East Place becomes nearest.
  await page.evaluate(() => {
    window.kompasDebug.map.jumpTo({center: [19.28, 42.44], zoom: window.kompasDebug.map.getZoom()});
  });
  await settled(page);

  // After moveend, the list re-sorts; East Place (19.28) is now nearest.
  await expect(page.locator('.result').first()).toContainText('East Place');
});

test('category filter then query filter narrows results to both', async ({page}) => {
  const places = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: {type: 'Point', coordinates: [19.25, 42.44]},
        properties: {id: 'cafe-a', name: 'Cafe Alpha', category: 'food', kind: 'cafe', visibilityLevel: 4}
      },
      {
        type: 'Feature',
        geometry: {type: 'Point', coordinates: [19.26, 42.44]},
        properties: {id: 'cafe-b', name: 'Cafe Beta', category: 'food', kind: 'cafe', visibilityLevel: 4}
      },
      {
        type: 'Feature',
        geometry: {type: 'Point', coordinates: [19.27, 42.44]},
        properties: {id: 'shop-a', name: 'Alpha Shop', category: 'shops', kind: 'shop', visibilityLevel: 4}
      },
      {
        type: 'Feature',
        geometry: {type: 'Point', coordinates: [19.28, 42.44]},
        properties: {id: 'sight-a', name: 'Alpha Sight', category: 'sights', kind: 'museum', visibilityLevel: 4}
      }
    ]
  };
  await page.route('**/data/places.geojson', route => route.fulfill({json: places}));
  await ready(page);
  await openMenu(page);

  // No filter: all 4 places shown
  await expect(page.locator('.result')).toHaveCount(4);

  // Press food category: only 2 cafes
  await page.locator('#categories').getByRole('button', {name: 'Eat & drink', exact: true}).click();
  await expect(page.locator('.result')).toHaveCount(2);
  // Waiting assertions avoid racing the re-render after category click
  await expect(page.locator('.result', {hasText: 'Cafe Alpha'})).toHaveCount(1);
  await expect(page.locator('.result', {hasText: 'Cafe Beta'})).toHaveCount(1);

  // Type query within the category: only Cafe Alpha matches 'alpha' + food
  await page.locator('#search').fill('alpha');
  await expect(page.locator('.result')).toHaveCount(1);
  await expect(page.locator('.result').first()).toContainText('Cafe Alpha');
  // Alpha Shop (shops) and Alpha Sight (sights) are excluded by category
});
test('search highlights the nearest match on the map without moving it', async ({page}) => {
  await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
  await ready(page);
  await settled(page);
  const nearest = nearbyPlaces.features[3];
  await page.evaluate(
    lngLat => window.kompasDebug.map.jumpTo({center: lngLat, zoom: 16}),
    nearest.geometry.coordinates
  );
  const before = await camera(page);
  await page.locator('#search').fill('Nearby');
  // On desktop, filling the search shows the desktop panel; the highlight still works.
  await expect
    .poll(() =>
      page.evaluate(
        () => window.kompasDebug.map.queryRenderedFeatures({layers: ['search-place']})[0]?.properties.label
      )
    )
    .toBe(nearest.properties.name);
  expect(await camera(page)).toEqual(before);
});

test(
  'choosing a route point from a result shows the route controls',
  {tag: '@phone'},
  async ({page, isMobile}) => {
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    await ready(page);
    await page.locator('#search').fill('Nearby place 0');
    await page.locator('.result', {hasText: 'Nearby place 0'}).click();
    await expect(page.locator('#place-card')).toBeVisible();
    if (isMobile) await page.locator('#card-handle').click();
    await page.locator('#point-from').click();
    await expect(page.locator('#place-card')).toBeHidden();
    await expect(page.locator('#route-endpoints')).toBeVisible();
    await expect(page.locator('#route-from')).toContainText('Nearby place 0');
  }
);

test('a tapped map pin follows the focus zone like a result', {tag: '@phone'}, async ({page, isMobile}) => {
  await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
  await ready(page);
  await settled(page);
  const place = nearbyPlaces.features[0].geometry.coordinates;
  const firstFeatureId = nearbyPlaces.features[0].properties.id;

  // The taller #249 card fills the screen centre on a phone. Start the pin in the upper uncovered map, which stays
  // inside the focus zone once the Full card opens; only a pin outside that zone may move the camera.
  const {height} = page.viewportSize();
  const pinOffsetPixels = Math.round(height / 5);
  let tapPoint = null;
  for (const zoom of [17, 18, 19, 20, 21]) {
    await page.evaluate(
      ({coordinates, zoom, offsetPixels}) => {
        const map = window.kompasDebug.map;
        map.jumpTo({center: coordinates, zoom});
        const centredPin = map.project(coordinates);
        // A centre below the pin makes the pin appear above it, clear of the open card.
        const shiftedCentre = map.unproject([centredPin.x, centredPin.y + offsetPixels]);
        map.jumpTo({center: shiftedCentre, zoom});
      },
      {coordinates: place, zoom, offsetPixels: pinOffsetPixels}
    );
    await expect.poll(() => page.evaluate(() => window.kompasDebug.map.areTilesLoaded())).toBe(true);
    await mapIdle(page);
    tapPoint = await page.evaluate(
      ({coordinates, id}) => {
        const map = window.kompasDebug.map;
        const layers = map
          .getStyle()
          .layers.map(layer => layer.id)
          .filter(layerId => layerId.startsWith('place-icons-'));
        if (!map.queryRenderedFeatures({layers}).some(feature => feature.id === id)) return null;
        const screenPoint = map.project(coordinates);
        const canvasBounds = map.getCanvas().getBoundingClientRect();
        return {x: canvasBounds.left + screenPoint.x, y: canvasBounds.top + screenPoint.y};
      },
      {coordinates: place, id: firstFeatureId}
    );
    if (tapPoint) break;
  }
  expect(tapPoint).not.toBeNull();
  const initialCamera = await camera(page);
  await page.mouse.click(tapPoint.x, tapPoint.y);
  await expect(page.locator('#place-name')).toHaveText('Nearby place 0');
  const pinCoveredByCard = () =>
    page.evaluate(coordinates => {
      const map = window.kompasDebug.map;
      const point = map.project(coordinates);
      const canvas = map.getCanvas().getBoundingClientRect();
      const card = document.getElementById('place-card').getBoundingClientRect();
      const x = canvas.left + point.x;
      const y = canvas.top + point.y;
      return x >= card.left && x <= card.right && y >= card.top && y <= card.bottom;
    }, place);
  expect(await pinCoveredByCard()).toBe(false);
  const expectCameraHeld = async () => {
    expect(await camera(page)).toEqual(initialCamera);
  };
  await expectToHold(expectCameraHeld, CAMERA_HOLD_MILLISECONDS);
  await closeCard(page);
  await expect(page.locator('#place-card')).toBeHidden();

  // Pushed to the right edge of the uncovered map, the same pin is outside the zone: the map moves.
  const pushRight = isMobile ? -114 : -540;
  await page.evaluate(screenX => window.kompasDebug.map.panBy([screenX, 0], {duration: 0}), pushRight);
  await settled(page);
  await expect.poll(() => page.evaluate(() => window.kompasDebug.map.areTilesLoaded())).toBe(true);
  const before = await camera(page);
  const pin = await pointOnMap(page, place);
  if (isMobile) await page.touchscreen.tap(pin.x, pin.y);
  else await page.mouse.click(pin.x, pin.y);
  await expect(page.locator('#place-card')).toBeVisible();
  await expect.poll(async () => (await camera(page)).center).not.toEqual(before.center);
  await settled(page);
  const moved = await pointOnMap(page, place);
  expect(moved.x).toBeLessThan(pin.x);
});

test(
  'phone category strip scrolls to the active chip and with a mouse wheel',
  {tag: ['@phone', '@phone-only']},
  async ({page}) => {
    // Use a narrow mobile viewport (360 × 740) so all five category chips overflow the strip.
    // 360 px is still a Mobile viewport (wider than 400 or taller than 400, so not Flip).
    await page.setViewportSize({width: 360, height: 740});
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    await ready(page);
    await page.locator('#search').click();
    const strip = page.locator('#categories');
    const chip = name => strip.getByRole('button', {name, exact: true});
    const chipInStrip = async name => {
      const box = await chip(name).boundingBox();
      const stripBox = await strip.boundingBox();
      return box.x >= stripBox.x - 1 && box.x + box.width <= stripBox.x + stripBox.width + 1;
    };
    // 'Essentials' is the rightmost chip; at 360 px it starts outside the visible strip.
    expect(await chipInStrip('Essentials')).toBe(false);
    // A plain DOM click: Playwright's own click would scroll the chip into view and hide a failure.
    await chip('Essentials').evaluate(element => element.click());
    await expect.poll(() => chipInStrip('Essentials')).toBe(true);
    await chip('Essentials').evaluate(element => element.click());
    // Pressing the active chip again returns to All, which is now the pressed chip.
    await expect(chip('All categories')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#categories [aria-pressed="true"]')).toHaveCount(1);

    const scrolled = await strip.evaluate(element => {
      const start = element.scrollLeft;
      element.dispatchEvent(new WheelEvent('wheel', {deltaY: 60, bubbles: true, cancelable: true}));
      return element.scrollLeft - start;
    });
    expect(scrolled).toBeGreaterThan(0);
  }
);

test(
  'category toggle cycle selects, switches, and clears the filter',
  async ({page}) => {
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    await ready(page);
    await page.locator('#search').click();

    // Press 'Eat & drink': it is the only pressed button, and results are filtered to that category.
    await page.locator('#categories').getByRole('button', {name: 'Eat & drink', exact: true}).click();
    await expect(page.locator('#categories [aria-pressed="true"]')).toHaveCount(1);
    await expect(page.locator('#categories').getByRole('button', {name: 'Eat & drink', exact: true})).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.result')).toHaveCount(3);

    // Press 'Shops': only Shops is pressed, and results switch to that category.
    await page.locator('#categories').getByRole('button', {name: 'Shops', exact: true}).click();
    await expect(page.locator('#categories [aria-pressed="true"]')).toHaveCount(1);
    await expect(page.locator('#categories').getByRole('button', {name: 'Shops', exact: true})).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.result')).toHaveCount(3);

    // Press 'Shops' again: All is pressed, and all results are shown.
    await page.locator('#categories').getByRole('button', {name: 'Shops', exact: true}).click();
    await expect(page.locator('#categories').getByRole('button', {name: 'All categories'})).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#categories [aria-pressed="true"]')).toHaveCount(1);
    await expect(page.locator('.result')).toHaveCount(6);
  }
);



test(
  'one wheel gesture changes the phone card state only once',
  {tag: ['@phone', '@phone-only']},
  async ({page}) => {
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    await ready(page);
    await page.locator('#search').click();
    await page.locator('.result', {hasText: 'Nearby place 0'}).click();
    const card = page.locator('#place-card');
    await expect(card).toHaveAttribute('data-state', 'peek');
    expect(await page.evaluate(() => window.kompasDebug.selected)).not.toBeNull();
    const wheelBurst = deltaY =>
      card.evaluate((element, delta) => {
        for (let event = 0; event < 6; event++)
          element.dispatchEvent(new WheelEvent('wheel', {deltaY: delta, bubbles: true, cancelable: true}));
      }, deltaY);
    await wheelBurst(40);
    await expect(card).toHaveAttribute('data-state', 'full');
    // Input timing, not a wait for state: the card ignores wheel events until the previous gesture has ended.
    await page.waitForTimeout(WHEEL_GESTURE_GAP_MILLISECONDS);
    await wheelBurst(-40);
    await expect(card).toHaveAttribute('data-state', 'peek');
    await page.waitForTimeout(WHEEL_GESTURE_GAP_MILLISECONDS);
    await wheelBurst(-40);
    await expect(card).toBeHidden();
    // A wheel close reaches onCardSwipedAway in app.js, which clears the selection with the card.
    await expect.poll(() => page.evaluate(() => window.kompasDebug.selected)).toBeNull();
  }
);


test('a camera move ending keeps keyboard focus on the same result row', async ({page}) => {
  await ready(page);
  await openMenu(page);
  const row = page.locator('.result').first();
  const rowId = await row.getAttribute('data-id');
  await row.focus();
  await page.evaluate(() => window.kompasDebug.map.fire('moveend'));
  await expect(page.locator('.result:focus')).toHaveAttribute('data-id', rowId);
});

// A slight touchpad swipe as Chrome on Linux reports it: small deltas a few milliseconds apart. One page.evaluate sends
// them all, so no Playwright round trip widens the gaps: MapLibre starts the move from the second event, carrying it,
// only when that event arrives within its 40 ms first-event timer.
async function swipeTouchpad(page, {events, deltaY, gapMilliseconds}) {
  await page.evaluate(
    async ({events, deltaY, gapMilliseconds}) => {
      const map = window.kompasDebug.map;
      const canvasContainer = map.getCanvasContainer();
      const bounds = canvasContainer.getBoundingClientRect();
      const options = {deltaY, clientX: bounds.left + bounds.width / 2, clientY: bounds.top + bounds.height / 2};
      for (let index = 0; index < events; index++) {
        canvasContainer.dispatchEvent(new WheelEvent('wheel', {...options, bubbles: true, cancelable: true}));
        await new Promise(resolve => setTimeout(resolve, gapMilliseconds));
      }
    },
    {events, deltaY, gapMilliseconds}
  );
}

// Zoom speed and feel are MapLibre's own (ADR 0015); this checks only what the app relies on: wheel input zooms, and
// its movestart carries the input event, which app.js uses to stop the first location fix from re-centring.

// Attribution lives in the dock footer, not as a floating control on the map.
test('attribution appears in dock footer and updates with satellite toggle', async ({page}) => {
  await ready(page);
  // No floating attribution control
  await expect(page.locator('.maplibregl-ctrl-attrib')).toHaveCount(0);

  // Open menu to reveal dock footer
  await openMenu(page);
  const attribution = page.locator('#map-attribution');
  await expect(attribution).toBeVisible();

  // Exact text: spaces around links preserved, each link appears once
  await expect(attribution).toHaveText(fullFooterPrefix + licenceText);
  const osmLink = attribution.locator('a[href="https://www.openstreetmap.org/copyright"]');
  await expect(osmLink).toHaveCount(1);

  // Toggle satellite on: eMapa link appears
  await page.getByRole('button', {name: 'Satellite', exact: true}).click();
  await expect.poll(() => page.evaluate(() => window.kompasDebug.satellite)).toBe(true);
  const emapaLink = attribution.locator('a[href="https://emapa.me/"]');
  await expect(emapaLink).toHaveCount(1);
  // The imagery credit makes the full line overflow, so only the commit is dropped.
  await expect(attribution).toHaveText(compactFooterPrefix + licenceText + ' · Imagery: eMapa · Ortofoto 2025');

  // Toggle satellite off: eMapa link disappears
  await page.getByRole('button', {name: 'Satellite', exact: true}).click();
  await expect.poll(() => page.evaluate(() => window.kompasDebug.satellite)).toBe(false);
  await expect(emapaLink).toHaveCount(0);
  await expect(attribution).toHaveText(fullFooterPrefix + licenceText);

  // Turning on transport (which has no attribution) must not change the attribution text.
  const attributionBeforeTransport = await attribution.textContent();
  await page.getByRole('button', {name: 'Transport', exact: true}).click();
  await expect.poll(() => page.evaluate(() => window.kompasDebug.transport)).toBe(true);
  await expect(attribution).toHaveText(attributionBeforeTransport);
});

// Same attribution checks at Flip viewport

test.describe('dock footer build version', () => {
  // The manifest route must reach the page rather than a cached service-worker response.
  test.use({serviceWorkers: 'block'});

  test('dock footer shows the build version on one line at Flip, Mobile and desktop', {tag: '@phone'}, async ({page}) => {
    let footerCommit = SHORT_TEST_COMMIT;
    await routeFooterCommit(page, () => footerCommit);

    for (const viewport of [
      {width: 1280, height: 800, device: 'desktop'},
      {width: 412, height: 840, device: 'mobile'}
    ]) {
      await atViewport(page, viewport, async () => {
        footerCommit = SHORT_TEST_COMMIT;
        await ready(page);
        await expect(page.locator('body')).toHaveAttribute('data-device', viewport.device);
        await openMenu(page);
        await expectFooterVersionState(page, SHORT_TEST_COMMIT, {keepCommit: true});
      });
    }

    for (const viewport of [
      {width: 374, height: 241},
      {width: 340, height: 250}
    ]) {
      await atViewport(page, viewport, async () => {
        footerCommit = LONG_TEST_COMMIT;
        await ready(page);
        await expect(page.locator('body')).toHaveAttribute('data-device', 'flip');
        await showFlipModesScreen(page);
        await expectFooterVersionState(page, LONG_TEST_COMMIT, {keepCommit: false});
      });
    }
  });
});

// ---------------------------------------------------------------------------
// Full-screen map and scale bar (issue #97)
// ---------------------------------------------------------------------------

async function assertMapFillsViewport(page) {
  const viewport = page.viewportSize();
  const mapBox = await page.locator('#map').boundingBox();
  expect(mapBox).not.toBeNull();
  const mapWidthDiff = Math.abs(mapBox.width - viewport.width);
  const mapHeightDiff = Math.abs(mapBox.height - viewport.height);
  expect(mapWidthDiff).toBeLessThanOrEqual(1);
  expect(mapHeightDiff).toBeLessThanOrEqual(1);

  const canvasBox = await page.locator('#map canvas').boundingBox();
  expect(canvasBox).not.toBeNull();
  const canvasWidthDiff = Math.abs(canvasBox.width - viewport.width);
  const canvasHeightDiff = Math.abs(canvasBox.height - viewport.height);
  expect(canvasWidthDiff).toBeLessThanOrEqual(1);
  expect(canvasHeightDiff).toBeLessThanOrEqual(1);
}

async function assertScaleBarInBottomLeft(page) {
  const scaleBar = page.locator('.maplibregl-ctrl-scale');
  await expect(scaleBar).toBeVisible();
  const box = await scaleBar.boundingBox();
  expect(box).not.toBeNull();
  expect(box.x).toBeLessThanOrEqual(24);
  const viewport = page.viewportSize();
  const bottomGap = viewport.height - (box.y + box.height);
  expect(bottomGap).toBeLessThanOrEqual(24);
}

// Returns a list of element identifiers that overlap the scale bar's bounding box.
// Walks every candidate under .sidebar, .map-area and body > main and checks their
// rects against the scale bar's rect. Elements whose background, border or text paints
// are kept; purely transparent wrappers and ancestor containers are excluded.
// Includes pointer-events: none elements — those are exactly what this check must catch
// (e.g. the closed .sidebar).
export async function scaleBarCulprits(page) {
  return page.evaluate(() => {
    const scaleBar = document.querySelector('.maplibregl-ctrl-scale');
    if (!scaleBar) return [];
    const scaleRect = scaleBar.getBoundingClientRect();
    if (!scaleRect.width) return [];

    const containers = [
      document.querySelector('.sidebar'),
      document.querySelector('.map-area'),
      document.querySelector('body > main')
    ].filter(Boolean);

    const culprits = [];

    for (const container of containers) {
      const allElements = container.querySelectorAll('*');
      for (const element of allElements) {
        // Skip the scale bar itself and its descendants
        if (element.classList.contains('maplibregl-ctrl-scale')) continue;
        if (scaleBar.contains(element)) continue;
        // Skip the OSM credit line — it is intentionally below the scale bar
        if (element.classList.contains('osm-credit-line')) continue;
        if (element.closest('.osm-credit-line')) continue;
        // Skip ancestors of the scale bar — their rects naturally contain it
        if (element.contains(scaleBar)) continue;
        // Skip the map canvas
        if (element.tagName === 'CANVAS') continue;

        // Must be visible and have a non-empty rect
        if (!element.checkVisibility()) continue;
        const rect = element.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;

        // Check if rect intersects the scale bar's rect
        if (rect.right <= scaleRect.left || rect.left >= scaleRect.right ||
            rect.bottom <= scaleRect.top || rect.top >= scaleRect.bottom) {
          continue;
        }

        const style = getComputedStyle(element);

        // Exclude elements whose computed background-color is transparent and that
        // have no direct text and no border. Only direct text nodes count — descendant
        // text belongs to child elements, not to a transparent wrapper.
        const hasDirectText = Array.from(element.childNodes).some(
          node => node.nodeType === Node.TEXT_NODE && node.textContent.trim().length > 0
        );
        const hasBorder = parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== 'none';
        const backgroundColor = style.backgroundColor;
        const hasBackground = backgroundColor && backgroundColor !== 'transparent' && backgroundColor !== 'rgba(0, 0, 0, 0)';

        if (!hasDirectText && !hasBorder && !hasBackground) continue;

        culprits.push(element.id ? `#${element.id}` : element.tagName.toLowerCase());
      }
    }

    return culprits;
  });
}

async function assertNoOverlapAtScaleBar(page) {
  const culprits = await scaleBarCulprits(page);
  expect(culprits).toEqual([]);
}

// Proves attribution refreshes when a source is added after load.
test('attribution refreshes when a source is added after load', async ({page}) => {
  await ready(page);

  // Verify the debug object is available
  const hasDebug = await page.evaluate(() => !!window.kompasDebug?.map);
  expect(hasDebug).toBe(true);

  // Add a geojson source with a custom attribution and a visible layer using it
  await page.evaluate(() => {
    const map = window.kompasDebug.map;
    map.addSource('test-credit', {
      type: 'geojson',
      data: {type: 'FeatureCollection', features: []},
      attribution: '<a href="https://example.org/">Test credit</a>'
    });
    map.addLayer({
      id: 'test-credit-layer',
      type: 'symbol',
      source: 'test-credit',
      layout: {
        'text-field': 'test'
      }
    });
  });

  // Wait for the attribution container to contain the new link
  await expect.poll(async () => {
    return page.evaluate(() => {
      const container = document.getElementById('map-attribution');
      return container?.querySelector('a[href="https://example.org/"]')?.textContent ?? null;
    });
  }).toBe('Test credit');
});

// ---------------------------------------------------------------------------
// Zoom buttons removed (issue #98)
// ---------------------------------------------------------------------------


test('keyboard zoom still works', {tag: ['@mobile-only', '@phone']}, async ({page}) => {
  await ready(page);
  const startZoom = await page.evaluate(() => window.kompasDebug.map.getZoom());
  // Focus the map canvas and press '+' to zoom in
  await page.locator('#map canvas').focus();
  await page.keyboard.press('+');
  await expect
    .poll(async () => page.evaluate(() => window.kompasDebug.map.getZoom()))
    .toBeGreaterThan(startZoom);
});

// ---------------------------------------------------------------------------
// GPS follow location (issue #99, reviewed in #127) — real geolocation
// ---------------------------------------------------------------------------

const FIRST_FIX = {latitude: 42.4411, longitude: 19.2627, accuracy: 18};
const SECOND_FIX = {latitude: 42.4511, longitude: 19.2727, accuracy: 15};

// Helper: wait until the position badge reaches a live state after a geolocation update.
async function waitForLiveFix(page) {
  await expect
    .poll(() => page.locator('#position-badge').getAttribute('data-state'))
    .toBe('live');
}

test.describe('GPS follow location', {tag: ['@mobile-only', '@phone']}, () => {
  test.use({permissions: ['geolocation'], geolocation: FIRST_FIX});

  // Click centres on the fix, then a new fix moves the same followed camera.
  // Pan the camera far from the fix first, so the centre assertion is meaningful.
  test('following starts on click and tracks a new fix', async ({page, context}) => {
    await ready(page);
    await context.setGeolocation(FIRST_FIX);
    await waitForLiveFix(page);

    // Pan far from the fix so the centre check is not trivial.
    await page.evaluate(() =>
      window.kompasDebug.map.jumpTo({center: [19.0, 42.2]})
    );
    await settled(page);

    // Click the position button to start following.
    await page.locator('#position-action').click();
    await settled(page);

    // data-following should be true.
    await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'true');
    // aria-pressed should be true.
    await expect(page.locator('#position-action')).toHaveAttribute('aria-pressed', 'true');
    // Camera should centre on the fix.
    await expect
      .poll(() =>
        page.evaluate(
          (fix) => window.kompasDebug.map.getCenter().distanceTo({lng: fix.longitude, lat: fix.latitude}),
          FIRST_FIX
        )
      )
      .toBeLessThan(150);

    // Simulate a new fix at a different location and wait for the followed camera to reach it.
    await context.setGeolocation(SECOND_FIX);
    await waitForLiveFix(page);
    await settled(page);
    await expect
      .poll(() =>
        page.evaluate(
          (fix) => window.kompasDebug.map.getCenter().distanceTo({lng: fix.longitude, lat: fix.latitude}),
          SECOND_FIX
        )
      )
      .toBeLessThan(150);
  });

  // Test c: Second click stops following; a later fix does not move the camera.
  test('second click stops following', async ({page, context}) => {
    await ready(page);
    await context.setGeolocation(FIRST_FIX);
    await waitForLiveFix(page);

    // Start following.
    await page.locator('#position-action').click();
    await settled(page);
    await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'true');

    // Second click stops following.
    await page.locator('#position-action').click();
    await settled(page);
    await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'false');
    await expect(page.locator('#position-action')).toHaveAttribute('aria-pressed', 'false');

    // Record the camera position after stopping.
    const stoppedCamera = await camera(page);

    // A new fix should not move the camera.
    await context.setGeolocation(SECOND_FIX);
    await waitForLiveFix(page);
    await settled(page);

    // Camera should not have moved.
    expect(await camera(page)).toEqual(stoppedCamera);
  });

  // Test d: Drag the map stops following; a new fix after drag does not move the camera.
  test('dragging map stops following', async ({page, context}) => {
    await ready(page);
    await context.setGeolocation(FIRST_FIX);
    await waitForLiveFix(page);

    // Start following.
    await page.locator('#position-action').click();
    await settled(page);
    await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'true');

    // Drag the map on the canvas (simulates user gesture with originalEvent).
    const canvas = page.locator('#map canvas');
    const box = await canvas.boundingBox();
    const centerX = box.x + box.width / 2;
    const centerY = box.y + box.height / 2;
    await page.mouse.move(centerX, centerY);
    await page.mouse.down();
    await page.mouse.move(centerX + 100, centerY + 100);
    await page.mouse.up();
    await settled(page);

    // Following should be off.
    await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'false');
    await expect(page.locator('#position-action')).toHaveAttribute('aria-pressed', 'false');

    // Deliver a new fix — camera should hold.
    const afterDrag = await camera(page);
    await context.setGeolocation(SECOND_FIX);
    await waitForLiveFix(page);
    await settled(page);
    await expectCameraToHold(page, afterDrag);
  });
});

// ---------------------------------------------------------------------------
// Desktop search bar (issue #101)
// ---------------------------------------------------------------------------

test.describe('Desktop search bar', () => {
  test.use({viewport: {width: 1280, height: 800}});










});

// ---------------------------------------------------------------------------
// Mobile search bar (issue #102)
// ---------------------------------------------------------------------------

test.describe('Mobile search bar', () => {
  test.use({viewport: {width: 412, height: 840}});




});

// ---------------------------------------------------------------------------
// Flip search bar (issue #103)
// ---------------------------------------------------------------------------

test.describe('Flip search bar', () => {




});

// Test e: Geolocation permission denied — click shows recovery message in #error.
test.describe('GPS follow location — denied', {tag: ['@mobile-only', '@phone']}, () => {
  test('clicking position button with geolocation denied', async ({page}) => {
    // Simulate denied state: override permissions.query to return 'denied' for geolocation,
    // and have watchPosition call the error callback with code 1 (PERMISSION_DENIED).
    await page.addInitScript(() => {
      const originalQuery = navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query = async (permissionDescriptor) => {
        if (permissionDescriptor?.name === 'geolocation') {
          return {state: 'denied', addEventListener: () => {}};
        }
        return originalQuery(permissionDescriptor);
      };
      const originalWatchPosition = navigator.geolocation.watchPosition;
      navigator.geolocation.watchPosition = function(success, error, options) {
        if (error) error({code: 1, message: 'Permission denied'});
        return originalWatchPosition.call(this, success, error, options);
      };
    });
    await ready(page);
    // The tracker sees permission 'denied' from the query, so start() sets 'denied' immediately.
    await expect
      .poll(() => page.locator('#position-badge').getAttribute('data-state'))
      .toBe('denied');

    // Click the position button — it should trigger requestPosition, which shows the recovery message.
    await page.locator('#position-action').click();
    await settled(page);

    // data-following should remain false.
    await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'false');
    // The error panel should show the recovery message.
    await expect(page.locator('#error')).toBeVisible();
    await expect(page.locator('#error-text')).toHaveText(/Location blocked/);
  });
});

// ---------------------------------------------------------------------------
// Regression tests for #127
// ---------------------------------------------------------------------------

// Defect 1: Click the follow button *before* any usable fix arrives.
// Uses holdGeolocationFixes so the first fix is queued until after the click.
test.describe('GPS follow — click before fix arrives', {tag: ['@mobile-only', '@phone']}, () => {
  test.use({permissions: ['geolocation'], geolocation: FIRST_FIX});

  test('start following before fix arrives', async ({page, context}) => {
    await holdGeolocationFixes(page);
    await ready(page);
    // State is 'acquiring' because the fix is held.
    await expect(page.locator('#position-badge')).toHaveAttribute('data-state', 'acquiring');

    // Click to start following — fix has not arrived yet.
    await page.locator('#position-action').click();
    await settled(page);
    await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'true');
    await expect(page.locator('#position-badge')).toHaveAttribute('data-state', 'acquiring');

    // Release the held fix — the tracker receives it.
    await page.evaluate(() => window.releaseHeldFixes());
    await waitForLiveFix(page);
    await settled(page);

    // Following should still be active and camera centred on the fix.
    await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'true');
    await expect
      .poll(() =>
        page.evaluate(
          (fix) => window.kompasDebug.map.getCenter().distanceTo({lng: fix.longitude, lat: fix.latitude}),
          FIRST_FIX
        )
      )
      .toBeLessThan(150);

    // Record camera while following (centered on FIRST_FIX).
    const whileFollowing = await camera(page);

    // Drag the map — should stop following without re-centring.
    const canvas = page.locator('#map canvas');
    const box = await canvas.boundingBox();
    const centerX = box.x + box.width / 2;
    const centerY = box.y + box.height / 2;
    await page.mouse.move(centerX, centerY);
    await page.mouse.down();
    await page.mouse.move(centerX + 100, centerY + 100);
    await page.mouse.up();
    await settled(page);
    await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'false');

    // The drag must not have re-centred the camera (defect 1: #isLocationRequested not cleared
    // by the follow branch causes refresh() to re-center on the old fix).
    const afterDrag = await camera(page);
    const reCentered = await page.evaluate(
      ({whileFollowingCenter}) => {
        return window.kompasDebug.map.getCenter().distanceTo({
          lng: whileFollowingCenter[0],
          lat: whileFollowingCenter[1]
        }) < 100;
      },
      {whileFollowingCenter: whileFollowing.center}
    );
    expect(reCentered).toBe(false);

    // Deliver another fix — camera should hold at the dragged position.
    await context.setGeolocation(SECOND_FIX);
    await waitForLiveFix(page);
    await settled(page);
    await expectCameraToHold(page, afterDrag);
  });
});

// Restart with the same coordinates: follow, drag (stops), click again after the fix goes stale.
// The stale state forces #startFollowing through requestPosition(), which is where the old code
// failed to reset #lastFollowedCoordinates and never moved the camera on the retry.
test.describe('GPS follow — restart with same coordinates', {tag: ['@mobile-only', '@phone']}, () => {
  test.use({permissions: ['geolocation'], geolocation: FIRST_FIX});

  test('restart following with same coordinates', async ({page, context}) => {
    // Install the clock before the page loads so the PositionTracker's reevaluation interval
    // uses the controlled clock. After making the fix stale, we switch to setSystemTime so
    // that Date.now() advances naturally and MapLibre's easeTo animations work normally.
    await page.clock.install();
    await ready(page);
    await context.setGeolocation(FIRST_FIX);
    await waitForLiveFix(page);

    // Start following.
    await page.locator('#position-action').click();
    await settled(page);
    await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'true');

    // Drag the map to stop following.
    const canvas = page.locator('#map canvas');
    const box = await canvas.boundingBox();
    const centerX = box.x + box.width / 2;
    const centerY = box.y + box.height / 2;
    await page.mouse.move(centerX, centerY);
    await page.mouse.down();
    await page.mouse.move(centerX + 100, centerY + 100);
    await page.mouse.up();
    await settled(page);
    await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'false');

    // Fast-forward past the freshness limit so the fix becomes stale.
    // This is essential: when the state is still 'live', #startFollowing moves the camera
    // directly and the old code works. Only a stale state forces the requestPosition() path.
    await page.clock.fastForward(31_000);
    await expect(page.locator('#position-badge')).toHaveAttribute('data-state', 'stale');

    // Switch to system time so MapLibre's easeTo animations (requestAnimationFrame) work normally.
    // The state remains 'stale' because the snapshot was already updated by the clock.
    await page.clock.setSystemTime(new Date());

    // Click again — the stale state forces a retry, which delivers the same coordinates.
    await page.locator('#position-action').click();
    await settled(page);
    await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'true');

    // Camera should centre on the fix — this is the key assertion.
    // On the old code, #lastFollowedCoordinates was not reset, so #isNewFollowFix returned false
    // and the camera stayed where the drag left it (~150 m from the fix) even though data-following
    // was 'true'. A tight tolerance distinguishes 'camera at fix' from 'camera where drag left it'.
    await expect
      .poll(() =>
        page.evaluate(
          (fix) => window.kompasDebug.map.getCenter().distanceTo({lng: fix.longitude, lat: fix.latitude}),
          FIRST_FIX
        )
      )
      .toBeLessThan(50);
  });
});

// Resize while following: following should not stop.
// The old code stopped following on every movestart that wasn't tagged by the follower.
// A viewport resize fires movestart synchronously, so following was incorrectly stopped.
test.describe('GPS follow — resize while following', {tag: ['@mobile-only', '@phone']}, () => {
  test.use({permissions: ['geolocation'], geolocation: FIRST_FIX});

  test('map resize does not stop following', async ({page, context}) => {
    await ready(page);
    await context.setGeolocation(FIRST_FIX);
    await waitForLiveFix(page);

    // Start following and wait for the camera animation to fully settle.
    // Without this wait, the follow ease may still be running when we resize,
    // and MapLibre fires no movestart while already moving — so the old code's
    // stopFollowingOnForeignMove never fires and the test passes by accident.
    await page.locator('#position-action').click();
    await settled(page);
    await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'true');
    await expectCameraToHold(page, await camera(page));

    // Resize the viewport by a clear amount so the map container actually changes size.
    const resizedViewport = {width: 390, height: 844};
    await page.setViewportSize(resizedViewport);
    await settled(page);

    // Following should still be active after resize.
    await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'true');
  });
});

// Dismissed prompt: start with permission not granted, click triggers error callback.
test.describe('GPS follow — dismissed prompt', {tag: ['@mobile-only', '@phone']}, () => {
  test('dismissed permission prompt shows error', async ({page}) => {
    // Simulate permission not granted: watchPosition calls error callback with code 1.
    await page.addInitScript(() => {
      const originalQuery = navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query = async (permissionDescriptor) => {
        if (permissionDescriptor?.name === 'geolocation') {
          return {state: 'prompt', addEventListener: () => {}};
        }
        return originalQuery(permissionDescriptor);
      };
      const originalWatchPosition = navigator.geolocation.watchPosition.bind(navigator.geolocation);
      navigator.geolocation.watchPosition = function(success, error, options) {
        // Simulate the error callback being called (permission dismissed).
        if (error) error({code: 1, message: 'Permission dismissed'});
        return originalWatchPosition(success, error, options);
      };
    });
    await ready(page);
    // State is 'prompt' after the error callback (code 1 with permission !== 'denied').
    await expect
      .poll(() => page.locator('#position-badge').getAttribute('data-state'))
      .toBe('prompt');

    // Click the position button — following should not start, error should be visible.
    await page.locator('#position-action').click();
    await settled(page);
    await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'false');
    await expect(page.locator('#error')).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Search Bar states and the All category (issue #246)
// ---------------------------------------------------------------------------

test.describe('Search Bar states and All category', () => {
  const allChip = page => page.locator('#categories').getByRole('button', {name: 'All categories'});

  test('desktop focus opens nearby results and × returns through Open to Empty', {tag: '@desktop'}, async ({page}) => {
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    await ready(page);
    const clearButton = page.locator('#clear-search');
    const panel = page.locator('#desktop-search-panel');

    await expect(clearButton).toBeHidden();
    await expect(panel).toHaveAttribute('data-state', 'empty');
    await expect(page.locator('#results')).toBeHidden();

    // Focusing with no query opens the joined panel with a nearest-first nearby list.
    await page.locator('#search').focus();
    await expect(clearButton).toBeVisible();
    await expect(panel).toHaveAttribute('data-state', 'open');
    await expect(page.locator('.result')).toHaveCount(6);
    await expect(page.locator('.result').first()).toContainText('Nearby place 0');
    await expect(page.locator('#results')).toBeVisible();

    await clearButton.click();
    await expect(clearButton).toBeHidden();
    await expect(panel).toHaveAttribute('data-state', 'empty');
    await expect(page.locator('#results')).toBeHidden();
  });

  test('desktop focus from Empty opens results without closing a map-picked card', {tag: '@desktop'}, async ({page}) => {
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    await ready(page);
    await closeMenu(page);
    const panel = page.locator('#desktop-search-panel');
    await expect(panel).toHaveAttribute('data-state', 'empty');

    await page.locator('#categories button[data-category="food"]').click();
    await expect(page.locator('#categories button[data-category="food"]')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#clear-search').click();
    await expect(panel).toHaveAttribute('data-state', 'empty');
    // A category narrows the place source, so pick a place that survives that filter.
    const place = nearbyPlaces.features[1];
    await tapRenderedPlace(page, place.geometry.coordinates, place.properties.id);
    await settled(page);
    await expect(page.locator('#place-card')).toBeVisible();
    await expect(panel).toHaveAttribute('data-state', 'empty');
    await expect
      .poll(() => page.evaluate(() => window.kompasDebug.map.getLayoutProperty('search-result-places', 'visibility')))
      .toBe('visible');
    await expect(page.locator('#categories button[data-category="food"]')).toHaveAttribute('aria-pressed', 'true');

    await page.locator('#search').focus();
    await expect(panel).toHaveAttribute('data-state', 'open');
    await expect(page.locator('#results')).toBeVisible();
    await expect(page.locator('#place-card')).toBeVisible();
  });

  test('a street row opens the same Road card as a map tap', async ({page}) => {
    await openSearchFullApp(page, JEREVANSKA_CENTRE);
    const roadPoint = await renderedRoadPoint(page);
    expect(roadPoint).not.toBeNull();
    // MapLibre ignores taps for a moment after a camera move; the reference tap follows that window.
    await page.waitForTimeout(TAP_BLOCK_AFTER_MOVE_MILLISECONDS);
    await page.mouse.click(roadPoint.x, roadPoint.y);
    await expect(page.locator('#place-name')).toHaveText('Jerevanska');
    await expect(page.locator('#place-category')).toHaveText('Road');
    // The last line is the tap's pixel-derived coordinate; the row uses the road segment's recorded coordinate.
    const tappedDetails = (await detailsLines(page)).slice(0, -1);
    await closeCard(page);

    await page.locator('#search').fill('jerevanska');
    const streetRow = page.locator('.result[data-kind="street"]');
    await expect(streetRow).toHaveCount(1);
    await expect(streetRow).toHaveAttribute('data-id', 'street/jerevanska');
    await expect(streetRow.locator('strong')).toHaveText('Jerevanska');
    await expect(streetRow.locator('small')).toHaveText('Street');
    expect(await streetRow.locator('.symbol').textContent()).toContain('🛣');
    await expect.poll(async () => (await streetHighlight(page)).names).toEqual(['Jerevanska']);
    expect((await streetHighlight(page)).filter).toEqual(['in', ['get', 'name'], ['literal', ['Jerevanska']]]);
    expect((await streetHighlight(page)).color).toBe('#2e7d32');

    await streetRow.click();
    await expect(page.locator('#place-card')).toBeVisible();
    await expect(page.locator('#place-name')).toHaveText('Jerevanska');
    await expect(page.locator('#place-category')).toHaveText('Road');
    expect((await detailsLines(page)).slice(0, -1)).toEqual(tappedDetails);
    await expect.poll(async () => (await selectedRoad(page)).filter).toEqual([
      '==',
      ['get', 'name'],
      'Jerevanska'
    ]);
    expect((await selectedRoad(page)).color).toBe('#c43f3f');
    await expect.poll(async () => (await selectedRoad(page)).names).toEqual(['Jerevanska']);
    await expect.poll(async () => (await streetHighlight(page)).names).toEqual([]);
  });

  test('an address row lists the places inside its building', async ({page}) => {
    await openSearchFullApp(page);
    await page.locator('#search').fill('bulevar');
    const addressRow = page.locator('.result[data-kind="address"]');
    await expect(addressRow).toHaveCount(1);
    await addressRow.click();
    await expect(page.locator('#place-name')).toHaveText('Building 18');
    await expect(page.locator('#place-details .section-title')).toHaveText([
      'Addresses',
      'Inside this building',
      'Details'
    ]);
    await expect(page.locator('#place-details .details-section--inside-this-building .detail-value')).toHaveText([
      'Bulevar Cafe · Café',
      'Bulevar Market · Market',
      'Threshold Cafe · Café'
    ]);
  });

  test('result rings and the building outline survive a card close', async ({page}) => {
    await openSearchFullApp(page);
    await page.locator('#search').fill('bulevar');
    const cafeRow = page.locator('.result[data-id="node/1"]');
    await expect(cafeRow).toBeVisible();
    const expectHighlights = async () => {
      await expect.poll(() => placeRingKeys(page)).toEqual(['node/1', 'node/2']);
      await expect.poll(() => buildingOutlineIds(page)).toEqual([4]);
    };
    await expectHighlights();

    await cafeRow.click();
    await expect(page.locator('#place-card')).toBeVisible();
    await closeCard(page);
    await expectHighlights();
  });


  test('desktop × in Filled clears the query and keeps results open, then closes card and results', {tag: '@desktop'}, async ({page}) => {
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    await ready(page);
    const clearButton = page.locator('#clear-search');
    await page.locator('#search').fill('Nearby place 0');
    await expect(page.locator('.result')).toHaveCount(1);
    await page.locator('.result').first().click();
    await expect(page.locator('#place-card')).toBeVisible();

    await clearButton.click();
    await expect(page.locator('#search')).toHaveValue('');
    await expect(clearButton).toBeVisible();
    await expect(page.locator('#desktop-search-panel')).toHaveAttribute('data-state', 'open');
    await expect(page.locator('#results')).toBeVisible();
    await expect(page.locator('#place-card')).toBeVisible();

    await clearButton.click();
    await expect(clearButton).toBeHidden();
    await expect(page.locator('#place-card')).toBeHidden();
    await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');
  });

  test('desktop × in the Open dock closes the dock and a chosen place card', {tag: '@desktop'}, async ({page}) => {
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    await ready(page);
    await openMenu(page);
    await expect(page.locator('#results')).toBeVisible();

    await page.locator('.result').first().click();
    await expect(page.locator('#place-card')).toBeVisible();
    await settled(page);
    await expect(page.locator('#clear-search')).toBeVisible();
    await expect(page.locator('#search')).toHaveAttribute('aria-expanded', 'true');

    await page.locator('#clear-search').click();
    await expect(page.locator('#dock-content')).toBeHidden();
    await expect(page.locator('#place-card')).toBeHidden();
    await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');
  });

  test('phone focus opens the bubble in Open and × returns to the map', {tag: ['@phone', '@phone-only']}, async ({page}) => {
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    await ready(page);
    await expect(page.locator('#clear-search')).toBeHidden();

    await page.locator('#search').focus();
    await expect(page.locator('body')).toHaveAttribute('data-view', 'search');
    await expect(page.locator('#search-bubble')).toBeVisible();
    await expect(page.locator('#clear-search')).toBeVisible();
    await expect(page.locator('.result')).toHaveCount(6);

    await page.locator('.result').first().click();
    await expect(page.locator('#place-card')).toBeVisible();
    await page.locator('#clear-search').click();
    await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');
    await expect(page.locator('#search-bubble')).toBeHidden();
    await expect(page.locator('#place-card')).toBeHidden();
    await expect(page.locator('#clear-search')).toBeHidden();
  });

  test('phone dock shows × with an empty field and × in Open returns to the map', {tag: ['@phone', '@phone-only']}, async ({page}) => {
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    await ready(page);
    const clearButton = page.locator('#clear-search');

    await openMenu(page);
    // Opening the dock shows results, so the empty field is Open and already has ×.
    await expect(clearButton).toBeVisible();
    await page.locator('#search').focus();
    await expect(page.locator('#search')).toBeFocused();
    await expect(page.locator('#dock-content')).toBeVisible();
    await expect(clearButton).toBeVisible();
    await page.locator('#search').fill('Nearby place 1');
    await expect(clearButton).toBeVisible();
    await clearButton.click();
    await expect(page.locator('#search')).toHaveValue('');
    await expect(page.locator('body')).toHaveAttribute('data-view', 'dock');
    await expect(clearButton).toBeVisible();

    await clearButton.click();
    await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');
    await expect(page.locator('#map')).toBeVisible();
    await expect(clearButton).toBeHidden();
    await expect(page.locator('#dock-content')).toBeHidden();
  });


  test('the active category returns to All without clearing the query', async ({page}) => {
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    await ready(page);
    await page.locator('#search').fill('Nearby');
    await expect(page.locator('.result')).toHaveCount(6);

    const shops = page.locator('#categories').getByRole('button', {name: 'Shops', exact: true});
    await shops.click();
    await expect(shops).toHaveAttribute('aria-pressed', 'true');
    await expect(allChip(page)).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.result')).toHaveCount(3);

    await shops.click();
    await expect(allChip(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#categories [aria-pressed="true"]')).toHaveCount(1);
    await expect(page.locator('#search')).toHaveValue('Nearby');
    await expect(page.locator('.result')).toHaveCount(6);
  });

});

test.describe('Active category chip', () => {
  const shopsButton = page => page.locator('#categories button[data-category="shops"]');
  const allButton = page => page.locator('#categories button[data-category=""]');
  const rowRemove = page => page.locator('#remove-category');
  const rowPill = page => page.locator('#active-category-pill');
  const mapChip = page => page.locator('#active-category-chip');
  const chipRemove = page => page.locator('#active-category-chip-remove');

  test('desktop × on the active chip unsets the category and keeps the query', {tag: '@desktop'}, async ({page}) => {
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    await ready(page);
    await closeMenu(page);
    await page.locator('#search').fill('Nearby');
    await expect(page.locator('.result')).toHaveCount(6);

    const shops = shopsButton(page);
    await shops.click();
    await expect(shops).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.result')).toHaveCount(3);
    await expect(rowRemove(page)).toBeVisible();
    await expect(rowRemove(page)).toHaveAttribute('aria-label', 'Remove category Shops');
    expect(await shops.evaluate(element => element.tagName)).toBe('BUTTON');
    expect(await rowRemove(page).evaluate(element => element.tagName)).toBe('BUTTON');
    const shopBox = await shops.boundingBox();
    const removeBox = await rowRemove(page).boundingBox();
    const pillBox = await rowPill(page).boundingBox();
    expect(shopBox.height).toBeGreaterThanOrEqual(40);
    expect(removeBox.width).toBeGreaterThanOrEqual(40);
    expect(removeBox.height).toBeGreaterThanOrEqual(40);
    // The × is a separate button, but both it and the label sit inside the one green active pill.
    expect(shopBox.x).toBeGreaterThanOrEqual(pillBox.x);
    expect(shopBox.y).toBeGreaterThanOrEqual(pillBox.y);
    expect(shopBox.x + shopBox.width).toBeLessThanOrEqual(pillBox.x + pillBox.width + 0.5);
    expect(shopBox.y + shopBox.height).toBeLessThanOrEqual(pillBox.y + pillBox.height + 0.5);
    expect(removeBox.x).toBeGreaterThanOrEqual(pillBox.x);
    expect(removeBox.y).toBeGreaterThanOrEqual(pillBox.y);
    expect(removeBox.x + removeBox.width).toBeLessThanOrEqual(pillBox.x + pillBox.width + 0.5);
    expect(removeBox.y + removeBox.height).toBeLessThanOrEqual(pillBox.y + pillBox.height + 0.5);
    expect(await rowPill(page).evaluate(element => getComputedStyle(element).borderRadius)).toBe('20px');
    expect(await rowPill(page).evaluate(element => getComputedStyle(element).paddingLeft)).toBe('14px');
    expect(await rowPill(page).evaluate(element => getComputedStyle(element).paddingRight)).toBe('10px');
    expect(await rowPill(page).evaluate(element => getComputedStyle(element).gap)).toBe('6px');
    const scrollLeft = await page.locator('#categories').evaluate(element => element.scrollLeft);

    await rowRemove(page).click();
    await expect(rowRemove(page)).toBeHidden();
    await expect(shops).toHaveAttribute('aria-pressed', 'false');
    await expect(allButton(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#search')).toHaveValue('Nearby');
    await expect(page.locator('.result')).toHaveCount(6);
    expect(await page.locator('#categories').evaluate(element => element.scrollLeft)).toBe(scrollLeft);

    const lastCategory = page.locator('#categories button[data-category]').last();
    await lastCategory.click();
    await expect(lastCategory).toHaveAttribute('aria-pressed', 'true');
    await expect(rowRemove(page)).toBeVisible();
    await page.locator('#categories').evaluate(element => {
      element.scrollLeft = element.scrollWidth;
    });
    const maxScrollLeft = await page.locator('#categories').evaluate(element => element.scrollLeft);
    expect(maxScrollLeft).toBeGreaterThan(0);

    await rowRemove(page).click();
    await expect(rowRemove(page)).toBeHidden();
    expect(await page.locator('#categories').evaluate(element => element.scrollLeft)).toBe(maxScrollLeft);
  });

  test('phone chip appears under the header and × restores all places', {tag: ['@phone', '@phone-only']}, async ({page}) => {
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    await ready(page);
    await openMenu(page);
    await shopsButton(page).click();
    await expect(page.locator('.result')).toHaveCount(3);
    await expect(mapChip(page)).toBeHidden();
    await closeMenu(page);

    await expect(mapChip(page)).toBeVisible();
    const bar = await page.locator('.search-bar').boundingBox();
    const chip = await mapChip(page).boundingBox();
    expect(chip.x).toBe(bar.x);
    expect(chip.y).toBe(bar.y + bar.height + 8);
    expect(chip.height).toBe(40);
    expect(await mapChip(page).evaluate(element => getComputedStyle(element).borderRadius)).toBe('20px');
    await expect(page.locator('#active-category-chip-label')).toHaveText('Shops');
    await expect(chipRemove(page)).toHaveAttribute('aria-label', 'Remove category Shops');
    expect(await page.locator('#active-category-chip-label').evaluate(element => element.tagName)).toBe('BUTTON');
    expect(await chipRemove(page).evaluate(element => element.tagName)).toBe('BUTTON');
    const labelBox = await page.locator('#active-category-chip-label').boundingBox();
    expect(labelBox.width).toBeGreaterThanOrEqual(40);
    expect(labelBox.height).toBeGreaterThanOrEqual(40);
    const removeBox = await chipRemove(page).boundingBox();
    expect(removeBox.width).toBeGreaterThanOrEqual(40);
    expect(removeBox.height).toBeGreaterThanOrEqual(40);

    await chipRemove(page).click();
    await expect(mapChip(page)).toBeHidden();
    await openMenu(page);
    await expect(allButton(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.result')).toHaveCount(6);
  });





});

test.describe('Flip top-row chips', () => {
  // The fixture must reach the page rather than a service-worker cache from the real build.
  test.use({serviceWorkers: 'block'});
  test.beforeEach(async ({page}) => {
    // Keep startup's update handle without a registration the blocked worker cannot provide.
    await page.addInitScript(() => {
      Object.defineProperty(navigator.serviceWorker, 'register', {
        configurable: true,
        value: async () => ({update: async () => {}})
      });
    });
  });

  const categoryChip = page => page.locator('#active-category-chip');
  const queryChip = page => page.locator('#query-chip');
  const categoryRemove = page => page.locator('#active-category-chip-remove');
  const queryRemove = page => page.locator('#query-chip-remove');

  const chooseShops = async page => {
    const shops = page.locator('#categories button[data-category="shops"]');
    if ((await shops.getAttribute('aria-pressed')) !== 'true') await shops.click();
    await expect(shops).toHaveAttribute('aria-pressed', 'true');
  };
  // A closed dock hides the marker layer but keeps the highlight source in step with the active filters.
  const ringCount = page =>
    page.evaluate(
      () => window.kompasDebug.map.queryRenderedFeatures({layers: ['search-place-rings']}).length
    );


  test('each × clears only its own filter and refreshes the result highlights', {tag: '@phone'}, async ({page}) => {
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
    for (const {viewport} of FLIP_VIEWPORTS) {
      await atViewport(page, viewport, async () => {
        await ready(page);
        await page.evaluate(() => window.kompasDebug.map.jumpTo({center: [19.27, 42.44], zoom: 12}));
        await openMenu(page);
        await chooseShops(page);
        await page.locator('#search').fill('Nearby place 0');
        await expect(page.locator('#results .result')).toHaveCount(1);
        await expect.poll(() => ringCount(page)).toBe(1);
        await closeMenu(page);

        await queryRemove(page).click();
        await expect(queryChip(page)).toBeHidden();
        await expect(categoryChip(page)).toBeVisible();
        await expect(page.locator('#search')).toHaveValue('');
        await openMenu(page);
        await expect(page.locator('#categories button[data-category="shops"]')).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator('#results .result')).toHaveCount(3);
        await expect.poll(() => ringCount(page)).toBe(3);

        await page.locator('#search').fill('Nearby place 2');
        await expect(page.locator('#results .result')).toHaveCount(1);
        await closeMenu(page);
        await expect(queryChip(page)).toBeVisible();
        await categoryRemove(page).click();
        await expect(categoryChip(page)).toBeHidden();
        await expect(queryChip(page)).toBeVisible();
        await expect(page.locator('#search')).toHaveValue('Nearby place 2');
        await openMenu(page);
        await expect(page.locator('#categories button[data-category=""]')).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator('#results .result')).toHaveCount(1);
        await expect.poll(() => ringCount(page)).toBe(1);
        await closeMenu(page);
        await queryRemove(page).click();
        await expect(queryChip(page)).toBeHidden();
        await expect(page.locator('#search')).toHaveValue('');
        await expect.poll(() => ringCount(page)).toBe(0);
      });
    }
  });

});










// ---------------------------------------------------------------------------
// Fixed scale bar under cards, search and dock (issue #280)
// ---------------------------------------------------------------------------

const MAP_CORNER_SELECTORS = {
  scale: '.maplibregl-ctrl-scale',
  credit: '.osm-credit-line'
};

const mapCornerBoxes = page => readBoxes(page, MAP_CORNER_SELECTORS);

// elementFromPoint reports which surface a person would actually touch at each control's centre.
const mapCornerHits = page =>
  page.evaluate(selectors => {
    const hit = selector => {
      const control = document.querySelector(selector);
      const {x, y, width, height} = control.getBoundingClientRect();
      const element = document.elementFromPoint(x + width / 2, y + height / 2);
      return {
        isControl: !!element?.closest('.maplibregl-ctrl-bottom-left'),
        isCard: !!element?.closest('#place-card'),
        isDock: !!element?.closest('.sidebar')
      };
    };
    return {scale: hit(selectors.scale), credit: hit(selectors.credit)};
  }, MAP_CORNER_SELECTORS);

const expectSameMapCornerBoxes = (boxes, reference, state) => {
  for (const name of Object.keys(MAP_CORNER_SELECTORS)) {
    for (const side of ['x', 'y', 'width', 'height'])
      expect(Math.abs(boxes[name][side] - reference[name][side]), `${name} ${state} ${side}`).toBeLessThanOrEqual(
        SCALE_BOX_TOLERANCE_PIXELS
      );
  }
};

const expectMapControlsInCorner = (page, boxes) => {
  for (const [name, box] of Object.entries(boxes)) {
    expect(box.x, name).toBeLessThanOrEqual(SCALE_CORNER_LIMIT_PIXELS);
    expect(page.viewportSize().height - (box.y + box.height), name).toBeLessThanOrEqual(
      SCALE_CORNER_LIMIT_PIXELS
    );
  }
};

const expectMapCornerHits = (hits, expected) => {
  for (const [name, expectedType] of Object.entries(expected)) {
    for (const type of ['isControl', 'isCard', 'isDock'])
      expect(hits[name][type], `${name} ${type}`).toBe(type === expectedType);
  }
};

async function expectCreditBelowScaleBar(page) {
  const boxes = await mapCornerBoxes(page);
  expectMapControlsInCorner(page, boxes);
  expect(boxes.credit.y, 'credit below scale').toBeGreaterThanOrEqual(boxes.scale.y + boxes.scale.height - 2);
  expect(boxes.credit.y, 'credit below scale').toBeLessThanOrEqual(boxes.scale.y + boxes.scale.height + 2);
  expect(Math.abs(boxes.credit.x - boxes.scale.x), 'credit left edge').toBeLessThanOrEqual(2);

  const creditHit = await page.evaluate(() => {
    const credit = document.querySelector('.osm-credit-line');
    const {x, y, width, height} = credit.getBoundingClientRect();
    const element = document.elementFromPoint(x + width / 2, y + height / 2);
    return element?.tagName === 'A' ? element.getAttribute('href') : null;
  });
  expect(creditHit).toBe('https://www.openstreetmap.org/copyright');
}

test.describe('map controls across covering panels', () => {
  // A viewport change reloads the app; without this the service worker can serve real places over the fixture.
  test.use({serviceWorkers: 'block'});
  test.beforeEach(async ({page}) => {
    // Keep startup's update handle without a registration the blocked worker cannot provide.
    await page.addInitScript(() => {
      Object.defineProperty(navigator.serviceWorker, 'register', {
        configurable: true,
        value: async () => ({update: async () => {}})
      });
    });
  });

  // A single journey covers the states that can cover the map corner. The project viewport is irrelevant: this test sets
  // each layout viewport in turn, so it runs once in the mobile project and carries @phone.
  test('map controls stay in the bottom-left across covering panels', {tag: ['@mobile-only', '@phone']}, async ({page}) => {
    await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));

    async function initialCornerState() {
      await ready(page);
      await settled(page);
      // A fixed camera keeps the scale's text and width out of the comparison; only placement may change.
      await page.evaluate(() => window.kompasDebug.map.jumpTo({center: [19.26, 42.44], zoom: 16}));
      await mapIdle(page);
      await assertMapFillsViewport(page);
      await assertScaleBarInBottomLeft(page);
      await assertNoOverlapAtScaleBar(page);
      await expectCreditBelowScaleBar(page);
      return mapCornerBoxes(page);
    }

    await atViewport(page, {width: 1280, height: 800}, async () => {
      const initial = await initialCornerState();
      expectMapCornerHits(await mapCornerHits(page), {scale: 'isControl', credit: 'isControl'});

      await openMenu(page);
      await page.locator('#dock-main .result', {hasText: 'Nearby place 0'}).click();
      await expect(page.locator('#place-card')).toBeVisible();
      await settled(page);
      expectSameMapCornerBoxes(await mapCornerBoxes(page), initial, 'card beside the open dock');
      expectMapCornerHits(await mapCornerHits(page), {scale: 'isDock', credit: 'isDock'});

      await closeMenu(page);
      await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');
      expectSameMapCornerBoxes(await mapCornerBoxes(page), initial, 'floating card');
      expectMapCornerHits(await mapCornerHits(page), {scale: 'isControl', credit: 'isControl'});

      await page.locator('#search').focus();
      await expect(page.locator('#desktop-search-panel')).toBeVisible();
      await settled(page);
      expectSameMapCornerBoxes(await mapCornerBoxes(page), initial, 'card beside the joined search panel');
      expectMapCornerHits(await mapCornerHits(page), {scale: 'isControl', credit: 'isControl'});

      await closeCard(page);
      await expect(page.locator('#place-card')).toBeHidden();
      expectSameMapCornerBoxes(await mapCornerBoxes(page), initial, 'joined search panel without a card');
      expectMapCornerHits(await mapCornerHits(page), {scale: 'isControl', credit: 'isControl'});
    });

    await atViewport(page, {width: 412, height: 840}, async () => {
      const initial = await initialCornerState();
      expectMapCornerHits(await mapCornerHits(page), {scale: 'isControl', credit: 'isControl'});

      await openMenu(page);
      expectSameMapCornerBoxes(await mapCornerBoxes(page), initial, 'open phone dock');
      expectMapCornerHits(await mapCornerHits(page), {scale: 'isDock', credit: 'isDock'});
      await closeMenu(page);

      await page.locator('#search').click();
      await page.locator('.result', {hasText: 'Nearby place 0'}).click();
      await expect(page.locator('#place-card')).toHaveAttribute('data-state', 'peek');
      await settled(page);
      expectSameMapCornerBoxes(await mapCornerBoxes(page), initial, 'Peek card');
      // The peek card stops above the screen edge, leaving the credit below it on top of the map.
      expectMapCornerHits(await mapCornerHits(page), {scale: 'isCard', credit: 'isControl'});

      await page.locator('#card-handle').click();
      await expect(page.locator('#place-card')).toHaveAttribute('data-state', 'full');
      expectSameMapCornerBoxes(await mapCornerBoxes(page), initial, 'Full card');
      expectMapCornerHits(await mapCornerHits(page), {scale: 'isCard', credit: 'isControl'});

      // The card follows the keyboard, but the scale bar stays at the bottom of the map.
      await simulateKeyboard(page, 600);
      expectSameMapCornerBoxes(await mapCornerBoxes(page), initial, 'Full card with keyboard');
      await simulateKeyboard(page, 840);
      await closeCard(page);
    });

    await atViewport(page, {width: 340, height: 250}, async () => {
      const initial = await initialCornerState();
      expectMapCornerHits(await mapCornerHits(page), {scale: 'isControl', credit: 'isControl'});

      await openMenu(page);
      await expect(page.locator('body')).toHaveAttribute('data-view', 'dock');
      expectSameMapCornerBoxes(await mapCornerBoxes(page), initial, 'Flip dock list');
      expectMapCornerHits(await mapCornerHits(page), {scale: 'isDock', credit: 'isDock'});

      await page.locator('#menu-toggle').click();
      await expect(page.locator('#dock-main #results')).toBeHidden();
      expectSameMapCornerBoxes(await mapCornerBoxes(page), initial, 'Flip dock modes');
      expectMapCornerHits(await mapCornerHits(page), {scale: 'isDock', credit: 'isDock'});
    });
  });
});

// Flip card: the cover screen keeps two steps, with buttons and pulls reaching the same states.
// Both cover-screen sizes take the same code path, so one representative size is enough per journey.
const REPRESENTATIVE_FLIP_CASES = FLIP_VIEWPORTS.slice(0, 1);
for (const {name, viewport} of REPRESENTATIVE_FLIP_CASES) {
  test(`Flip ignores a downward pull while Fullscreen content is scrolled at ${name}`, {
    tag: '@phone'
  }, async ({page}) => {
    const tall = structuredClone(nearbyPlaces);
    tall.features[0].properties.opening_hours = Array.from({length: 40}, () => 'Mo-Fr 08:00-17:00').join('; ');
    await page.route('**/data/places.geojson', (route) => route.fulfill({json: tall}));
    await withFlipViewport(page, async () => {
      await ready(page);
      const touch = await page.context().newCDPSession(page);
      const card = page.locator('#place-card');
      await tapRenderedPlace(page, tall.features[0].geometry.coordinates, 'nearby/0');
      await page.locator('#card-handle').click();
      await cardSettled(page, 'fullscreen');
      expect(
        await card.evaluate(element => {
          element.scrollTop = 80;
          return element.scrollTop;
        })
      ).toBeGreaterThan(0);

      // Keep the pull shorter than the scroll range: the details scroll first and the card stays put.
      await shortCardPull(page, touch, 40, {fromHeader: false});
      await expect(card).toHaveAttribute('data-state', 'fullscreen');
      await expectToHold(async () => expect(card).toHaveAttribute('data-state', 'fullscreen'), 200);
      expect(await card.evaluate(element => element.scrollTop)).toBeLessThan(80);

      await card.evaluate(element => {
        element.scrollTop = 0;
      });
      await swipeCard(page, touch, 120);
      await cardSettled(page, 'peek');
    }, viewport);
  });
}

test('Flip Peek closes on a downward pull', {tag: '@phone'}, async ({page}) => {
  await page.route('**/data/places.geojson', (route) => route.fulfill({json: nearbyPlaces}));
  await withFlipViewport(page, async () => {
    await ready(page);
    const touch = await page.context().newCDPSession(page);
    await tapRenderedPlace(page, nearbyPlaces.features[0].geometry.coordinates, 'nearby/0');
    const card = page.locator('#place-card');
    const menu = page.locator('#menu-toggle');
    await expect(card).toHaveAttribute('data-state', 'peek');

    await swipeCard(page, touch, 140);
    await expect(card).toBeHidden();
    await expect(menu).toHaveAttribute('aria-label', 'Open menu');
    await expect.poll(() => page.evaluate(() => window.kompasDebug.selected)).toBeNull();
  });
});

test('Flip Escape and the screen-reader close follow the Icon Button step-back path', {
  tag: '@phone'
}, async ({page}) => {
  await page.route('**/data/places.geojson', (route) => route.fulfill({json: nearbyPlaces}));
  await withFlipViewport(page, async () => {
    await ready(page);
    await openFlipDock(page);
    const order = await page.locator('.result strong').allTextContents();
    const row = page.locator('.result', {hasText: 'Nearby place 0'});
    const card = page.locator('#place-card');
    await row.click();
    await expect(card).toHaveAttribute('data-state', 'peek');

    await page.locator('#card-handle').click();
    await expect(card).toHaveAttribute('data-state', 'fullscreen');
    await page.keyboard.press('Escape');
    await expect(card).toHaveAttribute('data-state', 'peek');
    await expect(page.locator('#dock-content')).toBeHidden();

    await closeCard(page);
    await expect(card).toBeHidden();
    await expect(page.locator('#dock-content')).toBeVisible();
    await expect(page.locator('body')).toHaveAttribute('data-view', 'dock');
    await expect(page.locator('#search')).toHaveValue('Nearby');
    expect(await page.locator('.result strong').allTextContents()).toEqual(order);
    await expect(row).toBeFocused();
  });
});


test('Flip Back from Fullscreen restores the Icon Button after a card control takes focus', {
  tag: '@phone'
}, async ({page}) => {
  await page.route('**/data/places.geojson', (route) => route.fulfill({json: nearbyPlaces}));
  await withFlipViewport(page, async () => {
    await ready(page);
    await tapRenderedPlace(page, nearbyPlaces.features[0].geometry.coordinates, 'nearby/0');
    const card = page.locator('#place-card');
    const menu = page.locator('#menu-toggle');
    await expect(card).toHaveAttribute('data-state', 'peek');

    await page.locator('#card-handle').click();
    await expect(card).toHaveAttribute('data-state', 'fullscreen');
    await page.locator('#point-from').focus();
    await expect(page.locator('#point-from')).toBeFocused();

    await page.goBack();
    await expect(card).toHaveAttribute('data-state', 'peek');
    await expect(menu).toBeFocused();

    await page.goBack();
    await expect(card).toBeHidden();
    await expect(menu).toHaveAttribute('aria-label', 'Open menu');
  });
});



async function openFlipDock(page) {
  await page.locator('#menu-toggle').click();
  await expect(page.locator('body')).toHaveAttribute('data-view', 'dock');
  await page.locator('#search').fill('Nearby');
  await page.locator('#categories').getByRole('button', {name: 'Shops', exact: true}).click();
  await expect(page.locator('#dock-content .result')).toHaveCount(3);
}

// ---------------------------------------------------------------------------
// Full-app anchors and wiring kept beside the colocated interface tests (issue #583).
// The harness proves the component behaviour; these cases prove the real app's map and callbacks.
// ---------------------------------------------------------------------------

test('full app selection wiring keeps map taps, rows, endpoints, filters and Escape connected', {tag: '@desktop'}, async ({
  page
}) => {
  await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
  await ready(page);

  // app.js passes the running map and directory into selectTappedFeature through installMapTaps.
  await tapMapCenter(page, [20.8, 43.7]);
  await expect(page.locator('#place-category')).toHaveText('Map point');

  // app.js turns that selected point into a route endpoint through setRouteEndpoint.
  await page.locator('#point-from').click();
  const [fromLongitude, fromLatitude] = await page.evaluate(
    () => window.kompasDebug.endpoints.from.coordinates
  );
  expect(fromLongitude).toBeCloseTo(20.8, 6);
  expect(fromLatitude).toBeCloseTo(43.7, 6);

  // app.js gives every result row showSearchResult as its activation callback.
  await openMenu(page);
  const row = page.locator('#dock-main .result', {hasText: 'Nearby place 0'});
  await row.click();
  await expect(page.locator('#place-name')).toHaveText('Nearby place 0');
  expect(await page.evaluate(() => window.kompasDebug.selected)).toBe('nearby/0');

  // app.js's Escape dispatcher closes the selection, not just the card's markup.
  await page.keyboard.press('Escape');
  await expect(page.locator('#place-card')).toBeHidden();
  expect(await page.evaluate(() => window.kompasDebug.selected)).toBeNull();

  // app.js's filter path calls onFilterChanged, which closes a no-longer-matching selection.
  await row.click();
  await expect(page.locator('#place-card')).toBeVisible();
  await page.locator('#categories').getByRole('button', {name: 'Eat & drink', exact: true}).click();
  await expect(page.locator('#place-card')).toBeHidden();

  // app.js's interface onChange calls clearRequestedPlace once the dock closes.
  await closeMenu(page);
  await expect
    .poll(() => page.evaluate(() => window.kompasDebug.map.getSource('requested-place')._data.features.length))
    .toBe(0);
});

// Old cases 587 and the map/camera halves of 337, 484 and 2070: only the real map can prove the framed point and the
// bottom-left controls stay clear while the joined panel and floating card cover the rest of the viewport.
test('full app keeps the selected point and bottom-left controls clear of the joined panel and card', {
  tag: '@desktop'
}, async ({page}) => {
  await page.setViewportSize({width: 1280, height: 800});
  await page.route('**/data/places.geojson', route => route.fulfill({json: fixture}));
  await ready(page);
  await page.locator('#search').fill('Mimoza');
  await expect(page.locator('.result')).toHaveCount(1);
  await page.locator('.result').first().click();
  await expect(page.locator('#place-card')).toBeVisible();
  await settled(page);
  const boxes = await readBoxes(page, {
    panel: '#desktop-search-panel',
    sidebar: '.sidebar',
    card: '#place-card',
    scale: '.maplibregl-ctrl-scale',
    credit: '.osm-credit-line'
  });
  for (const [name, value] of Object.entries(boxes)) expect(value, name).not.toBeNull();
  const {panel, sidebar, card, scale, credit} = boxes;
  expect(card.x).toBeCloseTo(140, 0);
  expect(sidebar.x + sidebar.width).toBeGreaterThan(card.x);
  expect(card.y + card.height).toBeCloseTo(780, 0);
  expect(panel.y + panel.height).toBeLessThan(card.y - 16);
  // The floating card sits over the map, but the real scale and credit stay touchable in the corner.
  for (const [name, control] of Object.entries({scale, credit})) {
    expect(control.x, name).toBeLessThanOrEqual(SCALE_CORNER_LIMIT_PIXELS);
    expect(800 - (control.y + control.height), name).toBeLessThanOrEqual(SCALE_CORNER_LIMIT_PIXELS);
  }
  expectMapCornerHits(await mapCornerHits(page), {scale: 'isControl', credit: 'isControl'});
  const place = fixture.features.find(feature => feature.properties.name === 'Mimoza');
  const point = await pointOnMap(page, place.geometry.coordinates);
  expect(point.x).toBeGreaterThan(panel.x + panel.width + 8);
  expect(point.y).toBeLessThan(card.y - 8);
});

// Old case 1136 plus app.js wiring: a typed search keeps its chosen place through refresh, then a closed result list
// closes that place, and the real category label and chip reach the strip.
test('full app search, result refresh and result close drive the real selection', {tag: '@desktop'}, async ({page}) => {
  await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
  await ready(page);
  await openMenu(page);
  const row = page.locator('.result', {hasText: 'Nearby place 0'});
  await row.click();
  const card = page.locator('#place-card');
  await expect(card).toBeVisible();
  await expect(page.locator('body')).toHaveAttribute('data-view', 'dock');
  await expect(row).toHaveAttribute('aria-current', 'true');

  // A new search closes the old place; changing the results of the current search does not.
  await page.locator('#search').fill('Nearby place 2');
  await expect(card).toBeHidden();
  await expect(page.locator('.result')).toHaveCount(1);
  await page.locator('.result').first().click();
  await expect(card).toBeVisible();
  await page.locator('#clear-search').click();
  await expect(page.locator('#search')).toHaveValue('');
  await expect(card).toBeVisible();

  // Closing an already-refreshed result list closes the selection too.
  await page.locator('#clear-search').click();
  await expect(card).toBeHidden();
  await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');

  await openMenu(page);
  await page.locator('#categories').getByRole('button', {name: 'Eat & drink', exact: true}).click();
  await expect(page.locator('#results .result')).toHaveCount(3);
  await closeMenu(page);
  await expect(page.locator('#active-category-chip-label')).toHaveText('Eat & drink');
  await expect(page.locator('#active-category-chip-remove')).toHaveAttribute('aria-label', 'Remove category Eat & drink');
  await openMenu(page);
  await page.locator('#search').fill('Nearby place 1');
  await page.locator('.result', {hasText: 'Nearby place 1'}).click();
  await expect(page.locator('#place-card')).toBeVisible();
  await closeMenu(page);
  await closeCard(page);
  await expect(page.locator('#place-card')).toBeHidden();
  // Desktop hides the floating chip with CSS; dispatch its click to exercise the real callback wiring.
  await page.locator('#active-category-chip-remove').dispatchEvent('click');
  await expect(page.locator('#active-category-chip')).toBeHidden();
  await expect(page.locator('#categories button[data-category=""]')).toHaveAttribute('aria-pressed', 'true');
});

// Old case 2907's card-close return through the real dock, plus the Back/swipe-away callback that a harness cannot
// exercise: closing a Flip list card restores the originating row, and history closes a card from the map.
test('full app card dismissal and Flip card return keep the real dock wiring', {tag: '@phone'}, async ({page}) => {
  await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
  await withFlipViewport(page, async () => {
    await ready(page);
    await openMenu(page);
    await page.locator('#search').fill('Nearby');
    const row = page.locator('#dock-content .result', {hasText: 'Nearby place 0'});
    await row.click();
    const card = page.locator('#place-card');
    await cardSettled(page, 'peek');
    // Closing a card opened from the Flip list returns to the same list.
    await page.locator('#menu-toggle').click();
    await expect(page.locator('body')).toHaveAttribute('data-view', 'dock');
    await expect(page.locator('#dock-content')).toBeVisible();
    await expect(row).toBeFocused();
    expect(await page.evaluate(() => window.kompasDebug.selected)).toBeNull();
    await row.click();
    await cardSettled(page, 'peek');
    // Browser Back is the real card-swipe-away history path.
    await page.goBack();
    await expect(card).toBeHidden();
  });
});

// Old case 1592: MapLibre owns scroll zoom, so only the running map can prove the wheel event reaches a moving camera.
test('full app keeps touchpad zoom and the wheel source event on the real map', async ({page}) => {
  await ready(page);
  const startZoom = await page.evaluate(() => window.kompasDebug.map.getZoom());
  await page.evaluate(() => {
    window.wheelMoveStarts = [];
    window.kompasDebug.map.on('movestart', event => window.wheelMoveStarts.push(event.originalEvent?.type ?? null));
  });
  await swipeTouchpad(page, {events: 10, deltaY: -10.5, gapMilliseconds: 7});
  await expect
    .poll(async () => (await page.evaluate(() => window.kompasDebug.map.getZoom())) - startZoom)
    .toBeGreaterThan(0.1);
  expect(await page.evaluate(() => window.wheelMoveStarts)).toContain('wheel');
});

// Old case 1646: the modes footer's attribution comes from app.js and the map, not from the interface harness.
test('full app Flip modes footer carries the real OSM attribution', {tag: '@phone'}, async ({page}) => {
  await withFlipViewport(page, async () => {
    await ready(page);
    await expect(page.locator('.maplibregl-ctrl-attrib')).toHaveCount(0);
    await page.locator('#menu-toggle').click();
    await page.locator('#menu-toggle').click();
    const attribution = page.locator('#map-attribution');
    await expect(attribution).toBeVisible();
    await expect(attribution.locator('a[href="https://www.openstreetmap.org/copyright"]')).toBeVisible();
  });
});

// Old cases 1841 and 4648: map-core owns zoom controls, drag-pan and double-click zoom, so they stay full-app cases.
test('full app phone controls and map gestures stay tied to selection', {tag: ['@mobile-only', '@phone']}, async ({page}) => {
  await ready(page);
  await expect(page.locator('.maplibregl-ctrl-zoom-in')).toBeHidden();
  await expect(page.locator('.maplibregl-ctrl-zoom-out')).toBeHidden();
  await expect(page.locator('#position-action')).toBeVisible();
  await page.evaluate(() => window.kompasDebug.map.jumpTo({center: [20.8, 43.7], zoom: 14}));
  await mapIdle(page);
  const center = await page.evaluate(() => {
    const bounds = window.kompasDebug.map.getCanvas().getBoundingClientRect();
    return {x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2};
  });
  const zoom = await page.evaluate(() => window.kompasDebug.map.getZoom());
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  for (const offset of [10, 30, 60]) await page.mouse.move(center.x + offset, center.y + offset / 2);
  await page.mouse.up();
  await expectToHold(
    async () => expect(await page.locator('#place-card').isHidden()).toBe(true),
    TAP_ACTION_WINDOW_MILLISECONDS
  );
  await page.mouse.dblclick(center.x, center.y);
  await expect.poll(() => page.evaluate(() => window.kompasDebug.map.getZoom())).toBeGreaterThan(zoom + 0.2);
  await expectToHold(
    async () => expect(await page.locator('#place-card').isHidden()).toBe(true),
    TAP_ACTION_WINDOW_MILLISECONDS
  );
});

// Old case 4673: the pinch gesture is implemented in map-core and dispatched through real touch events.
test('full app two-finger pinch zooms without selecting a point', {tag: ['@phone', '@phone-only']}, async ({
  page,
  context
}) => {
  await ready(page);
  await page.evaluate(() => window.kompasDebug.map.jumpTo({center: [20.8, 43.7], zoom: 14}));
  await mapIdle(page);
  const center = await page.evaluate(() => {
    const bounds = window.kompasDebug.map.getCanvas().getBoundingClientRect();
    return {x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2};
  });
  const zoom = await page.evaluate(() => window.kompasDebug.map.getZoom());
  const touch = (cdp, type, points) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map(({x, y}, index) => ({x, y, id: index + 1}))
    });
  const cdp = await context.newCDPSession(page);
  await touch(cdp, 'touchStart', [
    {x: center.x - 25, y: center.y},
    {x: center.x + 25, y: center.y}
  ]);
  for (const distance of [45, 75, 100]) {
    await touch(cdp, 'touchMove', [
      {x: center.x - distance, y: center.y},
      {x: center.x + distance, y: center.y}
    ]);
    await page.waitForTimeout(TOUCH_DRAG_STEP_MILLISECONDS);
  }
  await touch(cdp, 'touchEnd', []);
  await expect.poll(() => page.evaluate(() => window.kompasDebug.map.getZoom())).toBeGreaterThan(zoom + 0.2);
  await expectToHold(
    async () => expect(await page.locator('#place-card').isHidden()).toBe(true),
    TAP_ACTION_WINDOW_MILLISECONDS
  );
});

// Old case 4818 and the bottom-left half of 587: the control corners and their hit targets belong to the running map.
test('full app map controls stay in the bottom-left under covering panels', {
  tag: ['@mobile-only', '@phone']
}, async ({page}) => {
  await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
  await ready(page);
  await settled(page);
  await page.evaluate(() => window.kompasDebug.map.jumpTo({center: [19.26, 42.44], zoom: 16}));
  await mapIdle(page);
  await assertMapFillsViewport(page);
  await assertScaleBarInBottomLeft(page);
  await assertNoOverlapAtScaleBar(page);
  await expectCreditBelowScaleBar(page);
  const initial = await mapCornerBoxes(page);

  await openMenu(page);
  expectSameMapCornerBoxes(await mapCornerBoxes(page), initial, 'open dock');
  expectMapCornerHits(await mapCornerHits(page), {scale: 'isDock', credit: 'isDock'});
  await page.locator('#dock-main .result', {hasText: 'Nearby place 0'}).click();
  await expect(page.locator('#place-card')).toBeVisible();
  await settled(page);
  expectSameMapCornerBoxes(await mapCornerBoxes(page), initial, 'card beside the dock');
  await closeMenu(page);
  // On a phone, closing the dock with a list card open keeps the search view and its card above the map.
  await expect(page.locator('body')).toHaveAttribute('data-view', 'search');
  expectSameMapCornerBoxes(await mapCornerBoxes(page), initial, 'card over the search view');
  expectMapCornerHits(await mapCornerHits(page), {scale: 'isControl', credit: 'isControl'});
  await closeCard(page);
  await expect(page.locator('#place-card')).toBeHidden();
  await closeMenu(page);
  await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');
  expectSameMapCornerBoxes(await mapCornerBoxes(page), initial, 'bare map');
});

// Old case 337's keyboard/camera half: the point must stay above the card once the real visual viewport settles.
test('full app phone search keeps the chosen point above the card after the keyboard settles', {
  tag: '@phone'
}, async ({page}) => {
  await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
  await page.setViewportSize({width: 412, height: 840});
  await ready(page);
  await page.locator('#search').click();
  await page.locator('.result', {hasText: 'Nearby place 0'}).click();
  await page.locator('#search').fill('Nearby place 0');
  await settled(page);
  await simulateKeyboard(page, 840);
  await expect
    .poll(async () => {
      const point = await pointOnMap(page, nearbyPlaces.features[0].geometry.coordinates);
      const card = await page.locator('#place-card').boundingBox();
      return point.y < card.y - 8;
    })
    .toBe(true);
});

// Old case 2155's production dispatcher: the harness mirrors this order, but only app.js can prove focus and state
// change together through the real card, query and dock.
test('full app Escape follows the card, results and dock dispatch order', {tag: '@desktop'}, async ({page}) => {
  await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
  await ready(page);
  await openMenu(page);
  await page.locator('#dock-main .result', {hasText: 'Nearby place 0'}).click();
  await expect(page.locator('#place-card')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#place-card')).toBeHidden();

  await page.locator('#search').fill('Nearby place');
  await page.keyboard.press('Escape');
  await expect(page.locator('#search')).toHaveValue('');
  await expect(page.locator('#search')).toBeFocused();
  await expect(page.locator('#results')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#results')).toBeHidden();

  await page.locator('#menu-toggle').click();
  await expect(page.locator('body')).toHaveAttribute('data-view', 'dock');
  await page.keyboard.press('Escape');
  await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');
  await expect(page.locator('#menu-toggle')).toBeFocused();
});

// Old phone strip case: app.js supplies the category and query text; the harness only checks its own label callback.
test('full app phone results strip names the active category and query', {tag: ['@phone', '@phone-only']}, async ({page}) => {
  await page.route('**/data/places.geojson', route => route.fulfill({json: nearbyPlaces}));
  await page.setViewportSize({width: 412, height: 840});
  await ready(page);
  await page.locator('#search').click();
  await page.locator('#categories').getByRole('button', {name: 'Eat & drink', exact: true}).click();
  await page.locator('#search').fill('Nearby place 1');
  await page.locator('.result', {hasText: 'Nearby place 1'}).click();
  await cardSettled(page, 'peek');
  await page.locator('#card-handle').click();
  await cardSettled(page, 'full');
  await expect(page.locator('#results-strip-label')).toHaveText('Eat & drink · “Nearby place 1”');
});
