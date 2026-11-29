import {test, expect} from '@playwright/test';
import {
  failLocationFix,
  locationSnapshot,
  openLocationHarness,
  setLocationFix
} from '../../tests/e2e/support/location-harness.mjs';

const FIRST_FIX = {latitude: 42.4411, longitude: 19.2627, accuracy: 18};
const SECOND_FIX = {latitude: 42.4511, longitude: 19.2727, accuracy: 15};

test('a first fix renders its status and both position features @desktop', async ({page}, testInfo) => {
  await openLocationHarness(page, testInfo.project.use.baseURL, {hasExploredMap: false});
  await expect(page.locator('#position-badge')).toHaveAttribute('data-state', 'acquiring');

  await setLocationFix(page, FIRST_FIX);

  await expect(page.locator('#position-status')).toHaveText('You are here · ±18 m');
  await expect(page.locator('#position-action')).toHaveAttribute(
    'aria-label',
    'Follow your location. You are here · ±18 m'
  );
  await expect.poll(async () => (await locationSnapshot(page)).positionFeatures).toEqual([
    {part: 'accuracy', state: 'live', geometryType: 'Polygon', coordinates: null},
    {part: 'position', state: 'live', geometryType: 'Point', coordinates: [19.2627, 42.4411]}
  ]);
  expect(await locationSnapshot(page)).toMatchObject({
    center: [19.2627, 42.4411],
    automaticCameraMoves: 1
  });
});

test('following starts before a fix and tracks subsequent fixes @desktop', async ({page}, testInfo) => {
  await openLocationHarness(page, testInfo.project.use.baseURL);
  const positionAction = page.locator('#position-action');

  await positionAction.click();
  await expect(positionAction).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'true');

  await setLocationFix(page, FIRST_FIX);
  await expect.poll(async () => (await locationSnapshot(page)).center).toEqual([19.2627, 42.4411]);

  await setLocationFix(page, SECOND_FIX);
  await expect.poll(async () => (await locationSnapshot(page)).center).toEqual([19.2727, 42.4511]);
});

test('following starts on a live fix and tracks changed coordinates @desktop', async ({page}, testInfo) => {
  await openLocationHarness(page, testInfo.project.use.baseURL, {hasExploredMap: true});
  await setLocationFix(page, FIRST_FIX);
  await expect(page.locator('#position-badge')).toHaveAttribute('data-state', 'live');
  expect((await locationSnapshot(page)).center).toEqual([19.26, 42.437]);

  await page.locator('#position-action').click();
  await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'true');
  await expect.poll(async () => (await locationSnapshot(page)).center).toEqual([19.2627, 42.4411]);

  await setLocationFix(page, SECOND_FIX);
  await expect.poll(async () => (await locationSnapshot(page)).center).toEqual([19.2727, 42.4511]);
});

test('a second click stops following future fixes @desktop', async ({page}, testInfo) => {
  await openLocationHarness(page, testInfo.project.use.baseURL, {hasExploredMap: true});
  const positionAction = page.locator('#position-action');
  await setLocationFix(page, FIRST_FIX);
  await expect(page.locator('#position-badge')).toHaveAttribute('data-state', 'live');
  expect((await locationSnapshot(page)).center).toEqual([19.26, 42.437]);

  await positionAction.click();
  await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'true');
  await expect.poll(async () => (await locationSnapshot(page)).center).toEqual([19.2627, 42.4411]);

  await positionAction.click();
  await expect(positionAction).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'false');
  const stoppedCenter = (await locationSnapshot(page)).center;

  await setLocationFix(page, SECOND_FIX);

  expect((await locationSnapshot(page)).center).toEqual(stoppedCenter);
});

test('a denied permission explains how to recover without starting follow @desktop', async ({page}, testInfo) => {
  await openLocationHarness(page, testInfo.project.use.baseURL, {permission: 'denied', hasExploredMap: true});

  await expect(page.locator('#position-badge')).toHaveAttribute('data-state', 'denied');
  await expect(page.locator('#position-status')).toHaveText('Location blocked in browser settings');
  await page.locator('#position-action').click();

  await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'false');
  await expect(page.locator('#error')).toBeVisible();
  await expect(page.locator('#error-text')).toHaveText('Location blocked in browser settings');
});

test('dismissing the permission prompt stops follow and explains the prompt @desktop', async ({page}, testInfo) => {
  await openLocationHarness(page, testInfo.project.use.baseURL, {permission: 'prompt', hasExploredMap: true});
  await expect(page.locator('#position-badge')).toHaveAttribute('data-state', 'prompt');

  await page.locator('#position-action').click();
  await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'true');
  await failLocationFix(page, {code: 1, message: 'Permission dismissed'});

  await expect(page.locator('#position-badge')).toHaveAttribute('data-following', 'false');
  await expect(page.locator('#position-status')).toHaveText('Allow location to see where you are');
  await expect(page.locator('#error-text')).toHaveText('Allow location to see where you are');
});