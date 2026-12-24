import {test, expect} from '@playwright/test';
import {
  applyEdit,
  chooseLayer,
  dragFromTo,
  editCorners,
  exportChangeset,
  operationsOn,
  startDrawing,
  tapAt,
  waitForRepaint
} from './city-steps.mjs';
import {at, openFixtureCity, stepsOf} from './fixture-city.mjs';

test.beforeEach(async ({page}) => {
  await openFixtureCity(page);
});

const isPhone = testInfo => testInfo.project.name === 'pages-mobile';
const includesStep = ({after}, expected) =>
  after.geometry.coordinates[0].some(point => String(stepsOf(point)) === String(expected));

test('a contour stops at its neighbours, and a summit must be higher than the contour around it', async ({page}, testInfo) => {
  test.skip(isPhone(testInfo), 'Contours are desk work.');
  await chooseLayer(page, 'relief', [15, 4], 18);
  // The 60 m line cannot be dragged past the 40 m line around it.
  await tapAt(page, [15, 2]);
  await expect(page.locator('#selection-title')).toHaveText('60 m');
  await editCorners(page);
  await dragFromTo(page, [12, 2], [8.5, 1]);
  await page.locator('#mode-done').click();
  await applyEdit(page);

  await startDrawing(page, 'Add summit');
  await tapAt(page, [13, 7]);
  await page.locator('[name="name"]').fill('Small hill');
  await page.locator('[name="ele"]').fill('55');
  await page.locator('#apply-edit').click();
  await expect(page.locator('#edit-problem')).toContainText('higher than 60 m');
  await page.locator('[name="ele"]').fill('71');
  await applyEdit(page);

  const {changeset} = await exportChangeset(page, testInfo);
  const reliefOperations = operationsOn(changeset, 'relief.geojson');
  const contour = reliefOperations.find(({after}) => after.properties.kind === 'contour');
  const [corner] = contour.after.geometry.coordinates;
  // It went as far as the line around it and no further.
  expect(corner[0]).toBeGreaterThan(at(10, 0)[0]);
  expect(corner[0]).toBeLessThan(at(10.2, 0)[0]);
  expect(contour.after.geometry.coordinates.at(-1)).toEqual(corner);
  const summit = reliefOperations.find(({after}) => after.properties.kind === 'summit');
  expect(summit.after.properties).toEqual({
    kind: 'summit',
    name: 'Small hill',
    ele: 71,
    entityId: summit.reference.localId
  });
});

test('an edited canyon edge is drawn at its new place at once, and the published map keeps its own', async ({page}, testInfo) => {
  test.skip(isPhone(testInfo), 'Canyon edges are desk work.');
  await chooseLayer(page, 'relief', [-8, 9], 18);
  await tapAt(page, [-8, 9]);
  await expect(page.locator('#selection-kind')).toHaveText('Canyon edge');
  await editCorners(page);
  await dragFromTo(page, [-7, 9], [-6, 9]);
  await page.locator('#mode-done').click();
  await applyEdit(page);
  await waitForRepaint(page);

  // How the map looks is map-core's alone, so its canyon layers go on showing the released edge.
  const canyonLayers = await page.evaluate(() =>
    window.editorDebug.map.getStyle().layers.filter(({id}) => id.includes('canyon-')).map(({id}) => id)
  );
  expect(canyonLayers).toContain('canyon-rims');
  expect(canyonLayers.every(id => id.startsWith('canyon-'))).toBe(true);

  const {features} = await page.evaluate(() => window.editorDebug.map.getSource('editor-source').getData());
  const rim = features.find(feature => feature.properties.sourceFile === 'canyon-rims.geojson');
  expect(rim).toBeDefined();
  const drawnSteps = rim.geometry.coordinates.map(stepsOf);
  expect(drawnSteps).toContainEqual([-6, 9]);
  expect(drawnSteps).not.toContainEqual([-7, 9]);

  const {changeset} = await exportChangeset(page, testInfo);
  const [edit] = operationsOn(changeset, 'canyon-rims.geojson');
  expect(edit.operation).toBe('modify');
  expect(edit.after.geometry.coordinates.map(stepsOf)).toEqual(drawnSteps);
});

