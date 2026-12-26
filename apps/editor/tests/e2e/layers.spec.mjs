import {test, expect} from '@playwright/test';
import {
  addUnderCross,
  applyEdit,
  centreOn,
  chooseLayer,
  dragFromTo,
  exportChangeset,
  operationsOn,
  screenPoint,
  startDrawing,
  tapAt
} from './city-steps.mjs';
import {openFixtureCity, stepsOf} from './fixture-city.mjs';
import {layersButton, openPanel} from './workspace.mjs';

const isPhone = testInfo => testInfo.project.name === 'pages-mobile';

test.beforeEach(async ({page}) => {
  await openFixtureCity(page);
});

test('every layer of the wiki can be chosen, one at a time, and the map stays where it is', {tag: '@phone'}, async ({page}) => {
  await centreOn(page, [0, 0]);
  const view = () =>
    page.evaluate(() => [window.editorDebug.map.getCenter().toArray(), window.editorDebug.map.getZoom()]);
  const before = await view();
  await layersButton(page).click();
  await expect(page.locator('[data-layer]')).toHaveText([
    /^Buildings/,
    /^Addresses/,
    /^Places & points/,
    /^Roads & paths/,
    /^Parks & green/,
    /^Water/,
    /^Relief/,
    /^Settlements & borders/,
    /^Stops/,
    /^Routes/,
    /^Railways/
  ]);
  for (const layerId of ['buildings', 'relief', 'routes']) {
    await openPanel(page, 'Layers');
    await page.locator(`[data-layer="${layerId}"]`).click();
    await expect(page.locator('#status')).toContainText('editable');
    await expect(page.locator('[data-layer][aria-pressed="true"]')).toHaveCount(1);
  }
  expect(await view()).toEqual(before);
});

// The hotel is a whole building, so its symbol is a point of the building and no object of its own.
test('the symbol of a hotel that is a whole building is picked and moved on Places & points', {tag: '@phone'}, async ({
  page
}, testInfo) => {
  await chooseLayer(page, 'places', [-2, -2]);
  await tapAt(page, [-2, -2]);
  await expect(page.locator('#selection-title')).toHaveText('Town hotel');
  await expect(page.locator('#tool-move')).toBeHidden();
  await page.locator('#tool-symbol').click();
  await dragFromTo(page, [-2, -2], [-1.5, -2.5]);
  await page.locator('#mode-done').click();
  await applyEdit(page);
  await tapAt(page, [-1.5, -2.5]);
  await expect(page.locator('#selection-title')).toHaveText('Town hotel');

  const {changeset} = await exportChangeset(page, testInfo);
  const [hotel, ...others] = changeset.operations;
  expect(others).toEqual([]);
  expect(hotel.reference).toEqual({entityId: 'way/3'});
  expect(stepsOf(hotel.after.properties.iconPoint)).toEqual([-1.5, -2.5]);
  expect(hotel.after.geometry).toEqual(hotel.before.geometry);
});

test('an object under its own card comes into sight', {tag: '@phone'}, async ({page}, testInfo) => {
  const building = [2, 2];
  // The card covers the lower half on a phone and the right side at a desk.
  await chooseLayer(page, 'buildings', isPhone(testInfo) ? [2, 4.2] : [-3, 2]);
  await tapAt(page, building);
  await expect(page.locator('.inspector')).toBeVisible();
  const isInSight = async () => {
    const {x, y} = await screenPoint(page, building);
    return page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName === 'CANVAS', [x, y]);
  };
  await expect.poll(isInSight).toBe(true);
});

