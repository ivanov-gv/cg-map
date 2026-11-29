import {test, expect} from '@playwright/test';
import {
  closeInterfaceCard,
  interfaceSnapshot,
  openInterfaceCard,
  openInterfaceHarness,
  setInterfaceViewport
} from '../../tests/e2e/support/interface-harness.mjs';

const boxOf = locator =>
  locator.evaluate(element => {
    const {x, y, width, height} = element.getBoundingClientRect();
    return {x, y, width, height};
  });

const setView = (page, view) => page.evaluate(value => window.interfaceHarness.setView(value), view);

// setCardState is only on window.interfaceHarness; the support module has no wrapper for it.
const setCardState = (page, state) =>
  page.evaluate(value => window.interfaceHarness.setCardState(value), state);

async function settleCardAt(page, state) {
  await expect(page.locator('#place-card')).toHaveAttribute('data-state', state);
  await expect
    .poll(() => page.locator('#place-card').evaluate(element => element.getAnimations().length))
    .toBe(0);
}

// Old interface.spec.mjs case 3916: the map chip is the way into the phone's category controls.
test(
  'phone category chip opens the bubble and hides while the search or dock panel is open @phone @phone-only',
  async ({page}, testInfo) => {
    await openInterfaceHarness(page, testInfo.project.use.baseURL, {category: 'shops', resultCount: 4});
    const chip = page.locator('#active-category-chip');
    const chipLabel = page.locator('#active-category-chip-label');
    const chipRemove = page.locator('#active-category-chip-remove');
    await expect(chip).toBeVisible();
    await expect(chipLabel).toHaveText('Shops');
    await expect(chipRemove).toHaveAttribute('aria-label', 'Remove category Shops');
    await expect(page.locator('#query-chip')).toBeHidden();

    const barBox = await boxOf(page.locator('.search-bar'));
    const chipBox = await boxOf(chip);
    expect(chipBox.x).toBe(barBox.x);
    expect(chipBox.y).toBe(barBox.y + barBox.height + 8);
    expect(chipBox.height).toBe(40);
    expect(await chip.evaluate(element => getComputedStyle(element).borderRadius)).toBe('20px');
    expect(await chipLabel.evaluate(element => element.tagName)).toBe('BUTTON');
    expect(await chipRemove.evaluate(element => element.tagName)).toBe('BUTTON');
    const labelBox = await boxOf(chipLabel);
    const removeBox = await boxOf(chipRemove);
    expect(labelBox.width).toBeGreaterThanOrEqual(40);
    expect(labelBox.height).toBeGreaterThanOrEqual(40);
    expect(removeBox.width).toBeGreaterThanOrEqual(40);
    expect(removeBox.height).toBeGreaterThanOrEqual(40);

    await chipLabel.click();
    expect((await interfaceSnapshot(page)).view).toBe('search');
    await expect(page.locator('#search-bubble')).toBeVisible();
    await expect(chip).toBeHidden();
    await expect(page.locator('#categories button[data-category="shops"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#results .result')).toHaveCount(4);

    await setView(page, 'dock');
    await expect(page.locator('#dock-content')).toBeVisible();
    await expect(page.locator('#results')).toBeVisible();
    await expect(chip).toBeHidden();

    await setView(page, 'closed');
    await expect(chip).toBeVisible();

    await chipRemove.click();
    await expect(chip).toBeHidden();
    expect((await interfaceSnapshot(page)).callbacks.categoryRemoved).toBe(1);
    await expect(page.locator('#categories button[data-category="all"]')).toHaveAttribute('aria-pressed', 'true');
  }
);

// Old interface.spec.mjs cases 3940 and 3987: only Fullscreen removes the phone's header chip.
test(
  'phone category chip stays above a Full card and hides only in Fullscreen, also on a short phone @phone @phone-only',
  async ({page}, testInfo) => {
    await openInterfaceHarness(page, testInfo.project.use.baseURL, {category: 'shops'});
    const chip = page.locator('#active-category-chip');
    await openInterfaceCard(page);
    await settleCardAt(page, 'full');

    await expect(chip).toBeVisible();
    const chipOnFull = await boxOf(chip);
    const fullCard = await boxOf(page.locator('#place-card'));
    expect(chipOnFull.y + chipOnFull.height).toBeLessThanOrEqual(fullCard.y);
    await setCardState(page, 'fullscreen');
    await settleCardAt(page, 'fullscreen');
    await expect(chip).toBeHidden();

    await setCardState(page, 'full');
    await settleCardAt(page, 'full');
    await expect(chip).toBeVisible();
    await closeInterfaceCard(page);
    await expect(page.locator('#place-card')).toBeHidden();
    await expect(chip).toBeVisible();

    await setInterfaceViewport(page, {width: 360, height: 640}, 'mobile');
    await openInterfaceCard(page);
    await settleCardAt(page, 'full');
    const shortChip = await boxOf(chip);
    const shortCard = await boxOf(page.locator('#place-card'));
    expect(shortChip.y + shortChip.height).toBeLessThanOrEqual(shortCard.y);
    await setCardState(page, 'fullscreen');
    await settleCardAt(page, 'fullscreen');
    await expect(chip).toBeHidden();
  }
);