test('a town is renamed and added, and on the phone only towns can be picked', {tag: '@phone'}, async ({page}, testInfo) => {
  await chooseLayer(page, 'settlements', [0, 6], 18);
  await expect(page.locator('#status')).toContainText(isPhone(testInfo) ? '1 objects' : '5 objects');
  await tapAt(page, [-3, 8]);
  await expect(page.locator('#selection-title')).toHaveText('Town');
  await page.locator('[name="place"]').selectOption('city');
  await applyEdit(page);
  await startDrawing(page, 'Add town');
  await tapAt(page, [4, 6]);
  await page.locator('[name="name"]').fill('New village');
  await page.locator('[name="place"]').selectOption('village');
  await applyEdit(page);
  const {changeset} = await exportChangeset(page, testInfo);
  const added = changeset.operations.find(({operation}) => operation === 'add');
  expect(added.after.properties).toEqual({
    kind: 'settlement',
    name: 'New village',
    place: 'village',
    entityId: added.reference.localId
  });
});

test('the area of a settlement is shown, opened from it, reshaped and drawn where there is none', async ({page}, testInfo) => {
  test.skip(isPhone(testInfo), 'Areas need a big screen.');
  await chooseLayer(page, 'settlements', [0, 7], 18);
  await tapAt(page, [-3, 8]);
  await page.getByRole('button', {name: 'Open its area'}).click();
  await expect(page.locator('#selection-kind')).toHaveText('Settlement area');
  await expect(page.getByRole('button', {name: 'Open Town'})).toBeVisible();
  await editCorners(page);
  await dragFromTo(page, [-1, 10], [0, 10]);
  await page.locator('#mode-done').click();
  await applyEdit(page);

  await startDrawing(page, 'Add town');
  await tapAt(page, [4, 8]);
  await page.locator('[name="name"]').fill('New quarter');
  await page.locator('[name="place"]').selectOption('neighbourhood');
  await applyEdit(page);
  await tapAt(page, [4, 8]);
  await expect(page.locator('#selection-kind')).toHaveText('Settlement · neighbourhood');
  await page.getByRole('button', {name: 'Draw its area'}).click();
  for (const corner of [[3, 7], [5, 7], [5, 9]]) await tapAt(page, corner);
  await page.locator('#mode-done').click();
  await applyEdit(page);

  const {changeset} = await exportChangeset(page, testInfo);
  const settlementOperations = operationsOn(changeset, 'settlements.geojson');
  const areas = settlementOperations.filter(({after, before}) => (after ?? before).properties.kind === 'settlement-area');
  const town = settlementOperations.find(({operation, after}) => operation === 'add' && after.properties.kind === 'settlement');
  expect(town.after.properties).toMatchObject({place: 'neighbourhood'});
  expect(includesStep(areas.find(({operation}) => operation === 'modify'), [0, 10])).toBe(true);
  expect(areas.find(({operation}) => operation === 'add').after.properties).toMatchObject({
    kind: 'settlement-area',
    settlementEntityId: town.reference.localId
  });
});

test('a municipality border moves both sides at once', async ({page}, testInfo) => {
  test.skip(isPhone(testInfo), 'Borders need a big screen.');
  await chooseLayer(page, 'settlements', [0, 0], 18);
  // A municipality is known by its line, as its inside is full of other things.
  await tapAt(page, [0, 3]);
  await page.locator('#objects-panel').getByRole('button', {name: /^West/}).click();
  await expect(page.locator('#selection-kind')).toHaveText('Municipality');
  await editCorners(page);
  await dragFromTo(page, [0, 0], [2, 0]);
  await page.locator('#mode-done').click();
  await applyEdit(page);
  await expect(page.locator('#change-count')).toHaveText('2');
  const {changeset} = await exportChangeset(page, testInfo);
  const municipalities = operationsOn(changeset, 'administrative.geojson');
  expect(municipalities.map(({reference}) => reference.entityId)).toEqual(['relation/90', 'relation/91']);
  for (const municipality of municipalities) expect(includesStep(municipality, [2, 0])).toBe(true);
});
