import {test, expect} from '@playwright/test';
import {
  mapIdle,
  openMenu,
  routeTestPlaces,
  settled,
  stubRouting,
  tapRenderedPlace,
  withFlipViewport
} from './helpers.mjs';
import {stubRoadProvider} from './support/routing-harness.mjs';
import {nearbyPlaces} from './support/search-fixtures.mjs';

const renderedPlace = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      id: 'node/1',
      geometry: {type: 'Point', coordinates: [19.26, 42.44]},
      properties: {
        entityId: 'node/1',
        category: 'shops',
        kind: 'convenience',
        name: 'Test Shop',
        tags: {name: 'Test Shop', shop: 'convenience'}
      }
    }
  ]
};

test.beforeEach(async ({page}) => {
  await stubRouting(page);
  await page.goto('about:blank');
});

async function openApp(page, places = nearbyPlaces) {
  await routeTestPlaces(page, places);
  await page.goto('./');
  await expect(page).not.toHaveURL(/\/web\//);
  await page.waitForFunction(
    () => window.kompasDebug?.map?.isStyleLoaded() && window.kompasDebug.map.getLayer('search-place')
  );
  await expect(page.locator('#loading')).toBeHidden();
}

async function openSearchBubble(page) {
  await page.locator('#search').click();
  await expect(page.locator('body')).toHaveAttribute('data-view', 'search');
  await expect(page.locator('#search-bubble')).toBeVisible();
}

async function swipe(page, deltaY) {
  const touch = await page.context().newCDPSession(page);
  const box = await page.locator('#place-card').boundingBox();
  const screenX = box.x + box.width / 2;
  const screenY = box.y + 30;
  const base = Date.now() / 1000;
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{x: screenX, y: screenY, id: 1}],
    timestamp: base
  });
  for (let step = 1; step <= 5; step += 1) {
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{x: screenX, y: screenY + (deltaY * step) / 5, id: 1}],
      timestamp: base + step * 0.012
    });
  }
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
    timestamp: base + 0.08
  });
}

async function expectAtOpening(page) {
  await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');
  await expect(page.locator('#place-card')).toBeHidden();
  await expect(page.locator('#search-bubble')).toBeHidden();
  await expect(page.locator('#dock-content')).toBeHidden();
}

async function expectLeftApp(page) {
  await expect(page).toHaveURL('about:blank');
}

async function searchForPlace(page) {
  await expect(page.locator('#position-badge')).toHaveAttribute('data-state', 'live');
  await page.locator('#search').fill('Nearby place 1');
  await page.locator('.result', {hasText: 'Nearby place 1'}).click();
}

// The panels of a sideways phone leave only a part of the map free, so the test looks for a building in that part.
async function tapBuildingBetween(page, area) {
  await page.evaluate(() => window.kompasDebug.map.jumpTo({center: [19.26, 42.4385], zoom: 17, bearing: 0, pitch: 0}));
  await mapIdle(page);
  const point = await page.evaluate(({left, right, top, bottom}) => {
    const {map} = window.kompasDebug;
    const stepPixels = 20;
    for (let y = top; y <= bottom; y += stepPixels) {
      for (let x = left; x <= right; x += stepPixels) {
        const [topFeature] = map.queryRenderedFeatures([x, y]);
        if (topFeature?.layer.id.includes('building')) return {x, y};
      }
    }
    return null;
  }, area);
  expect(point).not.toBeNull();
  await page.mouse.click(point.x, point.y);
}

async function planRouteToPlace(page) {
  await stubRoadProvider(page);
  await page.locator('#point-to').click();
  await expect(page.getByRole('button', {name: 'Start', exact: true})).toBeEnabled();
}

async function tapEmptyMap(page) {
  await page.evaluate(
    () =>
      new Promise(resolve => {
        const map = window.kompasDebug.map;
        const original = map.queryRenderedFeatures.bind(map);
        map.queryRenderedFeatures = (geometry, options) => (options?.layers ? [] : original(geometry, options));
        const canvas = map.getCanvas();
        const bounds = canvas.getBoundingClientRect();
        const point = {x: bounds.width / 2, y: bounds.height / 2};
        map.fire('click', {point, lngLat: map.unproject(point), originalEvent: {target: canvas}});
        setTimeout(() => {
          map.queryRenderedFeatures = original;
          resolve();
        }, 700);
      })
  );
}

test('map-tap card: Back closes it, next Back leaves', {tag: ['@phone', '@phone-only']}, async ({page}) => {
  await openApp(page, renderedPlace);
  await tapRenderedPlace(page, [19.26, 42.44], 'node/1');
  await expect(page.locator('#place-card')).toBeVisible();
  await expect(page.locator('#place-card')).toHaveAttribute('data-state', 'full');

  await page.goBack();
  await expect(page.locator('#place-card')).toBeHidden();
  await expectAtOpening(page);

  await page.goBack();
  await expectLeftApp(page);
});

