// Flip main-screen, clear-button and dock-screen behaviour. Search-key, Tab/focus, Escape and menu-key cases live in
// keyboard.browser.test.js; fold transitions live in fold.browser.test.js. The harness supplies Cafe 1..N rows, so row
// names and query filtering are never used as evidence here.
import {test, expect} from '@playwright/test';
import {
  interfaceSnapshot,
  openInterfaceHarness,
  openInterfaceRouteCard,
  setInterfaceCategory,
  setInterfaceViewport
} from '../../tests/e2e/support/interface-harness.mjs';

const FLIP_VIEWPORT = {width: 340, height: 250};
const MODES_VIEWPORTS = [
  {width: 374, height: 241},
  FLIP_VIEWPORT,
  {width: 340, height: 340}
];

const boxOf = locator =>
  locator.evaluate(element => {
    const {x, y, width, height} = element.getBoundingClientRect();
    return {x, y, width, height};
  });

async function openFlipInterface(page, baseURL, options = {}) {
  await openInterfaceHarness(page, baseURL, {resultCount: 8, ...options});
  await setInterfaceViewport(page, FLIP_VIEWPORT, 'flip');
  // app.js fills this footer node; the harness leaves it empty. Seed text so its geometry is testable.
  await page.locator('#map-attribution').evaluate(element => {
    element.textContent = 'Map data © OpenStreetMap contributors';
  });
}

// The list owns the dock area below the categories; a modes footer would shrink it.
async function expectFlipListOwnsDock(page, resultCount) {
  await expect(page.locator('.dock-footer')).toBeHidden();
  await expect(page.locator('#dock-main')).toBeVisible();
  await expect(page.locator('#results')).toBeVisible();
  await expect(page.locator('.result')).toHaveCount(resultCount);

  const list = await page.evaluate(() => {
    const results = document.getElementById('results');
    const bounds = results.getBoundingClientRect();
    const topmost = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
    return {
      bottom: bounds.bottom,
      viewportBottom: innerHeight,
      contentUncovered: results === topmost || results.contains(topmost)
    };
  });
  expect(list.contentUncovered, 'the result list is not covered by the modes footer').toBe(true);
  expect(list.bottom, 'the result list uses the bottom of the Flip viewport').toBeGreaterThanOrEqual(
    list.viewportBottom - 2
  );
}

test('Flip main screen leaves only a compact menu button @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  // Old cases 2301, 2314 and 2345. Case 2365's Search key is in keyboard.browser.test.js.
  await openFlipInterface(page, testInfo.project.use.baseURL);

  let snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('closed');
  expect(snapshot.device).toBe('flip');
  await expect(page.locator('#menu-toggle')).toBeVisible();
  await expect(page.locator('#search')).toBeHidden();
  await expect(page.locator('#categories')).toBeHidden();
  await expect(page.locator('.search-divider')).toBeHidden();
  await expect(page.locator('#clear-search')).toBeHidden();

  let bar = await boxOf(page.locator('.search-bar'));
  let menu = await boxOf(page.locator('#menu-toggle'));
  expect(bar.width).toBeLessThanOrEqual(menu.width + 16);

  // A query must not leave search chrome behind when the dock returns to the bare main screen.
  await page.locator('#menu-toggle').click();
  await page.locator('#search').fill('Cafe');
  await page.locator('#menu-toggle').click();
  await page.locator('#menu-toggle').click();

  snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('closed');
  expect(snapshot.searchValue).toBe('Cafe');
  await expect(page.locator('#menu-toggle')).toBeVisible();
  await expect(page.locator('#search')).toBeHidden();
  await expect(page.locator('.search-divider')).toBeHidden();
  await expect(page.locator('#clear-search')).toBeHidden();

  bar = await boxOf(page.locator('.search-bar'));
  menu = await boxOf(page.locator('#menu-toggle'));
  expect(bar.width).toBeLessThanOrEqual(menu.width + 16);
});

