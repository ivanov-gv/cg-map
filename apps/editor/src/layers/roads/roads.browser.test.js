// Roads bugs that need a browser but not the whole app. Each test mounts only roads and junctions through the shared
// harness in tests/e2e/support, so a broken component is found without the panels and startup of app.js.
import {test, expect} from '@playwright/test';
import {
  applyEdit,
  centreOn,
  dragFromTo,
  editCorners,
  operationsOn,
  tapAt
} from '../../../tests/e2e/city-steps.mjs';
import {waitForRepaint} from '../../../tests/e2e/map-steps.mjs';
import {stepsOf} from '../../../tests/e2e/fixture-city.mjs';
import {openRoadsHarness} from '../../../tests/e2e/support/roads-harness.mjs';

test.beforeEach(async ({page}, testInfo) => {
  test.skip(testInfo.project.name === 'pages-mobile', 'The road graph and joining are desk work.');
  await openRoadsHarness(page, testInfo.project.use.baseURL);
});

const statusesOnMap = page =>
  page.evaluate(async () => {
    const {features} = await window.editorDebug.map.getSource('editor-joints').getData();
    return features.map(({properties}) => properties.status).sort();
  });

const jointCoordinatesOnMap = async page => {
  const coordinates = await page.evaluate(async () => {
    const {features} = await window.editorDebug.map.getSource('editor-joints').getData();
    return features.map(({geometry}) => geometry.coordinates);
  });
  return coordinates.map(stepsOf).sort(([eastA, northA], [eastB, northB]) => eastA - eastB || northA - northB);
};

const shapesIn = (page, source) =>
  page.evaluate(async name => {
    const {features} = await window.editorDebug.map.getSource(name).getData();
    return features.map(({geometry}) => geometry.coordinates);
  }, source);

const changesetOf = page => page.evaluate(() => window.roadsHarness.exportChangeset());
const clickCountOf = page => page.evaluate(() => window.roadsHarness.clickCount());

// Bug: changing access, kind and furniture edits must stay one step with the road, and an open edit must not be lost when
// the junction at its end opens.
test('a road gets its access, and its ends open the junctions they are at', async ({page}) => {
  await tapAt(page, [-3, 0]);
  await expect(page.locator('.end-row')).toHaveText([/A.*Dead end/s, /B.*Joins Side street/s]);
  await page.locator('[name="motor_vehicle"]').selectOption('no');
  await page.getByText('More', {exact: true}).click();
  await page.locator('[name="smoothness"]').selectOption('very_bad');
  await page.locator('[name="kind"]').selectOption('pedestrian');
  // An open edit is not lost to a look at the junction.
  await page.getByRole('button', {name: 'Open the junction at B'}).click();
  await expect(page.locator('#edit-problem')).toContainText('Apply or Cancel');
  await applyEdit(page);
  await tapAt(page, [-3, 0]);
  await page.getByRole('button', {name: 'Open the junction at B'}).click();
  await expect(page.locator('#selection-kind')).toHaveText('Junction');
  await page.getByLabel('What stands here').selectOption('traffic_signals');
  await applyEdit(page);
  const changeset = await changesetOf(page);
  const roadOperations = operationsOn(changeset, 'roads.geojson');
  const road = roadOperations.find(({reference}) => reference.entityId === 'way/30');
  const light = roadOperations.find(({after}) => after.properties.kind === 'junction');
  expect(road.after.properties).toMatchObject({kind: 'pedestrian', motor_vehicle: 'no', smoothness: 'very_bad'});
  expect(light.after.properties).toMatchObject({kind: 'junction', junctionKind: 'traffic_signals'});
  expect(stepsOf(light.after.geometry.coordinates)).toEqual([6, 0]);
  expect(road.after.properties.endNode).toBe(light.after.properties.entityId);
});

