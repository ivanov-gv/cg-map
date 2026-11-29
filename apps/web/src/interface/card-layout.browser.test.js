import {test, expect} from '@playwright/test';
import {
  clearInterfaceKeyboard,
  interfaceSnapshot,
  openInterfaceCard,
  openInterfaceHarness,
  setInterfaceKeyboard,
  tapInterfaceEmptyMap
} from '../../tests/e2e/support/interface-harness.mjs';

const boxOf = locator =>
  locator.evaluate(element => {
    const {x, y, width, height} = element.getBoundingClientRect();
    return {x, y, width, height};
  });

const areaOf = page => page.evaluate(() => window.interfaceHarness.mapArea());

async function settleCardAt(page, state) {
  await expect(page.locator('#place-card')).toHaveAttribute('data-state', state);
  await expect
    .poll(() => page.locator('#place-card').evaluate(element => element.getAnimations().length))
    .toBe(0);
}

// Old interface.spec.mjs case 337: the harness owns layout, keyboard and selection; the map-point half stays in e2e.
test(
  'phone categories stay above scrolling results while the keyboard and compact strip resize the free map @phone @phone-only',
  async ({page}, testInfo) => {
    await openInterfaceHarness(page, testInfo.project.use.baseURL, {resultCount: 30, query: 'Cafe'});
    await page.locator('#search').click();

    expect((await interfaceSnapshot(page)).view).toBe('search');
    await expect(page.locator('#search-bubble')).toBeVisible();
    await expect(page.locator('#results .result')).toHaveCount(30);
    const bubble = await boxOf(page.locator('#search-bubble'));
    const list = await boxOf(page.locator('#results'));
    const row = await boxOf(page.locator('#results .result').first());
    expect(bubble.height).toBeLessThanOrEqual(420);
    expect(bubble.y + bubble.height).toBeCloseTo(420, 0);
    expect(row.height).toBeGreaterThanOrEqual(76);
    expect(list.height).toBeGreaterThan(250);

    const categories = await boxOf(page.locator('#categories'));
    await page.locator('#results').evaluate(element => {
      element.scrollTop = 250;
    });
    await expect
      .poll(() => page.locator('#results').evaluate(element => element.scrollTop))
      .toBeGreaterThan(0);
    expect(await boxOf(page.locator('#categories'))).toEqual(categories);

    // A keyboard replaces half the visible viewport; the header and its fixed category row keep their place.
    await setInterfaceKeyboard(page, 420);
    expect((await interfaceSnapshot(page)).keyboardInset).toBe('420px');
    await expect
      .poll(async () => {
        const box = await boxOf(page.locator('#search-bubble'));
        return box.y + box.height;
      })
      .toBeCloseTo(210, 0);
    expect(await boxOf(page.locator('#categories'))).toEqual(categories);
    await clearInterfaceKeyboard(page);
    await expect
      .poll(async () => {
        const box = await boxOf(page.locator('#search-bubble'));
        return box.y + box.height;
      })
      .toBeCloseTo(420, 0);

    const fullResultsArea = await areaOf(page);
    await tapInterfaceEmptyMap(page);
    await expect(page.locator('#search-bubble')).toBeHidden();
    await expect(page.locator('#results-strip')).toBeVisible();
    await expect(page.locator('#results-strip-label')).toHaveText('All · “Cafe”');
    const compactArea = await areaOf(page);
    expect(compactArea.top).toBeLessThan(fullResultsArea.top - 200);

    await page.locator('#results-strip').click();
    await expect(page.locator('#search-bubble')).toBeVisible();
    await page.locator('#results .result').first().click();
    await expect(page.locator('#place-name')).toHaveText('Cafe 1');
    await settleCardAt(page, 'peek');
    expect((await areaOf(page)).bottom).toBeLessThan(compactArea.bottom);
  }
);

