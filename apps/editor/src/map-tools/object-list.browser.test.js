// Object-list behaviour that needs a browser but not the whole app. The test mounts the list on a fixture-city map and
// drives guide visibility through the source overlay; app.js and the published source bundle are not loaded. The
// selection cases use the harness's inspector and chooser wiring, which is the same wiring app.js gives those components.
import {test, expect} from '@playwright/test';
import {waitForRepaint} from '../../tests/e2e/city-steps.mjs';
import {
  browseStatus,
  deleteObject,
  layerButton,
  openObjects,
  openTools
} from '../../tests/e2e/workspace.mjs';
import {openViewerHarness, quietSquare} from '../../tests/e2e/support/viewer-harness.mjs';
import {overlapCentre, overlappingSourceEntries} from '../../tests/e2e/support/overlapping-places.mjs';

const outsideView = [18.5, 43];

async function setView(page, center, zoom) {
  await page.evaluate(({center, zoom}) => window.editorDebug.map.jumpTo({center, zoom}), {center, zoom});
  await expect.poll(() => page.evaluate(() => window.editorDebug.map.loaded())).toBe(true);
}

async function choosePlaces(page) {
  const layers = page.getByRole('button', {name: 'Layers', exact: true});
  if ((await layers.getAttribute('aria-expanded')) !== 'true') await layers.click();
  await layerButton(page, 'places').click();
  await expect(page.locator('#status')).toContainText('objects');
}

async function toggleGuides(page) {
  await openTools(page);
  await page.locator('#edit-guides').click();
  await waitForRepaint(page);
  await page.getByRole('button', {name: 'Tools', exact: true}).click();
  await expect(page.locator('#status')).toContainText('objects');
}

async function openSelectionHarness(page, testInfo, count = 2) {
  await openViewerHarness(page, testInfo.project.use.baseURL, 'selection', {
    sourceEntries: overlappingSourceEntries(count),
    isPhone: testInfo.project.use.hasTouch
  });
  await expect(page.locator('#status')).toHaveText(browseStatus);
  await choosePlaces(page);
  await setView(page, overlapCentre, 18);
}

async function tapMapCentre(page) {
  const canvas = page.locator('.maplibregl-canvas');
  const bounds = await canvas.boundingBox();
  const position = {x: bounds.width / 2, y: bounds.height / 2};
  if (test.info().project.use.hasTouch) await canvas.tap({position});
  else await canvas.click({position});
}

async function chooseWithKeyboard(page, number) {
  await openObjects(page, 'Enter');
  await expect(page.locator('#objects-heading')).toHaveText('Objects in view');
  const first = page.getByRole('button', {name: 'Overlap 1 · Place · node/9000', exact: true});
  await expect(first).toBeFocused();
  if (number === 2) await page.keyboard.press('Tab');
  await page.keyboard.press(number === 2 ? 'Space' : 'Enter');
  await expect(page.locator('#selection-title')).toHaveText(`Overlap ${number}`);
  await expect(page.locator('#close-inspector')).toBeFocused();
}

test('Objects list follows guide visibility for below-threshold POIs', async ({page}, testInfo) => {
  await openViewerHarness(page, testInfo.project.use.baseURL, 'objects');
  await expect(page.locator('#status')).toHaveText(browseStatus);
  await choosePlaces(page);
  await setView(page, quietSquare, 15);
  await toggleGuides(page);
  await openObjects(page);
  await expect(page.locator('#objects-list')).not.toContainText('Quiet square');
  await page.evaluate(() => {
    // Hold the rendered-state notification while guide visibility changes.
    const {map} = window.editorDebug;
    const originalFire = map.fire;
    map.fire = function (event, ...argumentsAfterEvent) {
      const type = typeof event === 'string' ? event : event.type;
      if (type === 'idle') return this;
      return originalFire.call(this, event, ...argumentsAfterEvent);
    };
    window.releaseGuideIdle = () => {
      map.fire = originalFire;
      map.fire('idle');
    };
  });
  await openTools(page);
  await page.locator('#edit-guides').click();
  await openObjects(page);
  await expect(page.locator('#objects-status')).toHaveText('Loading objects…');
  await page.evaluate(() => {
    window.releaseGuideIdle();
    delete window.releaseGuideIdle;
  });
  await expect(page.locator('#objects-list')).toContainText('Quiet square');
});

