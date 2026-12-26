// Workspace layout that needs a browser but not the editor's startup. The test mounts workspace-panels on a small page
// with a bare map; no source bundle, layer choices or application shell are loaded.
import {test, expect} from '@playwright/test';
import {openViewerHarness} from '../../tests/e2e/support/viewer-harness.mjs';
import {layersButton} from '../../tests/e2e/workspace.mjs';

test('workspace keeps the map and layer when its available space changes', {tag: '@phone'}, async ({page}, testInfo) => {
  await page.setViewportSize({width: 360, height: 740});
  await openViewerHarness(page, testInfo.project.use.baseURL, 'workspace');
  await expect(page.locator('#status')).toHaveText('Places & points · 3 objects · editable');
  const attribution = page.locator('.maplibregl-ctrl-attrib');
  await expect(attribution).not.toHaveAttribute('open', '');
  await attribution.locator('summary').click();
  await expect(attribution).toHaveAttribute('open', '');
  const map = page.locator('#map');
  await expect(map).toHaveCSS('height', '740px');
  await page.evaluate(() => {
    document.querySelector('#offline-notice').hidden = false;
    document.querySelector('#draft-notice').hidden = false;
    document.querySelector('#status').classList.add('attention');
  });
  const layerBounds = await page.locator('#current-layer').boundingBox();
  const offlineBounds = await page.locator('#offline-notice').boundingBox();
  const draftBounds = await page.locator('#draft-notice').boundingBox();
  const statusBounds = await page.locator('#status').boundingBox();
  expect(draftBounds.y).toBeGreaterThanOrEqual(offlineBounds.y + offlineBounds.height);
  expect(statusBounds.y).toBeGreaterThanOrEqual(draftBounds.y + draftBounds.height);
  expect(layerBounds.y).toBeGreaterThanOrEqual(statusBounds.y + statusBounds.height);
  await page.evaluate(() => {
    document.querySelector('#offline-notice').hidden = true;
    document.querySelector('#draft-notice').hidden = true;
    document.querySelector('#status').classList.remove('attention');
  });
  const changes = page.getByRole('button', {name: 'Changes', exact: true});
  expect(await changes.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(740);

  await layersButton(page).click();
  // The harness sets the current layer; this check only proves the panel can hold it without disturbing the view.
  await expect(page.locator('#current-layer')).toContainText('Places & points');
  await expect(page.locator('#status')).toContainText('objects');
  const initialView = await page.evaluate(() => ({
    center: window.editorDebug.map.getCenter().toArray(),
    zoom: window.editorDebug.map.getZoom()
  }));
  await page.setViewportSize({width: 900, height: 500});
  await expect(page.locator('#current-layer')).toContainText('Places & points');
  expect(await page.evaluate(() => ({
    center: window.editorDebug.map.getCenter().toArray(),
    zoom: window.editorDebug.map.getZoom()
  }))).toEqual(initialView);
  await expect(page.locator('#map')).toHaveCSS('height', '500px');
  await expect(page.locator('#layers-panel').getByRole('link', {name: 'OpenStreetMap contributors'})).toBeVisible();
});