// Bug: joint status and turn rules must agree with the road graph, and Undo must take back a whole shared step.
test('joints are shown, and a junction is opened, given a turn rule, disconnected and joined again', async ({page}) => {
  await centreOn(page, [0, 0], 17.5);
  await expect
    .poll(() => statusesOnMap(page))
    .toEqual(['deadEnd', 'deadEnd', 'deadEnd', 'deadEnd', 'joined', 'passing']);
  await centreOn(page, [5, 2]);
  await tapAt(page, [6, 0]);
  await expect(page.locator('#selection-title')).toHaveText('Main street × Side street');
  await page.getByText('From Main street, west').click();
  await page.getByLabel(/Left onto Side street/).uncheck();
  await applyEdit(page);
  await tapAt(page, [6, 0]);
  await page.getByText('From Main street, west').click();
  await expect(page.getByLabel(/Left onto Side street/)).not.toBeChecked();
  const changeset = await changesetOf(page);
  const [rule] = operationsOn(changeset, 'roads.geojson').filter(({after}) => after.properties.kind === 'restriction');
  expect(rule.after.properties).toMatchObject({
    kind: 'restriction',
    restriction: 'no_left_turn',
    from: 'way/30',
    to: 'way/31'
  });
  // The node that both streets end at in the source.
  expect(rule.after.properties.viaNodes).toEqual(['node/301']);
  expect(operationsOn(changeset, 'roads.geojson').filter(({after}) => after.geometry?.type === 'LineString')).toEqual([]);

  await page.getByRole('button', {name: 'Close'}).last().click();
  await tapAt(page, [6, 0]);
  await page.getByRole('button', {name: 'Disconnect'}).last().click();
  await expect.poll(() => statusesOnMap(page)).not.toContain('joined');
  await page.locator('#toast-action').click();
  await expect.poll(() => statusesOnMap(page)).toContain('joined');
});

// Bug: a point dragged onto another road must snap to it, and the roads already joined there must move with it.
test('a dragged point joins the road it is put on and takes joined roads along', async ({page}) => {
  await centreOn(page, [3, 2]);
  await tapAt(page, [6, 3]);
  await editCorners(page);
  await dragFromTo(page, [6, 5], [2, 0.06]);
  await page.locator('#mode-done').click();
  await applyEdit(page);
  await tapAt(page, [-1, 0]);
  await editCorners(page);
  // A tap on a joined point picks the point, not its junction.
  await tapAt(page, [2, 0]);
  await expect(page.locator('#vertex-disconnect')).toBeEnabled();
  await dragFromTo(page, [2, 0], [2, 1]);
  await page.locator('#mode-done').click();
  await applyEdit(page);
  const changeset = await changesetOf(page);
  const roads = operationsOn(changeset, 'roads.geojson');
  const [main, side] = ['way/30', 'way/31'].map(entityId => roads.find(({reference}) => reference.entityId === entityId));
  expect(main.after.geometry.coordinates.map(stepsOf)).toContainEqual([2, 1]);
  expect(stepsOf(side.after.geometry.coordinates.at(-1))).toEqual([2, 1]);
});

// Bug: moving a junction must show where all its roads will be, and Cancel must leave no ghost or pending change.
test('a moved junction shows its roads where they will be, and Cancel leaves nothing behind', async ({page}) => {
  await centreOn(page, [5, 2]);
  await tapAt(page, [6, 0]);
  await page.locator('#tool-move').click();
  await dragFromTo(page, [5, 1], [5, 2]);
  const following = () => shapesIn(page, 'editor-following');
  await expect
    .poll(async () => (await following()).map(line => line.map(stepsOf).filter(([, north]) => north === 1).length))
    .toEqual([1, 1]);
  // The roads as they are, and the place of the junction.
  await expect.poll(async () => (await shapesIn(page, 'editor-ghost')).length).toBe(3);
  await page.locator('#mode-done').click();
  await page.locator('#cancel-edit').click();
  await expect.poll(following).toEqual([]);
  await expect.poll(() => shapesIn(page, 'editor-ghost')).toEqual([]);
  await expect(page.locator('#change-count')).toBeHidden();
});

// Bug: a line that loses its points must be refused in the mode bar, and the map must still pick the object afterwards.
test('a line that loses its points is refused in the bar, and nothing breaks', async ({page}) => {
  // Both its points are below the bar.
  await centreOn(page, [6, 3], 18.5);
  await tapAt(page, [6, 3]);
  await editCorners(page);
  for (const point of [[6, 5], [6, 0]]) {
    await tapAt(page, point);
    await page.locator('#vertex-remove').click();
    await expect(page.locator('#mode-notice')).toBeVisible();
  }
  await page.locator('#mode-done').click();
  await page.locator('#cancel-edit').click();
  await tapAt(page, [6, 3]);
  await expect(page.locator('#selection-title')).toHaveText('Side street');
});