test('the list names what the map draws while the guides are hidden', async ({page}, testInfo) => {
  await openViewerHarness(page, testInfo.project.use.baseURL, 'objects');
  await expect(page.locator('#status')).toHaveText(browseStatus);
  await choosePlaces(page);
  await setView(page, quietSquare, 18);
  await toggleGuides(page);
  await openObjects(page);
  await expect(page.locator('#objects-list')).toContainText('Quiet square');
});

test('co-located POI 2 can be chosen from the pointer chooser', {tag: '@phone'}, async ({page}, testInfo) => {
  await openSelectionHarness(page, testInfo);
  await tapMapCentre(page);
  await expect(page.locator('#objects-heading')).toHaveText('Choose an object here');
  await expect(page.locator('#objects-list button')).toHaveCount(2);
  const second = page.getByRole('button', {name: 'Overlap 2 · Place · node/9001', exact: true});
  if (testInfo.project.use.hasTouch) await second.tap();
  else await second.click();
  await expect(page.locator('#selection-title')).toHaveText('Overlap 2');
  await expect(page.locator('#selection-source')).toHaveText('places.geojson · node/9001');
});

test('co-located POIs can each be selected with Tab and Enter or Space', {tag: '@phone'}, async ({page}, testInfo) => {
  await openSelectionHarness(page, testInfo);
  for (const number of [1, 2]) {
    await chooseWithKeyboard(page, number);
    await page.locator('#cancel-edit').click();
  }
  await openObjects(page, 'Enter');
  await page.keyboard.press('Escape');
  await expect(page.locator('#objects-panel')).toBeHidden();
  await expect(page.getByRole('button', {name: 'Tools', exact: true})).toBeFocused();
});

