// Keyboard, focus and keyboard-aware layout cases for the real interface module. The harness keeps the committed DOM
// and CSS, so these tests judge focus order, Escape dispatch and visual-viewport geometry without starting app.js.
import {test, expect} from '@playwright/test';
import {
  clearInterfaceKeyboard,
  interfaceSnapshot,
  openInterfaceHarness,
  setInterfaceKeyboard,
  setInterfaceViewport
} from '../../tests/e2e/support/interface-harness.mjs';

const FLIP_VIEWPORT = {width: 340, height: 250};
const RESULT_COUNT = 6;

async function openFlipInterface(page, baseURL, options = {}) {
  await openInterfaceHarness(page, baseURL, {resultCount: RESULT_COUNT, ...options});
  await setInterfaceViewport(page, FLIP_VIEWPORT, 'flip');
}

function sendComposingEnter(page) {
  // An IME candidate confirmation carries isComposing, so it must not take the Search-key path.
  return page.locator('#search').evaluate(element => {
    element.dispatchEvent(
      new KeyboardEvent('keydown', {key: 'Enter', isComposing: true, bubbles: true, cancelable: true})
    );
  });
}

async function expectResultsAboveKeyboard(page) {
  await expect.poll(async () => {
    const results = await page.locator('#results').boundingBox();
    const viewport = await page.evaluate(() => ({
      height: window.visualViewport.height,
      top: window.visualViewport.offsetTop
    }));
    return results.y + results.height <= viewport.top + viewport.height + 1;
  }).toBe(true);
}

async function expectLastResultAboveKeyboard(page) {
  await page.locator('#results').evaluate(element => {
    element.scrollTop = element.scrollHeight;
  });
  expect(await page.locator('#results').evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect.poll(() =>
    page.evaluate(() => {
      const rows = document.querySelectorAll('.result');
      const lastResult = rows[rows.length - 1];
      const viewport = window.visualViewport;
      return lastResult.getBoundingClientRect().bottom <= viewport.offsetTop + viewport.height + 1;
    })
  ).toBe(true);
}

test('phone dock results end above the keyboard and its options return when it closes @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  // Old case 1190.
  await openInterfaceHarness(page, testInfo.project.use.baseURL, {resultCount: RESULT_COUNT});
  await page.locator('#menu-toggle').click();
  expect((await interfaceSnapshot(page)).footerHidden).toBe(false);

  await setInterfaceKeyboard(page, 420);
  expect((await interfaceSnapshot(page)).footerHidden).toBe(true);
  await expectResultsAboveKeyboard(page);

  // A panned visual viewport moves the header down; the dock content must follow it.
  await setInterfaceKeyboard(page, 420, 40);
  await expect.poll(async () => {
    const header = await page.locator('.search-bar').boundingBox();
    const categories = await page.locator('#categories').boundingBox();
    return categories.y >= header.y + header.height - 1;
  }).toBe(true);
  await expectResultsAboveKeyboard(page);

  await clearInterfaceKeyboard(page);
  expect((await interfaceSnapshot(page)).footerHidden).toBe(false);
});

test('Tab reaches the menu, input, clear button and first category chip @desktop', {tag: '@desktop'}, async ({page}, testInfo) => {
  // Old case 2050.
  await openInterfaceHarness(page, testInfo.project.use.baseURL, {resultCount: RESULT_COUNT});
  await page.locator('#search').fill('x');
  await page.locator('#position-action').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('#menu-toggle')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('#search')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('#clear-search')).toBeFocused();
  await page.keyboard.press('Tab');
  const firstChip = page.locator('#desktop-search-panel #categories button[data-category]').first();
  await expect(firstChip).toBeFocused();
  expect((await interfaceSnapshot(page)).clearVisible).toBe('true');
});