test('map-tap card then dock: Back closes the dock before the covered card', {tag: ['@phone', '@phone-only']}, async ({page}) => {
  await openApp(page, renderedPlace);
  await tapRenderedPlace(page, [19.26, 42.44], 'node/1');
  const card = page.locator('#place-card');
  await expect(card).toHaveAttribute('data-state', 'full');

  await openMenu(page);
  await expect(page.locator('body')).toHaveAttribute('data-view', 'dock');

  await page.goBack();
  await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('data-state', 'full');

  await page.goBack();
  await expectAtOpening(page);
});

test(
  'dock to result to Full: Back gives Peek, Back closes card, Back closes search, Back closes dock, Back leaves',
  {tag: ['@phone', '@phone-only']},
  async ({page}) => {
    await openApp(page);
    await openMenu(page);
    await expect(page.locator('body')).toHaveAttribute('data-view', 'dock');
    await page.locator('.result', {hasText: 'Nearby place 0'}).click();
    await expect(page.locator('#place-card')).toHaveAttribute('data-state', 'peek');
    await expect(page.locator('body')).toHaveAttribute('data-view', 'search');
    await page.locator('#place-card').evaluate(card =>
      Promise.allSettled(card.getAnimations().map(animation => animation.finished))
    );

    await swipe(page, -170);
    await expect(page.locator('#place-card')).toHaveAttribute('data-state', 'full');

    await page.goBack();
    await expect(page.locator('#place-card')).toHaveAttribute('data-state', 'peek');
    await page.goBack();
    await expect(page.locator('#place-card')).toBeHidden();
    await expect(page.locator('body')).toHaveAttribute('data-view', 'search');
    await page.goBack();
    await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');
    await page.goBack();
    await expectLeftApp(page);
  }
);

test('search → menu (dock) → menu (close) → Back leaves', {tag: ['@phone', '@phone-only']}, async ({page}) => {
  await openApp(page);
  await openSearchBubble(page);

  await page.locator('#menu-toggle').click();
  await expect(page.locator('body')).toHaveAttribute('data-view', 'dock');
  await page.locator('#menu-toggle').click();
  await expect(page.locator('body')).toHaveAttribute('data-view', 'closed');

  await page.goBack();
  await expectLeftApp(page);
});

test('Escape on phone card, then Back leaves', {tag: ['@phone', '@phone-only']}, async ({page}) => {
  await openApp(page, renderedPlace);
  await tapRenderedPlace(page, [19.26, 42.44], 'node/1');
  await expect(page.locator('#place-card')).toHaveAttribute('data-state', 'full');

  await page.keyboard.press('Escape');
  await expectAtOpening(page);
  await page.goBack();
  await expectLeftApp(page);
});

test('Escape on phone search, then Back leaves', {tag: ['@phone', '@phone-only']}, async ({page}) => {
  await openApp(page);
  await openSearchBubble(page);

  await page.keyboard.press('Escape');
  await expectAtOpening(page);
  await page.goBack();
  await expectLeftApp(page);
});

test('Escape on phone dock, then Back leaves', {tag: ['@phone', '@phone-only']}, async ({page}) => {
  await openApp(page);
  await openMenu(page);
  await expect(page.locator('body')).toHaveAttribute('data-view', 'dock');

  await page.keyboard.press('Escape');
  await expectAtOpening(page);
  await page.goBack();
  await expectLeftApp(page);
});

test('Flip modes → × close → Back leaves', {tag: ['@phone', '@phone-only']}, async ({page}) => {
  await withFlipViewport(page, async () => {
    await openApp(page);
    await page.locator('#menu-toggle').click();
    await expect(page.locator('body')).toHaveAttribute('data-view', 'dock');
    await expect.poll(() => page.evaluate(() => window.kompasDebug.flipDockScreen)).toBe('list');
    await page.locator('#menu-toggle').click();
    await expect.poll(() => page.evaluate(() => window.kompasDebug.flipDockScreen)).toBe('modes');

    await page.locator('#menu-toggle').click();
    await expectAtOpening(page);
    await page.goBack();
    await expectLeftApp(page);
  });
});

test('Search key (#261) then Back leaves', {tag: ['@phone', '@phone-only']}, async ({page}) => {
  await openApp(page);
  // A tap on a street would open its card half a second later, between the two Backs.
  await tapEmptyMap(page);
  await page.keyboard.press('/');
  await expect(page.locator('body')).toHaveAttribute('data-view', 'search');

  await page.goBack();
  await expectAtOpening(page);
  await page.goBack();
  await expectLeftApp(page);
});