test('the view list follows camera and layer changes and preserves unfinished edits', {tag: '@phone'}, async ({page}, testInfo) => {
  await openSelectionHarness(page, testInfo);
  await chooseWithKeyboard(page, 1);
  await page.locator('[name="name"]').fill('Unapplied name');
  await openObjects(page);
  await expect(page.locator('#objects-list button')).toHaveCount(2);
  await expect(page.locator('#objects-list')).not.toContainText('Outside view');
  await page.getByRole('button', {name: 'Overlap 2 · Place · node/9001', exact: true}).click();
  await expect(page.locator('#status')).toHaveText('Apply or Cancel the current edit first.');
  await page.locator('#open-inspector').click();
  await expect(page.locator('[name="name"]')).toHaveValue('Unapplied name');
  await page.locator('#cancel-edit').click();
  await openObjects(page);
  await setView(page, outsideView, 18);
  await expect(page.locator('#objects-list button')).toHaveText(['Outside view · Place · node/9002']);
  await page.getByRole('button', {name: 'Layers', exact: true}).click();
  await page.locator('#browse').click();
  await openObjects(page);
  await expect(page.locator('#objects-status')).toHaveText('Choose a layer to list its objects.');
  await expect(page.locator('#objects-list button')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', {name: 'Layers', exact: true}).click();
  await layerButton(page, 'stops').click();
  await expect(page.locator('#status')).toContainText('objects');
  await openObjects(page);
  await expect(page.locator('#objects-list')).not.toContainText('Overlap');
});

test('large view lists keep every co-located object reachable on keyboard pages', {tag: '@phone'}, async ({page}, testInfo) => {
  await openSelectionHarness(page, testInfo, 45);
  await openObjects(page, 'Enter');
  await expect(page.locator('#objects-status')).toHaveText('1–40 of 45 objects');
  await page.getByRole('button', {name: 'Next objects', exact: true}).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#objects-status')).toHaveText('41–45 of 45 objects');
  await expect(page.getByRole('button', {name: 'Overlap 41 · Place · node/9040', exact: true})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#selection-title')).toHaveText('Overlap 41');
});

test('list selection keeps original references after deletion and refreshes applied names', {tag: '@phone'}, async ({page}, testInfo) => {
  await openSelectionHarness(page, testInfo);
  await chooseWithKeyboard(page, 1);
  await deleteObject(page);
  await openObjects(page);
  const isPhone = testInfo.project.use.hasTouch;
  if (isPhone) {
    // The phone only marks the first object, so both entries stay and the second one is still selectable.
    await expect(page.locator('#objects-list button')).toHaveText([
      'Overlap 1 · Place · node/9000',
      'Overlap 2 · Place · node/9001'
    ]);
  } else {
    await expect(page.locator('#objects-list button')).toHaveCount(1);
  }
  await page.evaluate(() => window.viewerHarness.rememberEntries());
  const remaining = page.getByRole('button', {name: 'Overlap 2 · Place · node/9001', exact: true});
  await remaining.press('Enter');
  await expect(page.locator('#selection-source')).toHaveText('places.geojson · node/9001');
  await page.locator('[name="name"]').fill('Renamed overlap');
  await page.locator('#apply-edit').click();
  await expect(page.locator('#status')).toContainText('objects');
  await openObjects(page);
  await expect(page.locator('#objects-list button')).toHaveText(
    isPhone
      ? ['Overlap 1 · Place · node/9000', 'Renamed overlap · Place · node/9001']
      : ['Renamed overlap · Place · node/9001']
  );
  // An entry captured before Apply still resolves to the current working feature, not its old reference.
  await page.evaluate(index => window.viewerHarness.selectRemembered(index), isPhone ? 1 : 0);
  await expect(page.locator('#selection-title')).toHaveText('Renamed overlap');
  await expect(page.locator('#selection-source')).toHaveText('places.geojson · node/9001');
});

test('single-hit map selection preserves a utility panel on a wide window', {tag: '@phone'}, async ({page}, testInfo) => {
  await page.setViewportSize({width: 1800, height: 800});
  await openSelectionHarness(page, testInfo);
  await setView(page, outsideView, 18);
  await page.getByRole('button', {name: 'Changes', exact: true}).click();
  await tapMapCentre(page);
  await expect(page.locator('#selection-title')).toHaveText('Outside view');
  await expect(page.locator('#changes-panel')).toBeVisible();
  await expect(page.locator('.inspector')).toBeVisible();
  await page.locator('#cancel-edit').click();
  await openObjects(page);
  await page.getByRole('button', {name: 'Outside view · Place · node/9002', exact: true}).click();
  await expect(page.locator('#objects-panel')).toBeHidden();
  await expect(page.locator('.inspector')).toBeVisible();
});

test('clicking empty map clears the previous location chooser', {tag: '@phone'}, async ({page}, testInfo) => {
  await openSelectionHarness(page, testInfo);
  await tapMapCentre(page);
  await expect(page.locator('#objects-heading')).toHaveText('Choose an object here');
  const canvas = page.locator('.maplibregl-canvas');
  const bounds = await canvas.boundingBox();
  await canvas.click({position: {x: bounds.width / 2 + 60, y: bounds.height / 2}});
  await expect(page.locator('#objects-panel')).toBeHidden();
  await expect(page.locator('#selection-title')).toHaveText('Select an object');
  await openObjects(page);
  await expect(page.locator('#objects-heading')).toHaveText('Objects in view');
  await expect(page.locator('#objects-list button')).toHaveCount(2);
});

test('opening Objects during mode loading focuses the first object once it is ready', {tag: '@phone'}, async ({page}, testInfo) => {
  await openSelectionHarness(page, testInfo);
  await page.getByRole('button', {name: 'Layers', exact: true}).click();
  await page.locator('#browse').click();
  // Hold the completion notification while the real worker loads, so this interaction has no timing race.
  await page.evaluate(() => {
    const {map} = window.editorDebug;
    const originalFire = map.fire;
    map.fire = function (event, ...argumentsAfterEvent) {
      const type = typeof event === 'string' ? event : event.type;
      if (type === 'idle') return this;
      return originalFire.call(this, event, ...argumentsAfterEvent);
    };
    window.releaseModeIdle = () => {
      map.fire = originalFire;
      map.fire('idle');
    };
  });
  await page.getByRole('button', {name: 'Layers', exact: true}).click();
  await layerButton(page, 'places').click();
  await openObjects(page);
  await expect(page.locator('#objects-status')).toHaveText('Loading objects…');
  await expect(page.locator('#objects-status')).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.editorDebug.map.isSourceLoaded('editor-source'))).toBe(true);
  await page.evaluate(() => {
    window.releaseModeIdle();
    delete window.releaseModeIdle;
  });
  await expect(page.getByRole('button', {name: 'Overlap 1 · Place · node/9000', exact: true})).toBeFocused();
});
