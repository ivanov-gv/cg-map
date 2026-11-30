import {test, expect} from '@playwright/test';
import {
  closeInterfaceCard,
  interfaceSnapshot,
  openInterfaceHarness,
  setInterfaceViewport
} from '../../tests/e2e/support/interface-harness.mjs';

const MOBILE_VIEWPORT = {width: 412, height: 840};
const FLIP_VIEWPORT = {width: 340, height: 250};

const setView = (page, view) => page.evaluate(value => window.interfaceHarness.setView(value), view);

async function settleCardAt(page, state) {
  await expect(page.locator('#place-card')).toHaveAttribute('data-state', state);
  await expect
    .poll(() => page.locator('#place-card').evaluate(element => element.getAnimations().length))
    .toBe(0);
}

// Old fold.spec.mjs cases 254, 284 and 297: real viewport sizes drive matchMedia, CSS and body[data-device] together.
test(
  'folded opening and dock screens return to their mobile states @phone @phone-only',
  async ({page}, testInfo) => {
    await openInterfaceHarness(page, testInfo.project.use.baseURL);

    // 254: the bare opening view survives repeated folds.
    expect((await interfaceSnapshot(page)).view).toBe('closed');
    await expect(page.locator('#search')).toBeVisible();
    await expect(page.locator('#dock-content')).toBeHidden();
    for (let round = 0; round < 2; round += 1) {
      await setInterfaceViewport(page, FLIP_VIEWPORT, 'flip');
      let snapshot = await interfaceSnapshot(page);
      expect(snapshot.view).toBe('closed');
      await expect(page.locator('#search')).toBeHidden();
      await expect(page.locator('#menu-toggle')).toHaveAttribute('aria-label', 'Open menu');
      await setInterfaceViewport(page, MOBILE_VIEWPORT, 'mobile');
      snapshot = await interfaceSnapshot(page);
      expect(snapshot.view).toBe('closed');
      await expect(page.locator('#search')).toBeVisible();
    }

    // 284: Mobile's dock folds to the Flip list and back.
    await page.locator('#menu-toggle').click();
    expect((await interfaceSnapshot(page)).view).toBe('dock');
    await expect(page.locator('#dock-content')).toBeVisible();
    for (let round = 0; round < 2; round += 1) {
      await setInterfaceViewport(page, FLIP_VIEWPORT, 'flip');
      let snapshot = await interfaceSnapshot(page);
      expect(snapshot.flipDockScreen).toBe('list');
      expect(snapshot.resultsHidden).toBe(false);
      await expect(page.locator('#menu-toggle')).toHaveAttribute('aria-label', 'Show map modes');
      await expect(page.locator('.dock-footer')).toBeHidden();
      await setInterfaceViewport(page, MOBILE_VIEWPORT, 'mobile');
      snapshot = await interfaceSnapshot(page);
      expect(snapshot.view).toBe('dock');
      expect(snapshot.resultsHidden).toBe(false);
    }

    // 297: the Flip modes screen unfolds to the Mobile dock, then folds back to the list.
    await setInterfaceViewport(page, FLIP_VIEWPORT, 'flip');
    await page.locator('#menu-toggle').click();
    let snapshot = await interfaceSnapshot(page);
    expect(snapshot.flipDockScreen).toBe('modes');
    expect(snapshot.resultsHidden).toBe(true);
    await expect(page.locator('.dock-footer')).toBeVisible();
    await setInterfaceViewport(page, MOBILE_VIEWPORT, 'mobile');
    snapshot = await interfaceSnapshot(page);
    expect(snapshot.view).toBe('dock');
    expect(snapshot.resultsHidden).toBe(false);
    await setInterfaceViewport(page, FLIP_VIEWPORT, 'flip');
    expect((await interfaceSnapshot(page)).flipDockScreen).toBe('list');

    // Old fold case 3034: closing Flip, unfolding to Mobile and opening the dock shows the list and its satellite tile.
    await page.locator('#menu-toggle').click();
    await page.locator('#menu-toggle').click();
    await setInterfaceViewport(page, MOBILE_VIEWPORT, 'mobile');
    await page.locator('#menu-toggle').click();
    snapshot = await interfaceSnapshot(page);
    expect(snapshot.view).toBe('dock');
    await expect(page.locator('#dock-main')).toBeVisible();
    await expect(page.locator('.dock-footer')).toBeVisible();
    await expect(page.locator('#satellite-toggle')).toBeVisible();
  }
);