test('a shape is drawn at the desk, moved, taken back from the toast and deleted with a confirmation', async ({
  page
}, testInfo) => {
  test.skip(isPhone(testInfo), 'The phone draws with a fixed cross and marks for deletion.');
  await chooseLayer(page, 'buildings');
  await startDrawing(page, 'Draw building');
  for (const corner of [[1, -3], [3, -3], [3, -1]]) await tapAt(page, corner);
  await expect(page.locator('#mode-hint')).toContainText('m²');
  await tapAt(page, [1, -1]);
  await page.locator('#mode-undo').click();
  await tapAt(page, [1.5, -1]);
  // A click on the first corner closes the shape, and the inspector opens on it.
  await tapAt(page, [1, -3]);
  await expect(page.locator('#mode-bar')).toBeHidden();
  await expect(page.locator('.inspector')).toBeVisible();
  await applyEdit(page);
  await expect(page.locator('#change-count')).toHaveText('1');
  await page.locator('#toast-action').click();
  await expect(page.locator('#change-count')).toBeHidden();
  await page.getByRole('button', {name: 'Tools', exact: true}).click();
  await page.locator('#redo').click();
  await expect(page.locator('#change-count')).toHaveText('1');
  await page.getByRole('button', {name: 'Tools', exact: true}).click();

  await tapAt(page, [2, 2]);
  await page.locator('#tool-move').click();
  await expect(page.locator('.inspector')).toBeHidden();
  await dragFromTo(page, [2, 2], [3, 2]);
  const ghostCount = () =>
    page.evaluate(() => window.editorDebug.map.queryRenderedFeatures({layers: ['editor-ghost']}).length);
  await expect.poll(ghostCount).toBeGreaterThan(0);
  await page.locator('#mode-done').click();
  await applyEdit(page);
  await expect.poll(ghostCount).toBe(0);

  await tapAt(page, [-2, -2]);
  await page.locator('#delete-feature').click();
  await page.locator('#delete-cancel').click();
  await page.locator('#delete-feature').click();
  await page.locator('#delete-confirm').click();
  await expect(page.locator('#change-count')).toHaveText('3');

  const {changeset} = await exportChangeset(page, testInfo);
  expect(changeset.version).toBe(3);
  const operations = operationsOn(changeset, 'buildings.geojson');
  const operationOf = kind => operations.find(({operation}) => operation === kind);
  expect(operationOf('add').after.geometry.coordinates[0].map(stepsOf)).toEqual([
    [1, -3],
    [3, -3],
    [3, -1],
    [1.5, -1],
    [1, -3]
  ]);
  expect(operationOf('modify').reference).toEqual({entityId: 'way/2'});
  expect(stepsOf(operationOf('modify').after.geometry.coordinates[0][0])).toEqual([2, 1]);
  expect(operationOf('delete').reference).toEqual({entityId: 'way/3'});
});

test('a phone draws with the fixed cross and only marks for deletion', {tag: '@phone'}, async ({page}, testInfo) => {
  test.skip(!isPhone(testInfo), 'The desk draws with the pointer and deletes at once.');
  await chooseLayer(page, 'buildings');
  await startDrawing(page, 'Draw building');
  await expect(page.locator('#map-cross')).toBeVisible();
  await expect(page.getByRole('button', {name: 'Magnet'})).toHaveAttribute('aria-pressed', 'true');
  // The cross goes to the corner of the neighbouring house under it, even on a touch screen.
  await addUnderCross(page, [3.05, 1.05]);
  // Pressing Add again without moving the cross says so in the visible bar, instead of adding a second corner.
  await addUnderCross(page, [3.05, 1.05]);
  await expect(page.locator('#mode-notice')).toHaveText('That corner is already the last one.');
  await expect(page.locator('#mode-notice')).toBeVisible();
  await addUnderCross(page, [5, 1]);
  await expect(page.locator('#mode-notice')).toBeHidden();
  for (const corner of [[5, 3], [3.05, 2.95]]) await addUnderCross(page, corner);
  await page.locator('#mode-done').click();
  await expect(page.locator('#map-cross')).toBeHidden();
  await applyEdit(page);

  await centreOn(page, [-2, -2]);
  await tapAt(page, [-2, -2]);
  await expect(page.locator('#delete-feature')).toHaveText('Mark for deletion');
  await page.locator('#delete-feature').click();
  await expect(page.locator('#toast')).toContainText('Marked for deletion');
  const markCount = () =>
    page.evaluate(() => window.editorDebug.map.queryRenderedFeatures({layers: ['editor-deletion-line']}).length);
  await expect.poll(markCount).toBeGreaterThan(0);

  const {changeset} = await exportChangeset(page, testInfo);
  const [added] = operationsOn(changeset, 'buildings.geojson');
  expect(added.operation).toBe('add');
  expect(added.after.geometry.coordinates[0].map(stepsOf)).toEqual([
    [3, 1],
    [5, 1],
    [5, 3],
    [3, 3],
    [3, 1]
  ]);
  // The mark travels with the changeset for the desk to confirm, and deletes nothing by itself.
  expect(changeset.operations).toHaveLength(1);
  expect(changeset.fieldItems.map(({type, target}) => [type, target.reference])).toEqual([
    ['deletion', {entityId: 'way/3'}]
  ]);
});

