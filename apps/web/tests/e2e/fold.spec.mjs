// @phone
import {expect, test} from '@playwright/test';
import {
  camera,
  closeCard,
  mapIdle,
  pinnedEntityById,
  ready,
  routePinnedCatalog,
  routeTestPlaces,
  stubRouting,
  tapRenderedPlace
} from './helpers.mjs';

const MOBILE_VIEWPORT = {width: 412, height: 840};
const FLIP_VIEWPORT = {width: 340, height: 250};

const foldPlaces = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      id: 'food/cafe-one',
      geometry: {type: 'Point', coordinates: [19.2601, 42.4401]},
      properties: {entityId: 'food/cafe-one', name: 'Cafe One', category: 'food', kind: 'cafe'}
    },
    {
      type: 'Feature',
      id: 'food/cafe-two',
      geometry: {type: 'Point', coordinates: [19.2602, 42.4402]},
      properties: {entityId: 'food/cafe-two', name: 'Cafe Two', category: 'food', kind: 'cafe'}
    },
    {
      type: 'Feature',
      id: 'shops/far-shop',
      geometry: {type: 'Point', coordinates: [19.29, 42.46]},
      properties: {entityId: 'shops/far-shop', name: 'Far Shop', category: 'shops', kind: 'shop'}
    },
    {
      type: 'Feature',
      geometry: {type: 'Point', coordinates: [19.2603, 42.4403]},
      properties: {entityId: 'shops/market', name: 'Market', category: 'shops', kind: 'shop'}
    }
  ]
};

async function openApp(page, viewport = MOBILE_VIEWPORT) {
  await stubRouting(page);
  await routeTestPlaces(page, foldPlaces);
  await page.setViewportSize(viewport);
  await ready(page);
}

async function openPinnedApp(page, viewport = MOBILE_VIEWPORT) {
  await stubRouting(page);
  await routePinnedCatalog(page);
  await page.setViewportSize(viewport);
  await ready(page);
}

async function switchViewport(page, viewport, device) {
  await mapIdle(page);
  const before = await camera(page);
  await page.setViewportSize(viewport);
  await expect(page.locator('body')).toHaveAttribute('data-device', device);
  await mapIdle(page);
  expect(await camera(page)).toEqual(before, 'the map camera survives the device switch');
}

async function expectDevice(page, device) {
  await expect(page.locator('body')).toHaveAttribute('data-device', device);
  await expect.poll(() => page.evaluate(() => window.kompasDebug.deviceClass)).toBe(device);
}

async function expectQueryAndCategoryValue(page, query = 'Cafe', category = 'food') {
  await expect(page.locator('#search')).toHaveValue(query);
  await expect(page.locator(`#categories button[data-category="${category}"]`)).toHaveAttribute(
    'aria-pressed',
    'true'
  );
}

async function expectResultHighlightsVisible(page) {
  await expect
    .poll(() => page.evaluate(() => window.kompasDebug.map.getLayoutProperty('search-result-places', 'visibility')))
    .toBe('visible');
}

async function renderedPlaceMarkerIds(page) {
  return page.evaluate(layers => {
    const map = window.kompasDebug.map;
    const entityIds = new Set();
    for (const feature of map.queryRenderedFeatures({layers})) {
      if (feature.properties.entityId) entityIds.add(feature.properties.entityId);
      try {
        for (const entityId of JSON.parse(feature.properties.activeIds ?? '[]')) entityIds.add(entityId);
      } catch {
        continue;
      }
    }
    return [...entityIds];
  }, await page.evaluate(() => window.kompasDebug.selectableLayers));
}

async function expectResultRings(page, markerKeys) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const features = window.kompasDebug.map.querySourceFeatures('search-place-highlights') ?? [];
        return [...new Set(features.map(feature => feature.properties.markerKey))].sort();
      })
    )
    .toEqual(markerKeys);
}

async function expectQueryAndCategory(page) {
  await expectQueryAndCategoryValue(page);
  await expectResultHighlightsVisible(page);
  await expect(page.locator('#results .result')).toHaveCount(2);
}

async function expectOpeningView(page) {
  await expectDevice(page, 'mobile');
  await expect(page.locator('#search')).toBeVisible();
  await expect(page.locator('#dock-content')).toBeHidden();
  await expect(page.locator('#categories')).toBeHidden();
}