// Old fold.spec.mjs case 332: both standalone chips follow the closed panels across the fold.
test(
  'category and query chips follow the fold while panels stay closed @phone @phone-only',
  async ({page}, testInfo) => {
    await openInterfaceHarness(page, testInfo.project.use.baseURL, {category: 'food', query: 'Cafe'});
    const categoryChip = page.locator('#active-category-chip');
    const queryChip = page.locator('#query-chip');
    await expect(categoryChip).toBeVisible();
    await expect(page.locator('#active-category-chip-label')).toHaveText('Eat & drink');
    await expect(queryChip).toBeHidden();

    await setInterfaceViewport(page, FLIP_VIEWPORT, 'flip');
    let snapshot = await interfaceSnapshot(page);
    expect(snapshot.view).toBe('closed');
    await expect(categoryChip).toBeVisible();
    await expect(queryChip).toBeVisible();
    await expect(page.locator('#query-chip-label')).toHaveText('“Cafe”');
    await expect(page.locator('#dock-content')).toBeHidden();

    await setInterfaceViewport(page, MOBILE_VIEWPORT, 'mobile');
    expect((await interfaceSnapshot(page)).view).toBe('closed');
    await expect(categoryChip).toBeVisible();
    await expect(queryChip).toBeHidden();
    await setInterfaceViewport(page, FLIP_VIEWPORT, 'flip');
    await expect(queryChip).toBeVisible();

    // A chip tap opens the Flip dock; the chips return only when that panel closes again.
    await page.locator('#active-category-chip-label').click();
    snapshot = await interfaceSnapshot(page);
    expect(snapshot.view).toBe('dock');
    expect(snapshot.flipDockScreen).toBe('list');
    await expect(categoryChip).toBeHidden();
    await expect(queryChip).toBeHidden();
    await setInterfaceViewport(page, MOBILE_VIEWPORT, 'mobile');
    expect((await interfaceSnapshot(page)).view).toBe('dock');
    await expect(categoryChip).toBeHidden();
    await setInterfaceViewport(page, FLIP_VIEWPORT, 'flip');
    await expect(categoryChip).toBeHidden();
    await setView(page, 'closed');
    await expect(categoryChip).toBeVisible();
    await expect(queryChip).toBeVisible();
    await setInterfaceViewport(page, MOBILE_VIEWPORT, 'mobile');
    await expect(categoryChip).toBeVisible();
    await expect(queryChip).toBeHidden();
  }
);

// Replaces fold.spec.mjs's Mobile search-bubble query/category fold with a component-level viewport journey.
test(
  'Mobile search with query and category folds to Flip dock and back @phone @phone-only',
  async ({page}, testInfo) => {
    await openInterfaceHarness(page, testInfo.project.use.baseURL, {category: 'food', resultCount: 6});
    await page.locator('#search').fill('Cafe');
    await expect(page.locator('body')).toHaveAttribute('data-view', 'search');
    await expect(page.locator('#search-bubble')).toBeVisible();

    for (let round = 0; round < 2; round += 1) {
      await setInterfaceViewport(page, FLIP_VIEWPORT, 'flip');
      let snapshot = await interfaceSnapshot(page);
      expect(snapshot.view).toBe('dock');
      expect(snapshot.flipDockScreen).toBe('list');
      expect(snapshot.searchValue).toBe('Cafe');
      await expect(page.locator('#dock-content')).toBeVisible();
      await expect(page.locator('#categories button[data-category="food"]')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('#results .result')).toHaveCount(6);
      await expect(page.locator('#active-category-chip')).toBeHidden();
      await expect(page.locator('#query-chip')).toBeHidden();

      await setInterfaceViewport(page, MOBILE_VIEWPORT, 'mobile');
      snapshot = await interfaceSnapshot(page);
      expect(snapshot.view).toBe('dock');
      expect(snapshot.searchValue).toBe('Cafe');
      await expect(page.locator('#dock-content')).toBeVisible();
      await expect(page.locator('#categories button[data-category="food"]')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('#results .result')).toHaveCount(6);
    }
  }
);

// Old fold.spec.mjs case 428: a Flip card picked from the dock unfolds to Mobile Peek and folds back.
test('Flip Peek unfolds to Mobile Peek and folds back @phone @phone-only', async ({page}, testInfo) => {
  await openInterfaceHarness(page, testInfo.project.use.baseURL, {resultCount: 4});
  await setInterfaceViewport(page, FLIP_VIEWPORT, 'flip');
  await page.locator('#menu-toggle').click();
  await expect(page.locator('#results .result').first()).toBeVisible();
  await page.locator('#results .result').first().click();
  await settleCardAt(page, 'peek');

  let snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('closed');
  await expect(page.locator('#active-category-chip')).toBeHidden();

  await setInterfaceViewport(page, MOBILE_VIEWPORT, 'mobile');
  await settleCardAt(page, 'peek');
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('search');
  await expect(page.locator('#search-bubble')).toBeVisible();
  await expect(page.locator('#place-card')).toBeVisible();

  await setInterfaceViewport(page, FLIP_VIEWPORT, 'flip');
  await settleCardAt(page, 'peek');
  snapshot = await interfaceSnapshot(page);
  expect(snapshot.view).toBe('closed');
  await expect(page.locator('#menu-toggle')).toHaveAttribute('aria-label', 'Close details');

  await closeInterfaceCard(page);
  await expect(page.locator('#place-card')).toBeHidden();
  expect((await interfaceSnapshot(page)).flipDockScreen).toBe('list');
});
