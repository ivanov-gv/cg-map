// Green bugs that need a browser but not the whole app. Each test mounts only the green component through the shared
// harness in tests/e2e/support, so a broken park is found without the panels and startup of app.js.
import {test, expect} from '@playwright/test';
import {applyEdit, centreOn, operationsOn, startDrawing, tapAt} from '../../../tests/e2e/city-steps.mjs';
import {openNatureHarness} from '../../../tests/e2e/support/nature-harness.mjs';

test.beforeEach(async ({page}, testInfo) => {
  test.skip(testInfo.project.name === 'pages-mobile', 'The park hole and area drawing are desk work.');
  await openNatureHarness(page, testInfo.project.use.baseURL, 'green');
});

const changesetOf = page => page.evaluate(() => window.natureHarness.exportChangeset());

// Bug: a park can gain a hole, take it back, and keep the second hole through Apply; a drawn area keeps its kind.
test('a park gets a hole and loses it again, and a new area is drawn', async ({page}) => {
  await centreOn(page, [3, -3]);
  await tapAt(page, [4, -3]);
  await expect(page.locator('#selection-title')).toHaveText('Town park');
  const cutHole = async () => {
    await page.getByRole('button', {name: 'Cut a hole'}).click();
    for (const corner of [[3, -4], [4, -4], [4, -3.5]]) await tapAt(page, corner);
    await tapAt(page, [3, -4]);
  };
  await cutHole();
  await expect(page.locator('#edit-facts')).toContainText('Holes 1');
  await expect(page.locator('#edit-facts')).toContainText('−');
  await page.getByRole('button', {name: 'Remove hole 1'}).click();
  await expect(page.locator('#edit-facts')).toContainText('Holes 0');
  await cutHole();
  await applyEdit(page);

  await startDrawing(page, 'Draw area');
  for (const corner of [[-2, -4], [0, -4], [0, -2]]) await tapAt(page, corner);
  await page.locator('#mode-done').click();
  await page.locator('[name="kind"]').selectOption('meadow');
  await applyEdit(page);

  const {operations} = await changesetOf(page);
  const park = operationsOn({operations}, 'green-areas.geojson').find(({operation}) => operation === 'modify');
  const meadow = operationsOn({operations}, 'green-areas.geojson').find(({operation}) => operation === 'add');
  expect(park, 'the park is modified').toBeDefined();
  expect(park.after.geometry.coordinates).toHaveLength(2);
  expect(meadow, 'the new area is added').toBeDefined();
  expect(meadow.after.properties).toEqual({kind: 'meadow', entityId: meadow.reference.localId});
});
