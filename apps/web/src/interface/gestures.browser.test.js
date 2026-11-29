// Card gesture cases for the real interface module. The harness supplies real DOM, CSS and touch/wheel events, so the
// phone steps, Flip wheel rule and throttle are judged without MapLibre or the rest of the application.
import {test, expect} from '@playwright/test';
import {
  flickInterfaceCard,
  holdInterfaceCardDrag,
  interfaceSnapshot,
  openInterfaceHarness,
  openInterfaceCard,
  releaseInterfaceCardDrag,
  setInterfaceViewport,
  swipeInterfaceCard,
  wheelOverInterfaceCard
} from '../../tests/e2e/support/interface-harness.mjs';

const FLIP_VIEWPORT = {width: 340, height: 250};
const RESULT_COUNT = 6;
// One beat past the 600 ms throttle in gestures.js; this wait is the input rule under test, not state synchronization.
const WHEEL_GESTURE_GAP_MILLISECONDS = 650;

async function openPhoneResultCard(page, baseURL) {
  await openInterfaceHarness(page, baseURL, {resultCount: RESULT_COUNT});
  await page.locator('#menu-toggle').click();
  await openInterfaceCard(page, {returnRowId: 'node/1'});
  await expect(page.locator('#place-card')).toHaveAttribute('data-state', 'peek');
}

async function openFlipResultCard(page, baseURL) {
  await openInterfaceHarness(page, baseURL, {resultCount: RESULT_COUNT});
  await setInterfaceViewport(page, FLIP_VIEWPORT, 'flip');
  await page.locator('#menu-toggle').click();
  await openInterfaceCard(page, {returnRowId: 'node/1'});
  await expect(page.locator('#place-card')).toHaveAttribute('data-state', 'peek');
}

async function expectCardState(page, state) {
  const card = page.locator('#place-card');
  await expect(card).toHaveAttribute('data-state', state);
  await expect.poll(() => card.evaluate(element => element.getAnimations().length)).toBe(0);
}

async function wheelBurst(page, deltaY) {
  for (let event = 0; event < 6; event += 1) await wheelOverInterfaceCard(page, deltaY);
}

test('Flip wheel input leaves its two-step card alone @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  // Old case 1070. Buttons still step the card; a wheel never does.
  await openFlipResultCard(page, testInfo.project.use.baseURL);
  const menu = page.locator('#menu-toggle');

  await wheelOverInterfaceCard(page, -220);
  await expectCardState(page, 'peek');
  await page.locator('#card-handle').click();
  await expectCardState(page, 'fullscreen');

  await wheelOverInterfaceCard(page, 220);
  await expectCardState(page, 'fullscreen');
  await menu.click();
  await expectCardState(page, 'peek');

  await wheelOverInterfaceCard(page, 220);
  await expectCardState(page, 'peek');
  expect((await interfaceSnapshot(page)).callbacks.swipedAway).toBe(0);
});

test('one wheel burst changes the phone card state only once @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  // Old case 1529. The throttle keeps a trackpad burst from skipping card steps.
  await openPhoneResultCard(page, testInfo.project.use.baseURL);

  await wheelBurst(page, 40);
  await expectCardState(page, 'full');
  await page.waitForTimeout(WHEEL_GESTURE_GAP_MILLISECONDS);

  await wheelBurst(page, -40);
  await expectCardState(page, 'peek');
  await page.waitForTimeout(WHEEL_GESTURE_GAP_MILLISECONDS);

  await wheelBurst(page, -40);
  await expect(page.locator('#place-card')).toBeHidden();
  expect((await interfaceSnapshot(page)).callbacks.swipedAway).toBe(1);
});

test('phone card steps follow slow pulls and fast flicks @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  // Groups the harness card-gesture cases: a pull steps, a short flick steps, and the held rectangle follows the finger.
  await openPhoneResultCard(page, testInfo.project.use.baseURL);
  const card = page.locator('#place-card');

  await swipeInterfaceCard(page, -160);
  await expectCardState(page, 'full');
  await flickInterfaceCard(page, 20);
  await expectCardState(page, 'peek');

  const resting = await card.boundingBox();
  const touch = await holdInterfaceCardDrag(page, -120);
  try {
    const lifted = await card.boundingBox();
    expect(lifted.y).toBeLessThan(resting.y);
    expect(lifted.height).toBeGreaterThan(resting.height);
    expect(await card.evaluate(element => element.style.maxHeight)).toBe('none');
  } finally {
    await releaseInterfaceCardDrag(touch);
    await touch.detach();
  }
  await expectCardState(page, 'full');

  await swipeInterfaceCard(page, 140, {fromHeader: false});
  await expectCardState(page, 'peek');
  await swipeInterfaceCard(page, 60);
  await expect(card).toBeHidden();
  const snapshot = await interfaceSnapshot(page);
  expect(snapshot.callbacks.swipedAway).toBe(1);
  expect(snapshot.view).toBe('search');
});
