// Water bugs that need a browser but not the whole app. Each test mounts only the water component through the shared
// harness in tests/e2e/support, so a broken stream or coastline is found without the panels and startup of app.js.
import {test, expect} from '@playwright/test';
import {applyEdit, centreOn, dragFromTo, editCorners, operationsOn, tapAt} from '../../../tests/e2e/city-steps.mjs';
import {stepsOf} from '../../../tests/e2e/fixture-city.mjs';
import {openNatureHarness} from '../../../tests/e2e/support/nature-harness.mjs';

test.beforeEach(async ({page}, testInfo) => {
  test.skip(testInfo.project.name === 'pages-mobile', 'The lake and coast gestures are desk work.');
  await openNatureHarness(page, testInfo.project.use.baseURL, 'surface');
});

const changesetOf = page => page.evaluate(() => window.natureHarness.exportChangeset());

// Bug: a river keeps its joins as shores move, and shared land and municipality boundaries move with the sea.
test('a stream keeps its join with the lake and is reversed, and the sea follows a moved land boundary', async ({page}) => {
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
  await expect(page.locator('#change-count')).toHaveText('2');

  // The stream now runs to the nearest point of the new shore.
  await tapAt(page, [-8.53, 6.5]);
  await expect(page.locator('#inspector-extras')).toContainText('Flows into Town lake');
  await page.getByRole('button', {name: 'Reverse flow'}).click();
  await expect(page.locator('#inspector-extras')).toContainText('Flows into nothing yet');
  await applyEdit(page);

  await centreOn(page, [-600, 0]);
  await tapAt(page, [-600, 1]);
  await expect(page.locator('#selection-kind')).toHaveText('Land');
  await editCorners(page);
  await dragFromTo(page, [-600, 0], [-597, 0]);
  await page.locator('#mode-done').click();
  await applyEdit(page);

  const {operations} = await changesetOf(page);
  const surfaceOperations = operationsOn({operations}, 'surface.geojson');
  const stream = surfaceOperations.find(({reference}) => reference.entityId === 'way/61');
  expect(stream, 'the stream is reversed').toBeDefined();
  expect(stepsOf(stream.after.geometry.coordinates[1])).toEqual([-9, 8]);
  const land = surfaceOperations.find(({reference}) => reference.entityId === 'relation/1');
  expect(land, 'the land boundary is moved').toBeDefined();
  const movedPoint = land.after.geometry.coordinates[0][4];
  expect(stepsOf(movedPoint)[0]).toBeGreaterThan(-599);
  const sea = surfaceOperations.find(({reference}) => reference.entityId === 'derived:ocean');
  expect(sea, 'the sea follows the land').toBeDefined();
  expect(JSON.stringify(sea.after.geometry.coordinates)).toContain(JSON.stringify(movedPoint));
  const municipality = operationsOn({operations}, 'administrative.geojson').find(
    ({reference}) => reference.entityId === 'relation/90'
  );
  expect(municipality, 'the municipality boundary follows the land').toBeDefined();
  expect(JSON.stringify(municipality.after.geometry.coordinates)).toContain(JSON.stringify(movedPoint));
});