test('reload at depth 2 then Back leaves within 1 press', {tag: ['@phone', '@phone-only']}, async ({page}) => {
  await openApp(page);
  await openSearchBubble(page);
  await page.locator('.result', {hasText: 'Nearby place 0'}).click();
  await expect(page.locator('#place-card')).toHaveAttribute('data-state', 'peek');

  await page.reload();
  await page.waitForFunction(
    () => window.kompasDebug?.map?.isStyleLoaded() && window.kompasDebug.map.getLayer('search-place')
  );
  await expect(page.locator('#loading')).toBeHidden();
  await expectAtOpening(page);

  await page.goBack();
  await expectLeftApp(page);
});

test('map-tap compaction (bubble → strip) then Back → bubble', {tag: ['@phone', '@phone-only']}, async ({page}) => {
  await openApp(page);
  await openSearchBubble(page);
  await tapEmptyMap(page);
  await expect(page.locator('#results-strip')).toBeVisible();
  await expect(page.locator('#search-bubble')).toBeHidden();

  await page.goBack();
  await expect(page.locator('#search-bubble')).toBeVisible();
  await expect(page.locator('#results-strip')).toBeHidden();
  await expect(page.locator('body')).toHaveAttribute('data-view', 'search');

  await page.goBack();
  await expectAtOpening(page);
  await page.goBack();
  await expectLeftApp(page);
});

