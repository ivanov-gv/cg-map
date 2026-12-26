import {test, expect} from '@playwright/test';
import {browseStatus, deleteObject, layerButton, layersButton, openObjects} from './workspace.mjs';
import {overlapCentre, routeOverlappingPlaces} from './support/overlapping-places.mjs';

const showOverlap = page =>
  page.evaluate(coordinate => new Promise(resolve => {
    const {map} = window.editorDebug;
    map.once('idle', resolve);
    map.jumpTo({center: coordinate, zoom: 18});
  }), overlapCentre);

// One pointer journey stays on the whole app: it proves the list, the inspector and the workspace panels are wired
// together. Every other selection case now drives the same components directly from src/map-tools/object-list.browser.test.js.
async function openOverlappingPlaces(page, count = 2) {
  await routeOverlappingPlaces(page, count);
  await page.goto('./');
  await expect(page.locator('#status')).toHaveText(browseStatus);
  await layersButton(page).click();
  await layerButton(page, 'places').click();
  await expect(page.locator('#status')).toContainText('objects');
  await showOverlap(page);
}

const emptyPlacePixels = 60;

// Taps the middle of the map, or a place so many pixels to the right of it.
async function tapMap(page, pixelsFromMiddle = 0) {
  const canvas = page.locator('.maplibregl-canvas');
  const bounds = await canvas.boundingBox();
  const position = {x: bounds.width / 2 + pixelsFromMiddle, y: bounds.height / 2};
  if (test.info().project.use.hasTouch) await canvas.tap({position});
  else await canvas.click({position});
}

async function chooseObject(page, testInfo, name) {
  const button = page.getByRole('button', {name, exact: true});
  if (testInfo.project.use.hasTouch) await button.tap();
  else await button.click();
  return button;
}

test('co-located POI 1 can be selected by pointer', {tag: '@phone'}, async ({page}, testInfo) => {
  await openOverlappingPlaces(page);
  await tapMap(page);
  await expect(page.locator('#objects-heading')).toHaveText('Choose an object here');
  await expect(page.locator('#objects-list button')).toHaveCount(2);
  await expect(page.locator('#selection-title')).toHaveText('Select an object');
  await page.screenshot({path: testInfo.outputPath('overlapping-objects.png')});
  // Keep the real chooser button from before any edit: its handler closes over the original entry.
  expect(await page.evaluate(() => {
    window.staleOverlapChoice = [...document.querySelectorAll('#objects-list button')]
      .find(button => button.textContent === 'Overlap 2 · Place · node/9001');
    return Boolean(window.staleOverlapChoice);
  })).toBe(true);
  const first = await chooseObject(page, testInfo, 'Overlap 1 · Place · node/9000');
  await expect(page.locator('#selection-title')).toHaveText('Overlap 1');
  await expect(page.locator('#selection-source')).toHaveText('places.geojson · node/9000');
  // The entry is resolved against the session, the edit opens, and the chooser gives way to the inspector.
  await expect(page.locator('#apply-edit')).toBeVisible();
  await expect(page.locator('#objects-panel')).toBeHidden();
  await expect(page.locator('#close-inspector')).toBeFocused();

  // A typed edit refuses another object instead of throwing the draft away.
  await page.locator('[name="name"]').fill('Unapplied name');
  await openObjects(page);
  await page.getByRole('button', {name: 'Overlap 2 · Place · node/9001', exact: true}).click();
  await expect(page.locator('#status')).toHaveText('Apply or Cancel the current edit first.');
  await expect(page.locator('#selection-title')).toHaveText('Overlap 1');
  await page.locator('#open-inspector').click();
  await expect(page.locator('[name="name"]')).toHaveValue('Unapplied name');
  await page.locator('#cancel-edit').click();

  // Opening by keyboard focuses the first object, and Escape gives focus back to the toolbar.
  await openObjects(page, 'Enter');
  await expect(page.locator('#objects-heading')).toHaveText('Objects in view');
  await expect(first).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#objects-panel')).toBeHidden();
  await expect(page.getByRole('button', {name: 'Tools', exact: true})).toBeFocused();

  // The chosen object was moved out from behind its card on a phone, so the overlap is no longer in the middle.
  await showOverlap(page);
  // Two quick taps at one place are a double tap, which zooms a phone's map. One elsewhere between them keeps them apart.
  await tapMap(page, emptyPlacePixels);
  await tapMap(page);
  await expect(page.locator('#objects-heading')).toHaveText('Choose an object here');
  // An empty tap settles the chooser and clears the old selection.
  await tapMap(page, emptyPlacePixels);
  await expect(page.locator('#objects-panel')).toBeHidden();
  await expect(page.locator('#selection-title')).toHaveText('Select an object');

  // A wide window keeps an unrelated panel beside a single-hit selection.
  await page.setViewportSize({width: 1800, height: 800});
  await page.evaluate(() => new Promise(resolve => {
    const {map} = window.editorDebug;
    map.once('idle', resolve);
    map.jumpTo({center: [18.5, 43]});
  }));
  await page.getByRole('button', {name: 'Changes', exact: true}).click();
  await tapMap(page);
  await expect(page.locator('#selection-title')).toHaveText('Outside view');
  await expect(page.locator('#changes-panel')).toBeVisible();
  await expect(page.locator('.inspector')).toBeVisible();
  await page.locator('#cancel-edit').click();

  // A handler captured before deletion and rename still resolves the working feature through the session.
  await showOverlap(page);
  await openObjects(page);
  await chooseObject(page, testInfo, 'Overlap 1 · Place · node/9000');
  await deleteObject(page);
  await openObjects(page);
  await chooseObject(page, testInfo, 'Overlap 2 · Place · node/9001');
  await page.locator('[name="name"]').fill('Renamed overlap');
  await page.locator('#apply-edit').click();
  // Apply refreshes the layer; selection only resolves once the rendered source is ready again.
  await openObjects(page);
  await expect(page.locator('#objects-status')).toHaveText(/of \d+ objects/);
  await page.evaluate(() => window.staleOverlapChoice.click());
  await expect(page.locator('#selection-title')).toHaveText('Renamed overlap');
  await expect(page.locator('#selection-source')).toHaveText('places.geojson · node/9001');
  await page.locator('#cancel-edit').click();

  // With no layer the list explains itself instead of showing the last layer's objects.
  await layersButton(page).click();
  await page.locator('#browse').click();
  await openObjects(page);
  await expect(page.locator('#objects-status')).toHaveText('Choose a layer to list its objects.');
});