// Bug: one shown level must filter both picking and joining, while a road coming up from below stays drawn and joined.
test('one level is shown at a time, and roads under it are neither picked nor joined', async ({page}) => {
  await tapAt(page, [-3, 0]);
  await page.locator('[name="layer"]').evaluate(select => select.closest('details').setAttribute('open', ''));
  await page.locator('[name="layer"]').selectOption('-1');
  await applyEdit(page);
  const picker = page.locator('#level-picker');
  await expect(picker.getByRole('button')).toHaveText(['All', '0', '-1']);
  await picker.getByRole('button', {name: 'Level 0'}).click();
  await centreOn(page, [6, 2], 18.5);
  // The crossing in the middle of Main street goes with it.
  await expect.poll(() => jointCoordinatesOnMap(page)).toEqual([
    [-6, 0],
    [0, 0],
    [6, 0],
    [6, 5]
  ]);
  // One level down keeps only what Main street is at; Side street's own end is filtered out.
  await picker.getByRole('button', {name: 'Level -1'}).click();
  await expect.poll(() => jointCoordinatesOnMap(page)).toEqual([
    [-6, 0],
    [0, 0],
    [6, 0]
  ]);
  const candidates = await page.evaluate(() => window.roadsHarness.candidateIdsAtShownLevel());
  expect(candidates).toContain('way/30');
  expect(candidates).not.toContain('way/31');
  // The ground road stays in the working entries but cannot be picked while the level below is shown. Wait for the
  // repaint the level change starts, then for the click handler itself before checking what it selected.
  await waitForRepaint(page);
  const clicksBeforeTap = await clickCountOf(page);
  await tapAt(page, [6, 3]);
  await expect.poll(() => clickCountOf(page)).toBe(clicksBeforeTap + 1);
  await expect(page.locator('#selection-title')).not.toHaveText('Side street');
  await expect(page.locator('.inspector')).toBeHidden();
  // All levels restores the road on the level it was moved to.
  await picker.getByRole('button', {name: 'All levels'}).click();
  await waitForRepaint(page);
  await centreOn(page, [0, 0]);
  await tapAt(page, [-3, 0]);
  await expect(page.locator('#selection-title')).toHaveText('Main street');
});

// Bug: the name of a road is that of its street, so a new street must reach the form, the export and the road at once, and
// a new name must be asked for where everyone sees that it counts for all roads of the street.
test('a road is given a new street, and its street is renamed for every road', async ({page}) => {
  await centreOn(page, [3, 2]);
  await tapAt(page, [6, 3]);
  await expect(page.locator('#inspector-extras')).toContainText('A new name counts for the whole street: 1 road.');
  await page.getByRole('button', {name: 'New street…'}).click();
  const dialog = page.getByRole('dialog', {name: 'New street'});
  await dialog.getByLabel('Name', {exact: true}).fill(' main  STREET ');
  await dialog.getByRole('button', {name: 'Use this street'}).click();
  await expect(dialog.getByRole('alert')).toContainText('already has a street of that name');
  await dialog.getByLabel('Name', {exact: true}).fill('New street');
  await dialog.getByRole('button', {name: 'Use this street'}).click();
  await expect(page.getByLabel('Street', {exact: true})).toHaveValue('New street');
  await applyEdit(page);
  await tapAt(page, [-3, 0]);
  await page.getByRole('button', {name: 'Rename street…'}).click();
  await expect(page.locator('#selection-title')).toHaveText('Main street');
  await page.locator('[name="name"]').fill('First street');
  await applyEdit(page);
  await tapAt(page, [-3, 0]);
  await expect(page.locator('#selection-title')).toHaveText('First street');

  const operations = operationsOn(await changesetOf(page), 'roads.geojson');
  const added = operations.find(({operation}) => operation === 'add').after.properties;
  expect(added).toMatchObject({kind: 'street', name: 'New street', settlementEntityId: 'node/80'});
  const side = operations.find(({reference}) => reference.entityId === 'way/31');
  expect(side.after.properties.streetEntityId).toBe(added.entityId);
  // The road itself is not changed by the new name of its street.
  expect(operations.find(({reference}) => reference.entityId === 'way/30')).toBeUndefined();
});