// Old interface.spec.mjs cases 484, 522 and 2070: one joined panel, a centred card and a stable dock beside it.
test(
  'desktop one-result panel sits above a centred floating card that stays open when search is focused @desktop',
  async ({page}, testInfo) => {
    const viewport = page.viewportSize();
    await openInterfaceHarness(page, testInfo.project.use.baseURL, {resultCount: 1});
    await page.locator('#search').click();
    await page.locator('#search').fill('Cafe');

    const panel = page.locator('#desktop-search-panel');
    await expect(panel).toBeVisible();
    await expect(panel.locator('.result')).toHaveCount(1);
    const bar = await boxOf(page.locator('.search-bar'));
    const panelBox = await boxOf(panel);
    const categories = await boxOf(panel.locator('#categories'));
    const row = await boxOf(panel.locator('.result').first());
    expect(panelBox.y).toBeCloseTo(bar.y + bar.height, 0);
    // The joined panel ends at its content, not at the dock's full height.
    expect(panelBox.height - (categories.height + row.height)).toBeGreaterThanOrEqual(0);
    expect(panelBox.height - (categories.height + row.height)).toBeLessThanOrEqual(2);
    expect(await panel.evaluate(element => getComputedStyle(element).borderBottomLeftRadius)).toBe('15px');

    await panel.locator('.result').first().click();
    await expect(page.locator('#place-card')).toBeVisible();
    await expect
      .poll(async () => {
        const card = await boxOf(page.locator('#place-card'));
        return Math.abs(card.x - (viewport.width - card.width) / 2);
      })
      .toBeLessThan(1);
    const card = await boxOf(page.locator('#place-card'));
    expect(viewport.width - (card.x + card.width)).toBeCloseTo(card.x, 0);
    expect(card.y + card.height).toBeCloseTo(viewport.height - 20, 0);
    const panelAfterCard = await boxOf(panel);
    expect(panelAfterCard.y + panelAfterCard.height).toBeLessThan(card.y - 16);
    const cardCentre = await page.evaluate(
      ({x, y}) => document.elementFromPoint(x, y)?.closest('#place-card') !== null,
      {x: card.x + card.width / 2, y: card.y + card.height / 2}
    );
    expect(cardCentre).toBe(true);

    await page.evaluate(() => window.interfaceHarness.setView('dock'));
    expect((await interfaceSnapshot(page)).view).toBe('dock');
    await expect(page.locator('#dock-content')).toBeVisible();
    const dock = await boxOf(page.locator('.sidebar'));
    const cardBesideDock = await boxOf(page.locator('#place-card'));
    expect(viewport.width - (cardBesideDock.x + cardBesideDock.width)).toBeCloseTo(
      cardBesideDock.x - dock.x - dock.width,
      0
    );
    expect(await page.locator('#place-card').evaluate(element => getComputedStyle(element).overflowY)).toBe('hidden');
    expect(
      await page.locator('#card-layout').evaluate(element => getComputedStyle(element).overflowY)
    ).toBe('auto');

    // Old case 2200: focusing the field refreshes results without discarding the chosen place.
    await page.locator('#search').focus();
    await expect(page.locator('#place-card')).toBeVisible();
    expect((await interfaceSnapshot(page)).view).toBe('dock');
    await page.evaluate(() => window.interfaceHarness.setView('closed'));
    await page.locator('#search').focus();
    await expect(page.locator('#place-card')).toBeVisible();
    expect((await interfaceSnapshot(page)).cardHidden).toBe(false);
  }
);

// Old interface.spec.mjs case 645: the floating frame stays put while its own content scrolls.
test('desktop card scrolls its inner layout without moving the frame or page @desktop', async ({page}, testInfo) => {
  await openInterfaceHarness(page, testInfo.project.use.baseURL);
  await openInterfaceCard(page, {tall: true});
  await expect(page.locator('#place-card')).toBeVisible();

  const card = page.locator('#place-card');
  const layout = page.locator('#card-layout');
  const overflow = await layout.evaluate(element => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight
  }));
  expect(overflow.scrollHeight).toBeGreaterThan(overflow.clientHeight);
  await layout.evaluate(element => {
    element.scrollTop = 80;
  });
  await expect.poll(() => layout.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  expect(await card.evaluate(element => element.scrollTop)).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollTop)).toBe(0);

  const cardBox = await boxOf(card);
  const close = await boxOf(page.locator('#close-place'));
  expect(close.x + close.width).toBeLessThanOrEqual(cardBox.x + cardBox.width);
  expect(close.y).toBeGreaterThanOrEqual(cardBox.y);
  expect(close.y + close.height).toBeLessThanOrEqual(cardBox.y + cardBox.height);
});
