// Dock and panel layout that needs the committed CSS but not a running app. Keyboard, focus and Escape cases live in
// keyboard.browser.test.js; card stepping and geometry live in card-layout.browser.test.js.
import {test, expect} from '@playwright/test';
import {
  interfaceSnapshot,
  openInterfaceHarness,
  setInterfaceCategory,
  setInterfaceViewport
} from '../../tests/e2e/support/interface-harness.mjs';

const DESKTOP_VIEWPORT = {width: 1280, height: 800};
const MOBILE_VIEWPORT = {width: 412, height: 840};
const FLIP_VIEWPORT = {width: 340, height: 250};

const boxOf = locator =>
  locator.evaluate(element => {
    const {x, y, width, height} = element.getBoundingClientRect();
    return {x, y, width, height};
  });

function nativeCancelIsHidden(page) {
  return page.evaluate(() => {
    function findRule(rules) {
      for (const rule of rules) {
        if (rule.selectorText?.includes('::-webkit-search-cancel-button')) return rule.style.display === 'none';
        if (rule.cssRules && findRule(rule.cssRules)) return true;
      }
      return false;
    }
    try {
      return findRule([...document.styleSheets].flatMap(sheet => [...sheet.cssRules]));
    } catch {
      return false;
    }
  });
}

// Menu and × close the search bar at its two ends: the same target, the same icon box.
async function expectSameSizeAsMenu(page) {
  const sizeOf = async selector => {
    const {width, height} = await boxOf(page.locator(selector));
    return {width, height};
  };
  expect(await sizeOf('#clear-search')).toEqual(await sizeOf('#menu-toggle'));
  expect(await sizeOf('#clear-search .icon')).toEqual(await sizeOf('#menu-toggle .icon'));
}

test('desktop search keeps a fixed header through Empty, Filled and Open states', {tag: '@desktop'}, async ({page}, testInfo) => {
  // Old cases 1992, 2007, 2031, 2103 and 2181. Case 2050's Tab order is in keyboard.browser.test.js.
  await openInterfaceHarness(page, testInfo.project.use.baseURL, {resultCount: 4});
  const header = await boxOf(page.locator('.search-bar'));
  const input = await boxOf(page.locator('#search'));
  const menu = await boxOf(page.locator('#menu-toggle'));
  const panel = page.locator('#desktop-search-panel');

  const expectHeaderUnchanged = async () => {
    expect(await boxOf(page.locator('.search-bar'))).toEqual(header);
    expect(await boxOf(page.locator('#search'))).toEqual(input);
    expect(await boxOf(page.locator('#menu-toggle'))).toEqual(menu);
  };

  let snapshot = await interfaceSnapshot(page);
  expect(snapshot.state).toBe('empty');
  expect(snapshot.clearVisible).toBe('false');
  expect(snapshot.searchExpanded).toBe('false');
  expect(snapshot.panelParent).toBe('desktop-search-panel');
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute('data-state', 'empty');
  await expect(panel.locator('#categories')).toBeVisible();
  await expect(page.locator('#results')).toBeHidden();
  expect(await nativeCancelIsHidden(page)).toBe(true);

  await page.locator('#search').fill('Cafe');
  await expectSameSizeAsMenu(page);
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.state).toBe('filled');
  expect(snapshot.clearVisible).toBe('true');
  expect(snapshot.searchExpanded).toBe('true');
  await expect(panel).toHaveAttribute('data-state', 'filled');
  await expect(panel.locator('#results')).toBeVisible();
  expect((await boxOf(panel)).y).toBeCloseTo(header.y + header.height, 0);
  await expectHeaderUnchanged();

  await page.locator('#clear-search').click();
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.state).toBe('open');
  expect(snapshot.searchValue).toBe('');
  expect(snapshot.clearVisible).toBe('true');
  expect(snapshot.searchExpanded).toBe('true');
  await expect(panel).toHaveAttribute('data-state', 'open');
  await expect(panel.locator('#results')).toBeVisible();
  await expectHeaderUnchanged();

  await page.locator('#clear-search').click();
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.state).toBe('empty');
  expect(snapshot.clearVisible).toBe('false');
  expect(snapshot.searchExpanded).toBe('false');
  await expect(panel).toHaveAttribute('data-state', 'empty');
  await expect(page.locator('#results')).toBeHidden();
  await expectHeaderUnchanged();
});