async function expectFlipOpeningView(page) {
  await expectDevice(page, 'flip');
  await expect(page.locator('#search')).toBeHidden();
  await expect(page.locator('#dock-content')).toBeHidden();
  await expect(page.locator('#categories')).toBeHidden();
  await expect(page.locator('#menu-toggle')).toBeVisible();
  await expect(page.locator('#menu-toggle')).toHaveAttribute('aria-label', 'Open menu');
}

async function expectMobileDock(page) {
  await expectDevice(page, 'mobile');
  await expect(page.locator('body')).toHaveAttribute('data-view', 'dock');
  await expect(page.locator('#search')).toBeVisible();
  await expect(page.locator('#dock-content')).toBeVisible();
  await expect(page.locator('#categories')).toBeVisible();
  await expect(page.locator('#results')).toBeVisible();
  await expect(page.locator('.dock-footer')).toBeVisible();
  await expect(page.locator('#menu-toggle')).toHaveAttribute('aria-label', 'Close menu');
}

async function expectFlipList(page) {
  await expectDevice(page, 'flip');
  await expect(page.locator('body')).toHaveAttribute('data-view', 'dock');
  await expect(page.locator('#search')).toBeVisible();
  await expect(page.locator('#dock-content')).toBeVisible();
  await expect(page.locator('#categories')).toBeVisible();
  await expect(page.locator('#results')).toBeVisible();
  await expect(page.locator('.dock-footer')).toBeHidden();
  await expect(page.locator('#menu-toggle')).toHaveAttribute('aria-label', 'Show map modes');
  expect(await page.evaluate(() => window.kompasDebug.flipDockScreen)).toBe('list');
}

async function expectFlipModes(page) {
  await expectDevice(page, 'flip');
  await expect(page.locator('body')).toHaveAttribute('data-view', 'dock');
  await expect(page.locator('#search')).toBeVisible();
  await expect(page.locator('#dock-content')).toBeVisible();
  await expect(page.locator('#categories')).toBeVisible();
  await expect(page.locator('#results')).toBeHidden();
  await expect(page.locator('.dock-footer')).toBeVisible();
  await expect(page.locator('#menu-toggle')).toHaveAttribute('aria-label', 'Close menu');
  expect(await page.evaluate(() => window.kompasDebug.flipDockScreen)).toBe('modes');
}

async function expectCard(page, state, {name = 'Cafe One', entityId = 'food/cafe-one'} = {}) {
  await expect(page.locator('#place-card')).toBeVisible();
  await expect(page.locator('#place-card')).toHaveAttribute('data-state', state);
  await expect(page.locator('#place-name')).toHaveText(name);
  await expect.poll(() => page.evaluate(() => window.kompasDebug.selected)).toBe(entityId);
  await expect(page.locator('#dock-content')).toBeHidden();
  const device = await page.locator('body').getAttribute('data-device');
  const expectedMenuLabel =
    device === 'flip'
      ? state === 'fullscreen'
        ? 'Back to summary'
        : 'Close details'
      : 'Open menu';
  await expect(page.locator('#menu-toggle')).toHaveAttribute('aria-label', expectedMenuLabel);
  if (device === 'flip') {
    await expect(page.locator('#search')).toBeHidden();
    return;
  }
  if (state === 'fullscreen') {
    await expect(page.locator('.search-bar')).toBeHidden();
    await expect(page.locator('.position-control')).toBeHidden();
  }
}

async function expectMobileStandaloneChips(page, {category = 'food', label = 'Eat & drink', query = 'Cafe'} = {}) {
  await expectDevice(page, 'mobile');
  await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');
  await expect(page.locator('#active-category-chip')).toBeVisible();
  await expect(page.locator('#active-category-chip-label')).toHaveText(label);
  await expect(page.locator('#query-chip')).toBeHidden();
  await expectQueryAndCategoryValue(page, query, category);
}

async function expectMobileCategoryChipWithCard(page, label = 'Eat & drink') {
  await expect(page.locator('#active-category-chip')).toBeVisible();
  await expect(page.locator('#active-category-chip-label')).toHaveText(label);
  await expect(page.locator('#query-chip')).toBeHidden();
}

