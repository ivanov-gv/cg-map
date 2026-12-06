// Water bugs that need a browser but not the whole app. Each test mounts only the water component through the shared
// harness in tests/e2e/support, so a broken stream or coastline is found without the panels and startup of app.js.
import {test, expect} from '@playwright/test';
import {applyEdit, centreOn, dragFromTo, editCorners, operationsOn, tapAt} from '../../../tests/e2e/city-steps.mjs';
import {stepsOf} from '../../../tests/e2e/fixture-city.mjs';
import {openNatureHarness} from '../../../tests/e2e/support/nature-harness.mjs';

test.beforeEach(async ({page}, testInfo) => {
  test.skip(testInfo.project.name === 'pages-mobile', 'The lake and coast gestures are desk work.');
  await openNatureHarness(page, testInfo.project.use.baseURL, 'water');
});

const changesetOf = page => page.evaluate(() => window.natureHarness.exportChangeset());

// Bug: moving a shore takes a river's mouth with it, reversing the river changes where it flows, and moving the coast
// takes the sea, country, border and municipality with it in one step.
test('a stream keeps its join with the lake and is reversed, and the sea follows a moved coastline', async ({page}) => {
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
  await expect(page.locator('#selection-kind')).toHaveText('Coastline');
  await editCorners(page);
  await dragFromTo(page, [-600, 0], [-597, 0]);
  await page.locator('#mode-done').click();
  await applyEdit(page);

  const {operations} = await changesetOf(page);
  const waterOperations = operationsOn({operations}, 'water.geojson');
  const stream = waterOperations.find(({reference}) => reference.entityId === 'way/61');
  expect(stream, 'the stream is reversed').toBeDefined();
  expect(stepsOf(stream.after.geometry.coordinates[1])).toEqual([-9, 8]);
  const coast = waterOperations.find(({reference}) => reference.entityId === 'way/62');
  expect(coast, 'the coast is moved').toBeDefined();
  const [, movedPoint] = coast.after.geometry.coordinates;
  expect(stepsOf(movedPoint)[0]).toBeGreaterThan(-599);
  const isFollowing = ({after}) => JSON.stringify(after.geometry.coordinates).includes(JSON.stringify(movedPoint));
  for (const [filename, entityId] of [
    ['water.geojson', 'derived:ocean'],
    ['land.geojson', 'relation/1'],
    ['border-edges.geojson', 'derived:edge-2'],
    ['municipalities.geojson', 'relation/90']
  ]) {
    const operation = operationsOn({operations}, filename).find(({reference}) => reference.entityId === entityId);
    expect(operation, `${filename} ${entityId}`).toBeDefined();
    expect(isFollowing(operation), filename).toBe(true);
  }
});