test('category row keeps All first, the active chip and its scroll position across panels', {tag: '@desktop'}, async ({page}, testInfo) => {
  // Old cases 2129, 2222, 3634, 3733 and 3783. The harness sets the category directly; app.js owns category clicks.
  await openInterfaceHarness(page, testInfo.project.use.baseURL, {resultCount: 6});
  const panel = page.locator('#desktop-search-panel');
  const all = page.locator('#categories button[data-category="all"]');
  const eatAndDrink = page.locator('#categories button[data-category="food"]');

  expect(
    await page.locator('#categories').evaluate(element => element.firstElementChild?.dataset.category)
  ).toBe('all');
  await expect(all).toHaveText('All');
  await expect(all).toHaveAttribute('aria-label', 'All categories');
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.locator('#categories')).toBeVisible();
  await expect(page.locator('#dock-content')).toBeHidden();

  await setInterfaceCategory(page, 'food');
  await expect(all).toHaveAttribute('aria-pressed', 'false');
  await expect(eatAndDrink).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#search').focus();
  await expect(panel).toHaveAttribute('data-state', 'open');
  await expect(panel.locator('#results')).toBeVisible();

  await page.locator('#categories').evaluate(element => {
    element.scrollLeft = 40;
  });
  const scrollLeft = (await interfaceSnapshot(page)).categoriesScrollLeft;
  expect(scrollLeft).toBeGreaterThan(0);

  await page.locator('#menu-toggle').click();
  let snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('dock');
  expect(snapshot.categoriesScrollLeft).toBe(scrollLeft);
  await expect(eatAndDrink).toHaveAttribute('aria-pressed', 'true');

  await page.locator('#menu-toggle').click();
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('closed');
  expect(snapshot.categoriesScrollLeft).toBe(scrollLeft);
  await expect(eatAndDrink).toHaveAttribute('aria-pressed', 'true');

  await setInterfaceViewport(page, MOBILE_VIEWPORT, 'mobile');
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.panelParent).toBe('dock-main');
  await expect(panel).toBeHidden();
  await expect(page.locator('#categories')).toBeHidden();
  await page.locator('#menu-toggle').click();
  await expect(page.locator('#categories')).toBeVisible();
  expect(
    await page.locator('#categories').evaluate(element => element.firstElementChild?.dataset.category)
  ).toBe('all');
  await expect(eatAndDrink).toHaveAttribute('aria-pressed', 'true');

  await setInterfaceViewport(page, FLIP_VIEWPORT, 'flip');
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('dock');
  expect(snapshot.flipDockScreen).toBe('list');
  await expect(page.locator('#categories')).toBeVisible();
  expect(
    await page.locator('#categories').evaluate(element => element.firstElementChild?.dataset.category)
  ).toBe('all');

  await setInterfaceViewport(page, DESKTOP_VIEWPORT, 'desktop');
  await page.locator('#menu-toggle').click();
  expect((await interfaceSnapshot(page)).panelParent).toBe('desktop-search-panel');
  await expect(panel).toBeVisible();
  await expect(panel.locator('#categories')).toBeVisible();
});

