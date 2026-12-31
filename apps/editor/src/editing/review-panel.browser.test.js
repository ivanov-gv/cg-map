// Review-panel behaviour that needs a browser but not the whole app. The test mounts the panel with a sketch saved by a
// field device; app.js, the source bundle and the basemap archive are not loaded.
import {test, expect} from '@playwright/test';
import {openReviewHarness, savedSketch} from '../../tests/e2e/support/review-harness.mjs';

test('a saved sketch waits in Changes and opens through its callback', async ({page}, testInfo) => {
  await openReviewHarness(page, testInfo.project.use.baseURL);
  await expect(page.locator('#field-items-heading')).toBeVisible();
  await expect(page.locator('#field-items li')).toHaveCount(1);
  await expect(page.locator('#field-items')).toContainText('New · Water');
  await expect(page.locator('#field-items')).toContainText('Pond beside the path');
  // A sketch is worth handing over on its own: the changeset carries it to whoever draws it at the desk.
  await expect(page.locator('#export-changeset')).toBeEnabled();

  await page.locator('#field-items').getByRole('button', {name: /Water/}).click();
  await expect(page.locator('#chosen-item')).toHaveText(savedSketch.id);
  await expect(page.locator('#field-items li')).toHaveCount(1);
  const draft = await page.evaluate(() => window.reviewHarness.exportDraft());
  expect(draft.files).toEqual({});
  expect(draft.fieldItems.map(({id}) => id)).toEqual([savedSketch.id]);
});