test('desktop Escape clears the query, closes results and then the dock @desktop', {tag: '@desktop'}, async ({page}, testInfo) => {
  // Old case 2155. The harness mirrors app.js's dispatcher; full-app Escape wiring stays asserted in tests/e2e.
  await openInterfaceHarness(page, testInfo.project.use.baseURL, {resultCount: RESULT_COUNT});
  await page.locator('#search').fill('test query');
  await page.keyboard.press('Tab');
  await expect(page.locator('#clear-search')).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(page.locator('#search')).toHaveValue('');
  await expect(page.locator('#search')).toBeFocused();
  let snapshot = await interfaceSnapshot(page);
  expect(snapshot.state).toBe('open');
  expect(snapshot.clearVisible).toBe('true');

  await page.keyboard.press('Escape');
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.state).toBe('empty');
  expect(snapshot.clearVisible).toBe('false');
  await expect(page.locator('#desktop-search-panel')).toHaveAttribute('data-state', 'empty');
  expect(snapshot.callbacks.resultsClosed).toBe(1);

  await page.locator('#menu-toggle').click();
  expect((await interfaceSnapshot(page)).view).toBe('dock');
  await page.keyboard.press('Escape');
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('closed');
  expect(snapshot.focusedId).toBe('menu-toggle');
});

test('phone Search key blurs the field but keeps the bubble and results @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  // Old case 2259.
  await openInterfaceHarness(page, testInfo.project.use.baseURL, {query: 'Nearby', resultCount: RESULT_COUNT});
  await page.locator('#search').focus();
  expect((await interfaceSnapshot(page)).view).toBe('search');
  await setInterfaceKeyboard(page, 420);
  await expect(page.locator('#search')).toBeFocused();

  await sendComposingEnter(page);
  await expect(page.locator('#search')).toBeFocused();

  await page.keyboard.press('Enter');
  const snapshot = await interfaceSnapshot(page);
  await expect(page.locator('#search')).not.toBeFocused();
  expect(snapshot.searchValue).toBe('Nearby');
  expect(snapshot.view).toBe('search');
  expect(snapshot.resultsHidden).toBe(false);
  await expect(page.locator('#search-bubble')).toBeVisible();
  await expect(page.locator('.result')).toHaveCount(RESULT_COUNT);
});

test('Flip Search key blurs the field but keeps the dock @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  // Old case 2365.
  await openFlipInterface(page, testInfo.project.use.baseURL);
  await page.locator('#menu-toggle').click();
  await page.locator('#search').fill('Nearby');
  expect((await interfaceSnapshot(page)).view).toBe('dock');
  await setInterfaceKeyboard(page, 125);
  await expect(page.locator('#search')).toBeFocused();

  await sendComposingEnter(page);
  await expect(page.locator('#search')).toBeFocused();

  await page.keyboard.press('Enter');
  const snapshot = await interfaceSnapshot(page);
  await expect(page.locator('#search')).not.toBeFocused();
  expect(snapshot.searchValue).toBe('Nearby');
  expect(snapshot.view).toBe('dock');
  expect(snapshot.dockHidden).toBe(false);
  expect(snapshot.resultsHidden).toBe(false);
  await expect(page.locator('.result')).toHaveCount(RESULT_COUNT);
});

test('Escape closes the phone dock and restores focus to the menu @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  // Old case 3327 on phone.
  await openInterfaceHarness(page, testInfo.project.use.baseURL, {resultCount: RESULT_COUNT});
  await page.locator('#menu-toggle').click();
  expect((await interfaceSnapshot(page)).view).toBe('dock');

  await page.keyboard.press('Escape');
  let snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('closed');
  expect(snapshot.focusedId).toBe('menu-toggle');

  await page.locator('#menu-toggle').click();
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('dock');
  expect(snapshot.resultsHidden).toBe(false);
});

