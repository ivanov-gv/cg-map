import {test, expect} from '@playwright/test';
import {
  applyEdit,
  chooseLayer,
  exportChangeset,
  operationsOn,
  startDrawing,
  tapAt
} from '../tests/e2e/city-steps.mjs';
import {openFixtureCity, stepsOf} from '../tests/e2e/fixture-city.mjs';

test.beforeEach(async ({page}, testInfo) => {
  test.skip(testInfo.project.name === 'pages-mobile', 'The phone differences are in layers.spec.');
  await openFixtureCity(page);
  await chooseLayer(page, 'buildings');
});

test('a building is drawn, described, given an entrance and a place, and exported whole', async ({page}, testInfo) => {
  await startDrawing(page, 'Draw building');
  for (const corner of [[1, -3], [3, -3], [3, -1], [1, -1]]) await tapAt(page, corner);
  await page.locator('#mode-done').click();
  await expect(page.locator('#inspector-extras')).toContainText('Not on the map until you apply it');
  await page.locator('[data-list-for="building:levels"]').selectOption('3');
  await page.locator('[data-list-for="start_date"]').selectOption({label: 'Other…'});
  await page.locator('[name="start_date"]').fill('2024');
  await page.getByRole('button', {name: 'Add address'}).click();
  await page.keyboard.type('16');
  await applyEdit(page);
  await expect(page.locator('#change-count')).toHaveText('1');
  await expect(page.locator('#review-problems')).toBeEmpty();

  await tapAt(page, [2, -2]);
  await page.getByRole('button', {name: 'Add entrance'}).click();
  // Below the building: the door goes to the nearest point of the outline.
  await tapAt(page, [2, -3.6]);
  await expect(page.locator('[name="ref"]')).toHaveValue('1');
  await page.locator('[name="opens_onto"]').selectOption('courtyard');
  await applyEdit(page);

  await tapAt(page, [2, -2]);
  await page.getByRole('button', {name: 'Add place'}).click();
  await page.locator('[name="name"]').fill('New barber');
  await page.getByLabel('What it is', {exact: true}).selectOption({label: 'Other shop…'});
  await page.getByLabel('What it is, in other words').fill('hairdresser');
  await applyEdit(page);
  await tapAt(page, [2.4, -1.4]);
  await expect(page.locator('#inspector-extras')).toContainText('Entrances · 1');
  await expect(page.locator('#inspector-extras')).toContainText('New barber');
  await page.locator('#cancel-edit').click();

  // The whole app still saves its draft and comes back in Browse after a reload.
  await page.reload();
  await expect(page.locator('#status')).toContainText('Browse');
  await chooseLayer(page, 'buildings');

  const {changeset} = await exportChangeset(page, testInfo);
  const buildingOperations = operationsOn(changeset, 'buildings.geojson');
  const [building, entrance] = ['building', 'entrance'].map(kind =>
    buildingOperations.find(({after}) => after.properties.kind === kind)
  );
  expect(buildingOperations).toHaveLength(2);
  const [place] = operationsOn(changeset, 'places.geojson');
  const buildingEntityId = building.reference.localId;
  expect(building.after.properties).toMatchObject({
    entityId: buildingEntityId,
    'building:levels': '3',
    start_date: '2024',
    'addr:housenumber': '16'
  });
  // The map shows the number there.
  expect(stepsOf(building.after.properties.labelPoint)).toEqual([2, -2]);
  expect(entrance.after.properties).toMatchObject({buildingEntityId, opens_onto: 'courtyard'});
  expect(stepsOf(entrance.after.geometry.coordinates)).toEqual([2, -3]);
  // The outline has a corner where its entrance stands.
  expect(building.after.geometry.coordinates[0].map(stepsOf)).toContainEqual([2, -3]);
  expect(place.after.properties).toMatchObject({buildingEntityId, name: 'New barber', shop: 'hairdresser'});
});