test('Flip clear button appears only for a query and never closes the dock @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  // Old case 2325. Clearing a Flip query stays in the dock; the desktop clear/close split is a different case.
  await openFlipInterface(page, testInfo.project.use.baseURL, {resultCount: 6});
  await page.locator('#menu-toggle').click();

  let snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('dock');
  expect(snapshot.state).toBe('open');
  expect(snapshot.clearVisible).toBe('false');
  await expect(page.locator('#clear-search')).toBeHidden();
  await expect(page.locator('#results')).toBeVisible();

  await page.locator('#search').fill('Cafe');
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.state).toBe('filled');
  expect(snapshot.searchValue).toBe('Cafe');
  expect(snapshot.clearVisible).toBe('true');
  await expect(page.locator('#clear-search')).toBeVisible();

  await page.locator('#clear-search').click();
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.searchValue).toBe('');
  expect(snapshot.state).toBe('open');
  expect(snapshot.clearVisible).toBe('false');
  expect(snapshot.view).toBe('dock');
  expect(snapshot.dockHidden).toBe(false);
  expect(snapshot.resultsHidden).toBe(false);
  expect(snapshot.callbacks.resultsClosed).toBe(0);
  await expect(page.locator('#clear-search')).toBeHidden();
  await expect(page.locator('#results')).toBeVisible();
});

test('Flip button cycles list, modes and closed, and a direct dock open shows the list @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  // Old cases 2773, 2856, 2879, 2907, 3088 and 3114. Escape and keyboard activation are in keyboard.browser.test.js.
  await openFlipInterface(page, testInfo.project.use.baseURL, {resultCount: 8});
  const menu = page.locator('#menu-toggle');

  let snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('closed');
  expect(snapshot.flipDockScreen).toBeNull();
  expect(snapshot.menuLabel).toBe('Open menu');
  expect(snapshot.menuIcon).toBe('#i-menu');
  await expect(menu).toHaveAttribute('aria-expanded', 'false');

  await menu.click();
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('dock');
  expect(snapshot.flipDockScreen).toBe('list');
  expect(snapshot.menuLabel).toBe('Show map modes');
  expect(snapshot.menuIcon).toBe('#i-modes');
  expect(snapshot.menuAriaExpanded).toBe('true');
  expect(snapshot.footerHidden).toBe(true);
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.result')).toHaveCount(8);
  await expect(page.locator('#categories')).toBeVisible();
  await expect(page.locator('.dock-footer')).toBeHidden();

  const visibleResults = await page.evaluate(() => {
    const categoriesBottom = document.getElementById('categories').getBoundingClientRect().bottom;
    return [...document.querySelectorAll('#results .result')].filter(result => {
      const box = result.getBoundingClientRect();
      return box.top >= categoriesBottom - 1 && box.bottom <= innerHeight;
    }).length;
  });
  expect(visibleResults).toBeGreaterThanOrEqual(3);

  await menu.click();
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('dock');
  expect(snapshot.flipDockScreen).toBe('modes');
  expect(snapshot.menuLabel).toBe('Close menu');
  expect(snapshot.menuIcon).toBe('#i-close');
  expect(snapshot.menuAriaExpanded).toBe('true');
  expect(snapshot.resultsHidden).toBe(true);
  await expect(page.locator('#results')).toBeHidden();
  await expect(page.locator('#categories')).toBeVisible();
  await expect(page.locator('.dock-footer')).toBeVisible();

  await menu.click();
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('closed');
  expect(snapshot.flipDockScreen).toBeNull();
  expect(snapshot.menuLabel).toBe('Open menu');
  expect(snapshot.menuIcon).toBe('#i-menu');
  await expect(menu).toHaveAttribute('aria-expanded', 'false');

  // Closing resets the cycle, so the next open — by button or by app-driven setView — shows the list again.
  await menu.click();
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.flipDockScreen).toBe('list');
  expect(snapshot.resultsHidden).toBe(false);
  await expect(page.locator('.result')).toHaveCount(8);
  await expect(menu).toHaveAttribute('aria-label', 'Show map modes');

  await menu.click();
  await menu.click();
  expect((await interfaceSnapshot(page)).view).toBe('closed');
  await page.evaluate(() => window.interfaceHarness.setView('dock'));
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('dock');
  expect(snapshot.flipDockScreen).toBe('list');
  expect(snapshot.resultsHidden).toBe(false);
  await expect(page.locator('.result')).toHaveCount(8);
  await expect(menu).toHaveAttribute('aria-label', 'Show map modes');
});

