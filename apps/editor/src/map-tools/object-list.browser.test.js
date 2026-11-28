// Object-list behaviour that needs a browser but not the whole app. The test mounts the list on a fixture-city map and
// drives guide visibility through the source overlay; app.js and the published source bundle are not loaded.
import {test, expect} from '@playwright/test';
import {at} from '../../tests/e2e/fixture-city.mjs';
import {waitForRepaint} from '../../tests/e2e/city-steps.mjs';
import {browseStatus, layerButton, openObjects, openTools} from '../../tests/e2e/workspace.mjs';
import {openViewerHarness} from '../../tests/e2e/support/viewer-harness.mjs';

const quietSquare = at(12, -12);

async function setView(page, center, zoom) {
  await page.evaluate(({center, zoom}) => window.editorDebug.map.jumpTo({center, zoom}), {center, zoom});
  await expect.poll(() => page.evaluate(() => window.editorDebug.map.loaded())).toBe(true);
}

async function choosePlaces(page) {
  const layers = page.getByRole('button', {name: 'Layers', exact: true});
  if ((await layers.getAttribute('aria-expanded')) !== 'true') await layers.click();
  await layerButton(page, 'places.geojson').click();
  await expect(page.locator('#status')).toContainText('objects');
}

async function toggleGuides(page) {
  await openTools(page);
  await page.locator('#edit-guides').click();
  await waitForRepaint(page);
  await page.getByRole('button', {name: 'Tools', exact: true}).click();
  await expect(page.locator('#status')).toContainText('objects');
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