async function expectFlipChipsHiddenUnderCard(page) {
  await expect(page.locator('#active-category-chip')).toBeHidden();
  await expect(page.locator('#query-chip')).toBeHidden();
}

async function pullFlipCardUp(page) {
  const box = await page.locator('#place-card').boundingBox();
  const screenX = box.x + box.width / 2;
  const screenY = box.y + 24;
  const touch = await page.context().newCDPSession(page);
  const start = Date.now() / 1000;
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{x: screenX, y: screenY, id: 1}],
    timestamp: start
  });
  for (let step = 1; step <= 5; step++)
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{x: screenX, y: screenY - (120 * step) / 5, id: 1}],
      timestamp: start + step * 0.012
    });
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
    timestamp: start + 6 * 0.012
  });
  await touch.detach();
}

async function searchForCafe(page) {
  await page.locator('#search').fill('Cafe');
  await page.locator('#categories button[data-category="food"]').click();
  await expect(page.locator('#results .result')).toHaveCount(2);
  await expectQueryAndCategory(page);
}

async function openFirstResult(page) {
  await page.locator('#results .result[data-id="food/cafe-one"]').click();
  await expectCard(page, 'peek');
}

test.describe('Fold and unfold layout', () => {
  test('Mobile Peek folds to Flip Peek and unfolds back', {tag: '@phone'}, async ({page}) => {
    await openApp(page);
    await searchForCafe(page);
    await openFirstResult(page);

    await switchViewport(page, FLIP_VIEWPORT, 'flip');
    await expectCard(page, 'peek');
    await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');
    await expectQueryAndCategory(page);
    await switchViewport(page, MOBILE_VIEWPORT, 'mobile');
    await expectCard(page, 'peek');
    await expect(page.locator('body')).toHaveAttribute('data-view', 'search');
    await expect(page.locator('#search-bubble')).toBeVisible();
    await switchViewport(page, FLIP_VIEWPORT, 'flip');
    await expectCard(page, 'peek');
    await closeCard(page);
    await expect(page.locator('#place-card')).toBeHidden();
    await expectQueryAndCategory(page);
  });

  test('Mobile Full folds to Flip Peek and unfolds to Mobile Peek', {tag: '@phone'}, async ({page}) => {
    const MIMOZA = pinnedEntityById().get('node/308967902');
    await openPinnedApp(page);
    await page.locator('#search').fill('Mimoza');
    await page.locator('#categories button[data-category="shops"]').click();
    await expect(page.locator('#results .result')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expectMobileStandaloneChips(page, {category: 'shops', label: 'Shops', query: 'Mimoza'});
    await tapRenderedPlace(page, MIMOZA.iconPoint, MIMOZA.entityId);
    await expectCard(page, 'full', {name: MIMOZA.facts.name, entityId: MIMOZA.entityId});
    await expectMobileCategoryChipWithCard(page, 'Shops');
    await expect(page.locator('#search')).toHaveValue('Mimoza');
    await expectResultHighlightsVisible(page);

    await switchViewport(page, FLIP_VIEWPORT, 'flip');
    await expectCard(page, 'peek', {name: MIMOZA.facts.name, entityId: MIMOZA.entityId});
    await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');
    await expectFlipChipsHiddenUnderCard(page);
    await switchViewport(page, MOBILE_VIEWPORT, 'mobile');
    await expectCard(page, 'peek', {name: MIMOZA.facts.name, entityId: MIMOZA.entityId});
    await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');
    await expectMobileCategoryChipWithCard(page, 'Shops');
    await switchViewport(page, FLIP_VIEWPORT, 'flip');
    await expectCard(page, 'peek', {name: MIMOZA.facts.name, entityId: MIMOZA.entityId});
    await expectFlipChipsHiddenUnderCard(page);
  });

  test('Mobile Fullscreen folds to Flip Fullscreen and unfolds back', {tag: '@phone'}, async ({page}) => {
    await openApp(page);
    await searchForCafe(page);
    await openFirstResult(page);
    await page.locator('#card-handle').click();
    await page.locator('#card-handle').click();
    await expectCard(page, 'fullscreen');

    await switchViewport(page, FLIP_VIEWPORT, 'flip');
    await expectCard(page, 'fullscreen');
    await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');
    await expectQueryAndCategory(page);
    await switchViewport(page, MOBILE_VIEWPORT, 'mobile');
    await expectCard(page, 'fullscreen');
    await expect(page.locator('body')).toHaveAttribute('data-view', 'search');
    await switchViewport(page, FLIP_VIEWPORT, 'flip');
    await expectCard(page, 'fullscreen');
  });


  test('Flip Fullscreen unfolds to Mobile Fullscreen and folds back', {tag: '@phone'}, async ({page}) => {
    await openApp(page, FLIP_VIEWPORT);
    await page.locator('#menu-toggle').click();
    await openFirstResult(page);
    await page.locator('#card-handle').click();
    await expectCard(page, 'fullscreen');

    await switchViewport(page, MOBILE_VIEWPORT, 'mobile');
    await expectCard(page, 'fullscreen');
    await expect(page.locator('body')).toHaveAttribute('data-view', 'search');
    await switchViewport(page, FLIP_VIEWPORT, 'flip');
    await expectCard(page, 'fullscreen');
  });

  test('a pulled Flip Fullscreen card survives folding and unfolding', {tag: '@phone'}, async ({page}) => {
    await openApp(page, FLIP_VIEWPORT);
    await page.locator('#menu-toggle').click();
    await openFirstResult(page);

    await pullFlipCardUp(page);
    await expectCard(page, 'fullscreen');
    await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');
    await expect(page.locator('#menu-toggle')).toHaveAttribute('aria-label', 'Back to summary');
    await expect(page.locator('#active-category-chip')).toBeHidden();
    await expect(page.locator('#query-chip')).toBeHidden();
    await mapIdle(page);

    await switchViewport(page, MOBILE_VIEWPORT, 'mobile');
    await expectCard(page, 'fullscreen');
    await expect(page.locator('body')).toHaveAttribute('data-view', 'search');
    await switchViewport(page, FLIP_VIEWPORT, 'flip');
    await expectCard(page, 'fullscreen');
    await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');

    await switchViewport(page, MOBILE_VIEWPORT, 'mobile');
    await expectCard(page, 'fullscreen');
    await switchViewport(page, FLIP_VIEWPORT, 'flip');
    await expectCard(page, 'fullscreen');
  });

  test('Mobile dock over an open card folds to a Flip card that returns to the dock', {tag: '@phone'}, async ({
    page
  }) => {
    await openApp(page);
    await searchForCafe(page);
    await openFirstResult(page);
    await page.locator('#menu-toggle').click();
    await expect(page.locator('body')).toHaveAttribute('data-view', 'dock');
    await expect(page.locator('#dock-content')).toBeVisible();
    await expect(page.locator('#place-card')).toBeVisible();

    await switchViewport(page, FLIP_VIEWPORT, 'flip');
    await expectCard(page, 'peek');
    await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');
    await page.locator('#menu-toggle').click();
    await expect(page.locator('#place-card')).toBeHidden();
    await expectFlipList(page);
    await expectQueryAndCategory(page);
  });

  test('Back and the Icon Button share the folded Flip card step', {tag: '@phone'}, async ({page}) => {
    await openApp(page);
    await page.locator('#search').fill('Cafe One');
    await expect(page.locator('#results .result')).toHaveCount(1);
    await openFirstResult(page);
    await switchViewport(page, FLIP_VIEWPORT, 'flip');
    await expectCard(page, 'peek');

    await page.goBack();
    await expect(page.locator('#place-card')).toBeHidden();
    await expectFlipList(page);
    await expect(page.locator('#search')).toHaveValue('Cafe One');
    await expectResultHighlightsVisible(page);
    await switchViewport(page, MOBILE_VIEWPORT, 'mobile');
    await expectResultRings(page, ['food/cafe-one']);
    await switchViewport(page, FLIP_VIEWPORT, 'flip');
    // A narrowed query must not hide places outside the result rows once their zoom band is in view.
    await page.evaluate(() => window.kompasDebug.map.jumpTo({center: [19.2602, 42.4402], zoom: 17}));
    await mapIdle(page);
    await expect.poll(() => renderedPlaceMarkerIds(page)).toContain('food/cafe-two');

    await openFirstResult(page);
    await expectCard(page, 'peek');
    await page.locator('#menu-toggle').click();
    await expect(page.locator('#place-card')).toBeHidden();
    await expectFlipList(page);
  });

  test('a Flip card opened from the map unfolds and folds back with its step', {tag: '@phone'}, async ({page}) => {
    const MIMOZA = pinnedEntityById().get('node/308967902');
    await openPinnedApp(page, FLIP_VIEWPORT);
    await tapRenderedPlace(page, MIMOZA.iconPoint, MIMOZA.entityId);
    await expectCard(page, 'peek', {name: MIMOZA.facts.name, entityId: MIMOZA.entityId});
    await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');

    await switchViewport(page, MOBILE_VIEWPORT, 'mobile');
    await expectCard(page, 'peek', {name: MIMOZA.facts.name, entityId: MIMOZA.entityId});
    await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');
    await switchViewport(page, FLIP_VIEWPORT, 'flip');
    await expectCard(page, 'peek', {name: MIMOZA.facts.name, entityId: MIMOZA.entityId});
  });

  test('folding holds the camera but a later selection frames the new result', {tag: '@phone'}, async ({page}) => {
    await openApp(page);
    await searchForCafe(page);
    await switchViewport(page, FLIP_VIEWPORT, 'flip');
    await page.locator('#categories button[data-category="food"]').click();
    await page.locator('#search').fill('Far');
    await expect(page.locator('#results .result[data-id="shops/far-shop"]')).toBeVisible();
    const beforeSelection = await camera(page);

    await page.locator('#results .result[data-id="shops/far-shop"]').click();
    await mapIdle(page);
    expect(await camera(page)).not.toEqual(beforeSelection, 'a new selection resumes result framing');
    await expect(page.locator('#place-name')).toHaveText('Far Shop');
    await expect.poll(() => page.evaluate(() => window.kompasDebug.selected)).toBe('shops/far-shop');
  });
});

// Compact full-app replacements for the five removed fold cases (issue #583). The fold behavior
// needs the real media queries, CSS and map; the layout assertions themselves live next to the components.
test('opening view folds to Flip and back without changing the camera', {tag: '@phone'}, async ({page}) => {
  await openApp(page);
  await expectOpeningView(page);
  await switchViewport(page, FLIP_VIEWPORT, 'flip');
  await expectFlipOpeningView(page);
  await switchViewport(page, MOBILE_VIEWPORT, 'mobile');
  await expectOpeningView(page);
});

test('Mobile dock folds to the Flip list and back', {tag: '@phone'}, async ({page}) => {
  await openApp(page);
  await page.locator('#menu-toggle').click();
  await expectMobileDock(page);
  await switchViewport(page, FLIP_VIEWPORT, 'flip');
  await expectFlipList(page);
  await switchViewport(page, MOBILE_VIEWPORT, 'mobile');
  await expectMobileDock(page);
});

test('Flip modes menu unfolds to the Mobile dock and back to the list', {tag: '@phone'}, async ({page}) => {
  await openApp(page, FLIP_VIEWPORT);
  await expectFlipOpeningView(page);
  await page.locator('#menu-toggle').click();
  await page.locator('#menu-toggle').click();
  await expectFlipModes(page);
  await switchViewport(page, MOBILE_VIEWPORT, 'mobile');
  await expectMobileDock(page);
  await switchViewport(page, FLIP_VIEWPORT, 'flip');
  await expectFlipList(page);
});

test('a Flip Peek card unfolds to Mobile Peek and back', {tag: '@phone'}, async ({page}) => {
  await openApp(page, FLIP_VIEWPORT);
  await page.locator('#menu-toggle').click();
  await openFirstResult(page);
  const before = await camera(page);
  await page.setViewportSize(MOBILE_VIEWPORT);
  await expect(page.locator('body')).toHaveAttribute('data-device', 'mobile');
  await mapIdle(page);
  expect(await camera(page)).toEqual(before, 'viewport reframing stays held while a card is open');
  await expectCard(page, 'peek');
  await expect(page.locator('body')).toHaveAttribute('data-view', 'search');
  await page.setViewportSize(FLIP_VIEWPORT);
  await expect(page.locator('body')).toHaveAttribute('data-device', 'flip');
  await expectCard(page, 'peek');
});