test('Flip route card keeps the menu in Peek and steps back from Fullscreen @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  await openFlipInterface(page, testInfo.project.use.baseURL);
  const card = page.locator('#route-card');
  const menu = page.locator('#menu-toggle');
  await openInterfaceRouteCard(page);
  await expect(card).toHaveAttribute('data-state', 'peek');
  // The other endpoint may come from the dock, so the button stays the menu.
  await expect(menu).toHaveAttribute('aria-label', 'Open menu');

  await menu.click();
  await expect(card).toBeHidden();
  await page.evaluate(() => history.back());
  await expect(card).toHaveAttribute('data-state', 'peek');
  await expect(card).toBeVisible();

  await page.locator('#route-card-handle').click();
  await expect(card).toHaveAttribute('data-state', 'fullscreen');
  await expect(menu).toHaveAttribute('aria-label', 'Back to summary');
  // A start that was still being found can arrive now; the card must not change under the person's hands.
  await openInterfaceRouteCard(page);
  await expect(card).toHaveAttribute('data-state', 'fullscreen');
  await menu.click();
  await expect(card).toHaveAttribute('data-state', 'peek');
});

test('Flip modes footer fits three short screens with categories above it @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  // Old cases 2820 and 3195. The same harness page is resized between Flip sizes; no fold device class changes.
  await openFlipInterface(page, testInfo.project.use.baseURL, {resultCount: 8});
  await page.locator('#menu-toggle').click();
  await page.locator('#menu-toggle').click();
  expect((await interfaceSnapshot(page)).flipDockScreen).toBe('modes');

  for (const viewport of MODES_VIEWPORTS) {
    await setInterfaceViewport(page, viewport, 'flip');
    await expect(page.locator('#satellite-toggle')).toBeVisible();
    await expect(page.locator('#transport-toggle')).toBeVisible();
    await expect(page.locator('#download')).toBeVisible();
    await expect(page.locator('#map-attribution')).toBeVisible();
    await expect(page.locator('#results')).toBeHidden();
    await expect(page.locator('#categories')).toBeVisible();

    const geometry = await page.evaluate(() => {
      const footer = document.querySelector('.dock-footer');
      const categoriesBottom = document.getElementById('categories').getBoundingClientRect().bottom;
      const footerTop = footer.getBoundingClientRect().top;
      const items = ['#satellite-toggle', '#transport-toggle', '#download', '#map-attribution'];
      return {
        allWithinViewport: items.every(
          selector => document.querySelector(selector).getBoundingClientRect().bottom <= innerHeight + 1
        ),
        noScroll: footer.scrollHeight <= footer.clientHeight + 1,
        categoriesAboveFooter: categoriesBottom <= footerTop + 1
      };
    });
    expect(geometry.allWithinViewport, `modes items fit at ${viewport.width}x${viewport.height}`).toBe(true);
    expect(geometry.noScroll, `modes footer does not scroll at ${viewport.width}x${viewport.height}`).toBe(true);
    expect(geometry.categoriesAboveFooter, `categories stay above modes at ${viewport.width}x${viewport.height}`).toBe(
      true
    );
  }
});

for (const resultCount of [0, 1, 2]) {
  test(`Flip list with ${resultCount} result(s) stays a list instead of modes @phone @phone-only`, {
    tag: ['@phone', '@phone-only']
  }, async ({page}, testInfo) => {
    // Old case 2991. The harness renders Cafe 1..N rows, so the category is set directly and an empty row count is used
    // instead of a query-derived fixture; app.js still owns category clicks and the empty message.
    await openFlipInterface(page, testInfo.project.use.baseURL, {resultCount});
    await page.locator('#menu-toggle').click();
    await page.locator('#search').fill('Hilton');
    await setInterfaceCategory(page, 'food');
    await expect(page.locator('#categories button[data-category="food"]')).toHaveAttribute('aria-pressed', 'true');

    expect((await interfaceSnapshot(page)).flipDockScreen).toBe('list');
    await expect(page.locator('#menu-toggle')).toHaveAttribute('aria-label', 'Show map modes');
    await expectFlipListOwnsDock(page, resultCount);

    // The modes button still replaces an unchanged list with the unchanged footer.
    await page.locator('#menu-toggle').click();
    expect((await interfaceSnapshot(page)).flipDockScreen).toBe('modes');
    await expect(page.locator('#results')).toBeHidden();
    await expect(page.locator('.dock-footer')).toBeVisible();
    await expect(page.locator('#satellite-toggle')).toBeVisible();
    await expect(page.locator('#transport-toggle')).toBeVisible();
    await expect(page.locator('#download')).toBeVisible();
    await expect(page.locator('#map-attribution')).toBeVisible();
  });
}