test('Escape from Flip modes restores menu focus and the next burger opens the list @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  // Old cases 3062 and 3327 on Flip.
  await openFlipInterface(page, testInfo.project.use.baseURL);
  await page.locator('#menu-toggle').click();
  expect((await interfaceSnapshot(page)).flipDockScreen).toBe('list');
  await page.locator('#menu-toggle').click();
  let snapshot = await interfaceSnapshot(page);
  expect(snapshot.flipDockScreen).toBe('modes');
  expect(snapshot.resultsHidden).toBe(true);
  expect(snapshot.footerHidden).toBe(false);

  await page.keyboard.press('Escape');
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('closed');
  expect(snapshot.focusedId).toBe('menu-toggle');

  await page.locator('#menu-toggle').click();
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('dock');
  expect(snapshot.flipDockScreen).toBe('list');
  expect(snapshot.resultsHidden).toBe(false);

  await page.keyboard.press('Escape');
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('closed');
  expect(snapshot.focusedId).toBe('menu-toggle');
});

test('Flip menu button is reachable by Tab and Enter or Space advance its cycle @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  // Old case 3139.
  await openFlipInterface(page, testInfo.project.use.baseURL);
  await page.locator('#position-action').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('#menu-toggle')).toBeFocused();
  expect((await interfaceSnapshot(page)).menuLabel).toBe('Open menu');

  await page.keyboard.press('Enter');
  let snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('dock');
  expect(snapshot.flipDockScreen).toBe('list');
  expect(snapshot.resultsHidden).toBe(false);
  expect(snapshot.menuLabel).toBe('Show map modes');

  await page.keyboard.press('Space');
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.flipDockScreen).toBe('modes');
  expect(snapshot.resultsHidden).toBe(true);
  expect(snapshot.footerHidden).toBe(false);
  expect(snapshot.menuLabel).toBe('Close menu');

  await page.keyboard.press('Enter');
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('closed');
  expect(snapshot.menuLabel).toBe('Open menu');
});

test('Flip search focus or input leaves the modes screen for the list @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  // Old case 3167.
  await openFlipInterface(page, testInfo.project.use.baseURL);
  await page.locator('#menu-toggle').click();
  await page.locator('#menu-toggle').click();
  let snapshot = await interfaceSnapshot(page);
  expect(snapshot.flipDockScreen).toBe('modes');
  expect(snapshot.resultsHidden).toBe(true);
  const searchCallsBeforeFocus = snapshot.callbacks.search;

  await page.locator('#search').focus();
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.flipDockScreen).toBe('list');
  expect(snapshot.resultsHidden).toBe(false);
  expect(snapshot.menuLabel).toBe('Show map modes');
  expect(snapshot.callbacks.search).toBe(searchCallsBeforeFocus + 1);

  await page.locator('#menu-toggle').click();
  expect((await interfaceSnapshot(page)).flipDockScreen).toBe('modes');
  // Dispatch the input event without focusing first, so the input path is the one under test.
  await page.locator('#search').evaluate(element => {
    element.value = 'Cafe';
    element.dispatchEvent(new Event('input', {bubbles: true}));
  });
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.flipDockScreen).toBe('list');
  expect(snapshot.resultsHidden).toBe(false);
  expect(snapshot.searchValue).toBe('Cafe');
  expect(snapshot.menuIcon).toBe('#i-modes');
});

test('the last phone result stays above the keyboard @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  // Old case 3281 on phone.
  await openInterfaceHarness(page, testInfo.project.use.baseURL, {resultCount: 8});
  await page.locator('#menu-toggle').click();
  await expect(page.locator('.result')).toHaveCount(8);
  await page.locator('#search').focus();
  await setInterfaceKeyboard(page, 420);
  await expectLastResultAboveKeyboard(page);
});

test('the last Flip result stays above the keyboard @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  // Old case 3281 on Flip.
  await openFlipInterface(page, testInfo.project.use.baseURL, {resultCount: 8});
  await page.locator('#menu-toggle').click();
  await expect(page.locator('.result')).toHaveCount(8);
  await page.locator('#search').focus();
  await setInterfaceKeyboard(page, 125);
  await expectLastResultAboveKeyboard(page);
});