test('a kept query and category: Back closes search, clears the query, clears the category, then leaves', {
  tag: ['@phone', '@phone-only']
}, async ({page}) => {
  await openApp(page);
  await openSearchBubble(page);
  await page.locator('#categories button[data-category="shops"]').click();
  await page.locator('#search').fill('Nearby');
  await page.locator('.result').first().waitFor();

  await page.goBack();
  await expectAtOpening(page);
  await expect(page.locator('#search')).toHaveValue('Nearby');
  await page.goBack();
  await expect(page.locator('#search')).toHaveValue('');
  await expect(page.locator('#active-category-chip')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#active-category-chip')).toBeHidden();
  await expectAtOpening(page);
  await page.goBack();
  await expectLeftApp(page);
});

test('a query and category cleared with their own × leave nothing for Back', {
  tag: ['@phone', '@phone-only']
}, async ({page}) => {
  await openApp(page);
  await openSearchBubble(page);
  await page.locator('#categories button[data-category="shops"]').click();
  await page.locator('#search').fill('Nearby');
  await page.locator('#clear-search').click();
  await page.locator('#clear-search').click();
  await expectAtOpening(page);
  await page.locator('#active-category-chip-remove').click();
  await expect(page.locator('#active-category-chip')).toBeHidden();
  await page.goBack();
  await expectLeftApp(page);
});

test.describe('with a position', {tag: ['@phone', '@phone-only']}, () => {
  test.use({permissions: ['geolocation'], geolocation: {longitude: 19.26, latitude: 42.44, accuracy: 5}});

  test('following is one step, whichever of its views is on, and a drag takes it away from the centred view', async ({
    page
  }) => {
    await openApp(page);
    const badge = page.locator('#position-badge');
    await expect(badge).toHaveAttribute('data-state', 'live');
    await page.locator('#position-action').click();
    await page.locator('#position-action').click();
    await expect(badge).toHaveAttribute('data-following', 'third-person');
    await page.mouse.move(200, 300);
    await page.mouse.down();
    await page.mouse.move(230, 340);
    await page.mouse.up();
    await expect(badge).toHaveAttribute('data-following', 'third-person');
    await page.goBack();
    await expect(badge).toHaveAttribute('data-following', 'none');
    await expect.poll(() => page.evaluate(() => window.kompasDebug.map.getPitch())).toBe(0);

    await page.locator('#position-action').click();
    await expect(badge).toHaveAttribute('data-following', 'centred');
    await page.mouse.move(200, 300);
    await page.mouse.down();
    await page.mouse.move(260, 380);
    await page.mouse.up();
    await expect(badge).toHaveAttribute('data-following', 'none');
    await expect.poll(() => page.evaluate(() => history.state.depth)).toBe(0);
    await page.goBack();
    await expectLeftApp(page);
  });

  test('navigation: Back returns to the plan, steps it down and closes it, clears the query, then leaves', async ({
    page
  }) => {
    await openApp(page);
    await searchForPlace(page);
    await page.locator('#card-handle').click();
    await planRouteToPlace(page);
    const routeCard = page.locator('#route-card');
    await expect(routeCard).toHaveAttribute('data-state', 'full');
    await page.getByRole('button', {name: 'Start', exact: true}).click();
    await expect(page.locator('#navigation')).toBeVisible();
    await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'third-person');

    await page.goBack();
    await expect(page.locator('#navigation')).toBeHidden();
    await expect(page.locator('#route-plan')).toBeVisible();
    await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'none');
    await page.goBack();
    await expect(routeCard).toBeHidden();
    await expect(page.locator('#search')).toHaveValue('Nearby place 1');
    await page.goBack();
    await expect(page.locator('#search')).toHaveValue('');
    await expectAtOpening(page);
    await page.goBack();
    await expectLeftApp(page);
  });

  test('a Fullscreen route card hides the map, so Back lowers it before it ends following', async ({page}) => {
    await openApp(page);
    await searchForPlace(page);
    await page.locator('#card-handle').click();
    await planRouteToPlace(page);
    const routeCard = page.locator('#route-card');
    const badge = page.locator('#position-badge');
    // Let the route camera finish moving, or an off-screen press only recentres the map instead of starting to follow.
    await settled(page);
    await page.locator('#position-action').click();
    await expect(badge).toHaveAttribute('data-following', 'centred');
    await page.locator('#route-card-handle').click();
    await expect(routeCard).toHaveAttribute('data-state', 'fullscreen');

    await page.goBack();
    await expect(routeCard).toHaveAttribute('data-state', 'full');
    await expect(badge).toHaveAttribute('data-following', 'centred');
    await page.goBack();
    await expect(badge).toHaveAttribute('data-following', 'none');
    await expect(routeCard).toHaveAttribute('data-state', 'full');
  });

  // A phone in a car holder is wide enough for the Desktop layout, but it still has the Back gesture.
  test.describe('on a phone turned sideways', () => {
    test.use({viewport: {width: 915, height: 412}});

    test('Back leaves navigation, the plan, the query and the results panel before the app', async ({page}) => {
      await openApp(page);
      await searchForPlace(page);
      await planRouteToPlace(page);
      await page.getByRole('button', {name: 'Start', exact: true}).click();
      await expect(page.locator('#navigation')).toBeVisible();

      await page.goBack();
      await expect(page.locator('#navigation')).toBeHidden();
      await expect(page.locator('#route-plan')).toBeVisible();
      await page.goBack();
      await expect(page.locator('#route-card')).toBeHidden();
      await expect(page.locator('#search')).toHaveValue('Nearby place 1');
      await page.goBack();
      await expect(page.locator('#search')).toHaveValue('');
      await expect(page.locator('#desktop-search-panel')).toHaveAttribute('data-state', 'open');
      await page.goBack();
      await expect(page.locator('#desktop-search-panel')).toHaveAttribute('data-state', 'empty');
      await page.goBack();
      await expectLeftApp(page);
    });

    test('Back closes search opened during navigation, and a card before the dock beside it', async ({page}) => {
      await openApp(page);
      await searchForPlace(page);
      await planRouteToPlace(page);
      await page.locator('#clear-search').click();
      await page.getByRole('button', {name: 'Start', exact: true}).click();
      await page.locator('#search').click();
      await expect(page.locator('#desktop-search-panel')).toHaveAttribute('data-state', 'open');
      // A building picked on the map goes on top, and search still closes before navigation ends.
      await tapBuildingBetween(page, {left: 420, right: 820, top: 30, bottom: 180});
      await expect(page.locator('#place-card')).toBeVisible();
      await page.goBack();
      await expect(page.locator('#place-card')).toBeHidden();
      await expect(page.locator('#desktop-search-panel')).toHaveAttribute('data-state', 'open');
      await page.goBack();
      await expect(page.locator('#desktop-search-panel')).toHaveAttribute('data-state', 'empty');
      await expect(page.locator('#navigation')).toBeVisible();

      await openMenu(page);
      await page.locator('.result').first().click();
      await expect(page.locator('#place-card')).toBeVisible();
      await page.goBack();
      await expect(page.locator('#place-card')).toBeHidden();
      await expect(page.locator('#dock-content')).toBeVisible();
      await page.goBack();
      await expect(page.locator('#dock-content')).toBeHidden();
      await expect(page.locator('#navigation')).toBeVisible();
    });

    test('Back closes a card picked on the map and ends following', async ({page}) => {
      await openApp(page, renderedPlace);
      await expect(page.locator('#position-badge')).toHaveAttribute('data-state', 'live');
      await page.locator('#position-action').click();
      await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'centred');
      await page.goBack();
      await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'none');

      await tapRenderedPlace(page, [19.26, 42.44], 'node/1');
      await expect(page.locator('#place-card')).toBeVisible();
      await page.goBack();
      await expect(page.locator('#place-card')).toBeHidden();
      await page.goBack();
      await expectLeftApp(page);
    });
  });
});