test(
  'phone dock covers the viewport and exposes 40 px controls without sticky hover @phone @phone-only',
  {tag: ['@phone', '@phone-only']},
  async ({page}, testInfo) => {
    // Old cases 2232, 2241, 2682, 3230, 3243 and 3463.
    await openInterfaceHarness(page, testInfo.project.use.baseURL, {resultCount: 8});
    const viewport = page.viewportSize();
    const menu = page.locator('#menu-toggle');
    const clearButton = page.locator('#clear-search');
    const beforeBackground = await menu.evaluate(element => getComputedStyle(element).backgroundColor);
    const menuBox = await boxOf(menu);
    expect(menuBox.width).toBeGreaterThanOrEqual(40);
    expect(menuBox.height).toBeGreaterThanOrEqual(40);
    expect(await page.evaluate(() => matchMedia('(hover: hover)').matches)).toBe(false);

    await menu.click();
    let snapshot = await interfaceSnapshot(page);
    expect(snapshot.view).toBe('dock');
    expect(snapshot.menuLabel).toBe('Close menu');
    await expect(clearButton).toBeVisible();
    await expect(page.locator('#categories')).toBeVisible();
    await expect(page.locator('#categories button[data-category]')).toHaveCount(6);
    const categoryBox = await boxOf(page.locator('#categories button[data-category]').first());
    expect(categoryBox.width).toBeGreaterThanOrEqual(40);
    expect(categoryBox.height).toBeGreaterThanOrEqual(40);
    await expect(page.locator('.dock-footer')).toBeVisible();
    await expect(page.locator('#satellite-toggle')).toBeVisible();
    await expect(page.locator('#transport-toggle')).toBeVisible();
    await expect(page.locator('#download')).toBeVisible();

    const sidebar = await boxOf(page.locator('.sidebar'));
    expect(sidebar.width).toBeCloseTo(viewport.width, 0);
    expect(sidebar.height).toBeCloseTo(viewport.height, 0);
    // Old case 1555: the fixed header keeps its gutters instead of becoming wider than the phone.
    const searchBar = await boxOf(page.locator('.search-bar'));
    expect(searchBar.width).toBeCloseTo(viewport.width - 24, 0);
    // Old case 1555: neither the fixed header nor the docked list may make the document scroll sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);

    await page.locator('#search').focus();
    await expect(page.locator('#search')).toBeFocused();
    await page.locator('#search').fill('Cafe');
    const clearBox = await boxOf(clearButton);
    expect(clearBox.width).toBeGreaterThanOrEqual(40);
    expect(clearBox.height).toBeGreaterThanOrEqual(40);
    await expectSameSizeAsMenu(page);
    await clearButton.click();
    snapshot = await interfaceSnapshot(page);
    expect(snapshot.searchValue).toBe('');
    expect(snapshot.state).toBe('open');
    expect(snapshot.clearVisible).toBe('true');
    expect(snapshot.view).toBe('dock');
    expect(snapshot.dockHidden).toBe(false);
    expect(snapshot.resultsHidden).toBe(false);
    await expect(clearButton).toBeVisible();
    await expect(page.locator('#results')).toBeVisible();

    await clearButton.click();
    snapshot = await interfaceSnapshot(page);
    expect(snapshot.view).toBe('closed');
    expect(snapshot.clearVisible).toBe('false');
    expect(snapshot.dockHidden).toBe(true);
    await expect(clearButton).toBeHidden();
    await expect(page.locator('#dock-content')).toBeHidden();
    await expect(page.locator('#results')).toBeHidden();
    await expect(page.locator('#map')).toBeVisible();

    await menu.click();
    await menu.click();
    snapshot = await interfaceSnapshot(page);
    expect(snapshot.view).toBe('closed');
    expect(snapshot.menuLabel).toBe('Open menu');
    expect(await menu.evaluate(element => getComputedStyle(element).backgroundColor)).toBe(beforeBackground);
  }
);

test('Flip dock covers the viewport @phone @phone-only', {tag: ['@phone', '@phone-only']}, async ({page}, testInfo) => {
  // Old case 2697. The map-canvas half of the full-app case has no canvas in this harness; three-row visibility is
  // covered with the Flip list cases in flip-dock.browser.test.js.
  await openInterfaceHarness(page, testInfo.project.use.baseURL, {resultCount: 8});
  await setInterfaceViewport(page, FLIP_VIEWPORT, 'flip');
  await page.locator('#menu-toggle').click();

  let snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('dock');
  expect(snapshot.flipDockScreen).toBe('list');
  const sidebar = await boxOf(page.locator('.sidebar'));
  expect(sidebar.width).toBeCloseTo(FLIP_VIEWPORT.width, 0);
  expect(sidebar.height).toBeCloseTo(FLIP_VIEWPORT.height, 0);
  await expect(page.locator('.result')).toHaveCount(8);

  await page.locator('#menu-toggle').click();
  await page.locator('#menu-toggle').click();
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('closed');
  expect((await boxOf(page.locator('.sidebar'))).width).toBeLessThan(FLIP_VIEWPORT.width);
  await expect(page.locator('#dock-content')).toBeHidden();
});

test('desktop dock stays narrower than the viewport and stacks its rows in order', {tag: '@desktop'}, async ({page}, testInfo) => {
  // Old cases 2712 and 3347. The harness has the real map container, but no MapLibre canvas to hit-test.
  await openInterfaceHarness(page, testInfo.project.use.baseURL, {resultCount: 8});
  await page.locator('#menu-toggle').click();
  expect((await interfaceSnapshot(page)).view).toBe('dock');

  const viewport = page.viewportSize();
  const sidebar = await boxOf(page.locator('.sidebar'));
  const map = await boxOf(page.locator('#map'));
  expect(sidebar.width).toBeLessThan(viewport.width);
  expect(map.width).toBeCloseTo(viewport.width, 0);

  const searchBar = await boxOf(page.locator('.search-bar'));
  const categories = await boxOf(page.locator('#categories'));
  const results = await boxOf(page.locator('#results'));
  const layerGrid = await boxOf(page.locator('.layer-grid'));
  const download = await boxOf(page.locator('#download'));
  expect(categories.y).toBeGreaterThan(searchBar.y);
  expect(results.y).toBeGreaterThanOrEqual(categories.y + categories.height);
  expect(layerGrid.y).toBeGreaterThan(results.y);
  expect(download.y).toBeGreaterThan(layerGrid.y);
});
