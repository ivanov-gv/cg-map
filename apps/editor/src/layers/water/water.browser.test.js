// Water bugs that need a browser but not the whole app. Each test mounts only the water component through the shared
// harness in tests/e2e/support, so a broken stream or coast is found without the panels and startup of app.js.
import {test, expect} from '@playwright/test';
import {applyEdit, centreOn, dragFromTo, editCorners, operationsOn, tapAt} from '../../../tests/e2e/city-steps.mjs';
import {stepsOf} from '../../../tests/e2e/fixture-city.mjs';
import {openNatureHarness} from '../../../tests/e2e/support/nature-harness.mjs';

test.beforeEach(async ({page}, testInfo) => {
  test.skip(testInfo.project.name === 'pages-mobile', 'The lake and coast gestures are desk work.');
  await openNatureHarness(page, testInfo.project.use.baseURL, 'water');
});

const changesetOf = page => page.evaluate(() => window.natureHarness.exportChangeset());

// Bug: a river keeps its joins as shores move, and the land and the borders on the coast move with the sea.
test('a stream keeps its join with the lake and is reversed, and land and borders follow a moved coast', async ({page}) => {
  await centreOn(page, [-8, 5]);
  const joints = () =>
    page.evaluate(async () => {
      const {features} = await window.editorDebug.map.getSource('editor-joints').getData();
      return features.map(({properties}) => properties.status).sort();
    });
  await expect.poll(joints).toEqual(['deadEnd', 'joined']);

  // The upper shore of the lake moves down; the stream that ended on it still does.
  await tapAt(page, [-7, 3.5]);
  await editCorners(page);
  await tapAt(page, [-6, 5]);
  await dragFromTo(page, [-6, 5], [-6, 3.5]);
  await page.locator('#mode-done').click();
  await applyEdit(page);
  // The lake, the land around it and the stream.
  await expect(page.locator('#change-count')).toHaveText('3');

  // The stream now runs to the nearest point of the new shore.
  await tapAt(page, [-8.53, 6.5]);
  await expect(page.locator('#inspector-extras')).toContainText('Flows into Town lake');
  await page.getByRole('button', {name: 'Reverse flow'}).click();
  await expect(page.locator('#inspector-extras')).toContainText('Flows into nothing yet');
  await applyEdit(page);

  await centreOn(page, [-600, 0]);
  await tapAt(page, [-601, 1]);
  await expect(page.locator('#selection-kind')).toHaveText('Sea');
  await editCorners(page);
  await dragFromTo(page, [-600, 0], [-597, 0]);
  await page.locator('#mode-done').click();
  await applyEdit(page);

  const {operations} = await changesetOf(page);
  const changed = (filename, entityId) =>
    operationsOn({operations}, filename).find(({reference}) => reference.entityId === entityId);
  const stream = changed('surface.geojson', 'way/61');
  expect(stepsOf(stream.after.geometry.coordinates[1]), 'the stream is reversed').toEqual([-9, 8]);
  const coastPoints = changed('surface.geojson', 'derived:ocean').after.geometry.coordinates[0];
  const moved = coastPoints.find(point => stepsOf(point)[0] > -599);
  expect(moved, 'the coast is moved').toBeDefined();
  const followers = [
    ['surface.geojson', 'derived:land'],
    ['administrative.geojson', 'relation/90'],
    ['administrative.geojson', 'relation/1']
  ];
  for (const [filename, entityId] of followers) {
    const outline = JSON.stringify(changed(filename, entityId)?.after.geometry.coordinates);
    expect(outline, `${entityId} follows the coast`).toContain(JSON.stringify(moved));
  }
});