const boxOf = async locator => {
  await expect(locator).toBeVisible();
  return locator.boundingBox();
};
const areApart = (first, second) =>
  first.x + first.width <= second.x ||
  second.x + second.width <= first.x ||
  first.y + first.height <= second.y ||
  second.y + second.height <= first.y;

test('controls leave each other free on a phone, a tablet and a desktop', async ({page}, testInfo) => {
  test.skip(testInfo.project.name === 'pages-mobile', 'The sizes are set here.');
  await page.evaluate(() => (document.getElementById('offline-notice').hidden = false));
  await chooseLayer(page, 'roads');
  const notice = page.locator('#offline-notice');
  const chip = page.locator('#open-inspector');
  const isFree = async (first, second) => areApart(await boxOf(first), await boxOf(second));
  for (const viewport of [{width: 412, height: 915}, {width: 818, height: 1200}, {width: 1280, height: 800}]) {
    await page.setViewportSize(viewport);
    await centreOn(page, [0, 0]);
    // West of the bridge, where only the road is under the tap.
    await tapAt(page, [-2.5, 0]);
    await page.locator('#close-inspector').click();
    await expect.poll(() => isFree(chip, notice), `chip and notice at ${viewport.width} px`).toBe(true);
    await chip.click();
    await page.locator('#tool-vertices').click();
    const modeBar = page.locator('#mode-bar');
    const others = {
      toolbar: page.locator('.workspace-toolbar'),
      zoom: page.locator('.maplibregl-ctrl-group').first(),
      notice
    };
    for (const [name, other] of Object.entries(others)) {
      await expect.poll(() => isFree(modeBar, other), `mode bar and ${name} at ${viewport.width} px`).toBe(true);
    }
    await page.locator('#mode-done').click();
    await page.locator('#cancel-edit').click();
  }
});

test('the button that opens the layers names the active one, and a long name leaves the other controls free', async ({
  page
}, testInfo) => {
  test.skip(testInfo.project.name === 'pages-mobile', 'The sizes are set here.');
  const inspector = page.locator('.inspector');
  const toolbar = page.locator('.workspace-toolbar');
  await expect(toolbar.getByRole('button', {name: 'Layers', exact: true})).toBeVisible();
  await chooseLayer(page, 'settlements');
  await page.evaluate(() => {
    document.getElementById('change-count').hidden = false;
    document.getElementById('change-count').textContent = '12';
  });
  const named = toolbar.getByRole('button', {name: 'Layer: Settlements & borders', exact: true});
  for (const width of [360, 412, 721, 1100, 1280]) {
    await page.setViewportSize({width, height: 800});
    await expect(named).toBeVisible();
    const bar = await boxOf(toolbar);
    expect(bar.x + bar.width, `toolbar at ${width} px`).toBeLessThanOrEqual(width);
    for (const name of ['Tools', 'Changes']) {
      const button = toolbar.getByRole('button', {name, exact: true});
      const isWhole = await button.evaluate(element => element.scrollWidth <= element.clientWidth);
      expect(isWhole, `${name} at ${width} px`).toBe(true);
      expect(areApart(await boxOf(button), await boxOf(named)), `${name} beside the layer at ${width} px`).toBe(true);
    }
    await centreOn(page, [-3, 8]);
    await tapAt(page, [-3, 8]);
    expect(areApart(bar, await boxOf(inspector)), `inspector and toolbar at ${width} px`).toBe(true);
    await page.locator('#cancel-edit').click();
  }
  await openPanel(page, 'Layers');
  await page.locator('#browse').click();
  await expect(toolbar.getByRole('button', {name: 'Layers', exact: true})).toBeVisible();
});