// Old interface.spec.mjs cases 4006, 4037, 4115 and 4225: Flip keeps both filters in the header row.
test(
  'Flip chips sit beside the icon, open the dock list and hide under panels and cards @phone @phone-only',
  async ({page}, testInfo) => {
    const longQuery = 'a very long museum search query that cannot fit on a Flip cover screen';
    await openInterfaceHarness(page, testInfo.project.use.baseURL, {
      category: 'shops',
      query: 'Cafe',
      resultCount: 6
    });
    await setInterfaceViewport(page, {width: 374, height: 241}, 'flip');

    const chip = page.locator('#active-category-chip');
    const queryChip = page.locator('#query-chip');
    await expect(chip).toBeVisible();
    await expect(queryChip).toBeVisible();
    const menu = await boxOf(page.locator('#menu-toggle'));
    const category = await boxOf(chip);
    const query = await boxOf(queryChip);
    expect(category.height).toBeGreaterThanOrEqual(40);
    expect(query.height).toBeGreaterThanOrEqual(40);
    expect(category.x).toBeCloseTo(menu.x + menu.width + 8, 0);
    expect(category.y).toBeCloseTo(menu.y + (menu.height - category.height) / 2, 0);
    expect(query.x).toBeCloseTo(category.x + category.width + 8, 0);
    expect(query.y).toBeCloseTo(category.y, 0);
    expect(query.x + query.width).toBeLessThanOrEqual(374 - 12 + 0.5);
    for (const locator of [chip, queryChip])
      expect(await locator.evaluate(element => getComputedStyle(element).borderRadius)).toBe('20px');

    // The field is only reachable in the dock; the long label keeps its place beside the icon when it closes.
    await setView(page, 'dock');
    await page.locator('#search').fill(longQuery);
    await setView(page, 'closed');
    const labelStyle = await page.locator('#query-chip-label').evaluate(element => ({
      textOverflow: getComputedStyle(element).textOverflow,
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth
    }));
    expect(labelStyle.textOverflow).toBe('ellipsis');
    expect(labelStyle.scrollWidth).toBeGreaterThan(labelStyle.clientWidth);
    const longChip = await boxOf(queryChip);
    expect(longChip.x + longChip.width).toBeLessThanOrEqual(374 - 12 + 0.5);

    await page.locator('#active-category-chip-label').click();
    let snapshot = await interfaceSnapshot(page);
    expect(snapshot.view).toBe('dock');
    expect(snapshot.flipDockScreen).toBe('list');
    expect(snapshot.resultsHidden).toBe(false);
    await expect(page.locator('#results .result')).toHaveCount(6);
    await expect(chip).toBeHidden();
    await expect(queryChip).toBeHidden();
    await expect(page.locator('#categories button[data-category="shops"]')).toHaveAttribute('aria-pressed', 'true');
    const visibleRows = await page.evaluate(() => {
      const categoriesBottom = document.getElementById('categories').getBoundingClientRect().bottom;
      const resultsBottom = document.getElementById('results').getBoundingClientRect().bottom;
      return [...document.querySelectorAll('#results .result')].filter(row => {
        const box = row.getBoundingClientRect();
        return box.top >= categoriesBottom - 1 && box.bottom <= resultsBottom + 1;
      }).length;
    });
    expect(visibleRows).toBeGreaterThanOrEqual(3);

    await setView(page, 'closed');
    await setView(page, 'dock');
    await openInterfaceCard(page);
    await settleCardAt(page, 'peek');
    await expect(chip).toBeHidden();
    await expect(queryChip).toBeHidden();
    await setCardState(page, 'fullscreen');
    await settleCardAt(page, 'fullscreen');
    await expect(chip).toBeHidden();
    await expect(queryChip).toBeHidden();

    // A dock pick stays tied to the list, so closing the card returns there with both chips still hidden.
    await closeInterfaceCard(page);
    await expect(page.locator('#place-card')).toBeHidden();
    snapshot = await interfaceSnapshot(page);
    expect(snapshot.view).toBe('dock');
    expect(snapshot.flipDockScreen).toBe('list');
    await setView(page, 'closed');
    await expect(chip).toBeVisible();
    await expect(queryChip).toBeVisible();

    await page.locator('#active-category-chip-remove').click();
    await expect(chip).toBeHidden();
    await expect(queryChip).toBeVisible();
    expect((await interfaceSnapshot(page)).callbacks.categoryRemoved).toBe(1);
    await expect(page.locator('#categories button[data-category="all"]')).toHaveAttribute('aria-pressed', 'true');

    await page.locator('#query-chip-label').click();
    expect((await interfaceSnapshot(page)).flipDockScreen).toBe('list');
    await expect(page.locator('#results .result')).toHaveCount(6);
    await expect(chip).toBeHidden();
    await expect(queryChip).toBeHidden();

    await setView(page, 'closed');
    await expect(queryChip).toBeVisible();
    const refreshedBeforeClear = (await interfaceSnapshot(page)).callbacks.refreshed;
    await page.locator('#query-chip-remove').click();
    await expect(queryChip).toBeHidden();
    const clearedSnapshot = await interfaceSnapshot(page);
    expect(clearedSnapshot.searchValue).toBe('');
    expect(clearedSnapshot.callbacks.refreshed).toBe(refreshedBeforeClear + 1);
  }
);
