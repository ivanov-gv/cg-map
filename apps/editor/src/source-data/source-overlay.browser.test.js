// Source-viewer bugs that need a browser but not the whole app. Each test mounts the source overlay and the picking of
// the app on a fixture-city map; app.js, the source bundle and the basemap archive are not loaded.
import {test, expect} from '@playwright/test';
import {at, cityCentre} from '../../tests/e2e/fixture-city.mjs';
import {centreOn, waitForRepaint} from '../../tests/e2e/city-steps.mjs';
import {browseStatus, layerButton} from '../../tests/e2e/workspace.mjs';
import {openViewerHarness, quietSquare} from '../../tests/e2e/support/viewer-harness.mjs';

async function openOverlay(page, testInfo) {
  await openViewerHarness(page, testInfo.project.use.baseURL, 'overlay');
  await expect(page.locator('#status')).toHaveText(browseStatus);
}

async function chooseLayer(page, layerId) {
  const layers = page.getByRole('button', {name: 'Layers', exact: true});
  if ((await layers.getAttribute('aria-expanded')) !== 'true') await layers.click();
  await layerButton(page, layerId).click();
  await expect(page.locator('#status')).toContainText('objects');
}

async function toggleGuides(page) {
  const tools = page.getByRole('button', {name: 'Tools', exact: true});
  if ((await tools.getAttribute('aria-expanded')) !== 'true') await tools.click();
  await page.locator('#edit-guides').click();
  await waitForRepaint(page);
  await tools.click();
  await expect(page.locator('#status')).toContainText('objects');
}

// Taps wait until the rendered layer has content, as they do in the app; a slow paint must not turn into a stray tap.
async function clickMapCenter(page, renderedLayer) {
  await expect
    .poll(() =>
      page.evaluate(layer => window.editorDebug.map.queryRenderedFeatures({layers: [layer]}).length, renderedLayer)
    )
    .toBeGreaterThan(0);
  await page.locator('#map').scrollIntoViewIfNeeded();
  const center = await page.evaluate(() => {
    const bounds = window.editorDebug.map.getCanvas().getBoundingClientRect();
    return {x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2};
  });
  await page.mouse.click(center.x, center.y);
}

async function setView(page, center, zoom) {
  await page.evaluate(({center, zoom}) => window.editorDebug.map.jumpTo({center, zoom}), {center, zoom});
  await expect.poll(() => page.evaluate(() => window.editorDebug.map.loaded())).toBe(true);
}

async function clickCoordinate(page, coordinate) {
  const {x, y} = await page.evaluate(point => {
    const {map} = window.editorDebug;
    const {x, y} = map.project(point);
    const bounds = map.getCanvas().getBoundingClientRect();
    return {x: bounds.left + x, y: bounds.top + y};
  }, coordinate);
  await page.mouse.click(x, y);
}

const renderedPlaceIds = page =>
  page.evaluate(() => {
    const {map} = window.editorDebug;
    const layers = map.getStyle().layers.filter(layer => layer.source === 'places').map(layer => layer.id);
    return map.queryRenderedFeatures({layers}).flatMap(hit => hit.properties.activeIds);
  });

test('source overlay selects polygons and lines from full source geometry, and toggles satellite', async ({page}, testInfo) => {
  await openOverlay(page, testInfo);
  await chooseLayer(page, 'buildings');
  await centreOn(page, [2, 2], 18);
  await clickMapCenter(page, 'editor-source-fill');
  await expect(page.locator('#selection-title')).toHaveText('No address');
  await expect(page.locator('#selection-source')).toHaveText('buildings.geojson · way/2');
  await expect
    .poll(() =>
      page.evaluate(() => window.editorDebug.map.queryRenderedFeatures({layers: ['editor-source-selection-line']}).length)
    )
    .toBeGreaterThan(0);

  await chooseLayer(page, 'roads');
  await centreOn(page, [3, 0], 18);
  await clickMapCenter(page, 'minor-roads');
  await expect(page.locator('#selection-source')).toHaveText('roads.geojson · way/30');
  await expect
    .poll(() =>
      page.evaluate(() => window.editorDebug.map.queryRenderedFeatures({layers: ['editor-source-selection-line']}).length)
    )
    .toBeGreaterThan(0);

  const satelliteVisibility = () =>
    page.evaluate(() => window.editorDebug.map.getLayoutProperty('satellite-preview', 'visibility'));
  const layers = page.getByRole('button', {name: 'Layers', exact: true});
  if ((await layers.getAttribute('aria-expanded')) !== 'true') await layers.click();
  await page.locator('#satellite').click();
  await expect(page.locator('#satellite')).toHaveAttribute('aria-pressed', 'true');
  expect(await satelliteVisibility()).toBe('visible');
  await page.locator('#satellite').click();
  await expect(page.locator('#satellite')).toHaveAttribute('aria-pressed', 'false');
  expect(await satelliteVisibility()).toBe('none');
  await expect(page.locator('#error')).toBeHidden();
});

test('hollow POI guides preserve public icons and labels, and hidden objects never take taps', async ({page}, testInfo) => {
  await openOverlay(page, testInfo);
  await chooseLayer(page, 'places');
  await setView(page, quietSquare, 16);
  await expect.poll(() => renderedPlaceIds(page)).toContain('node/21');
  const normalStyle = await page.evaluate(() => {
    const {map} = window.editorDebug;
    return {
      icon: map.getLayoutProperty('place-icons-4-open', 'icon-image'),
      label: map.getLayoutProperty('place-names-4-open', 'text-field'),
      fill: map.getPaintProperty('editor-source-point', 'circle-opacity'),
      radius: map.getPaintProperty('editor-source-point', 'circle-radius'),
      selectionBehindNames: map.getStyle().layers.findIndex(layer => layer.id === 'editor-source-selection-point')
        < map.getStyle().layers.findIndex(layer => layer.id === 'place-names-4-open')
    };
  });
  expect(normalStyle).toEqual({icon: ['get', 'icon'], label: ['get', 'label'], fill: 0, radius: 13, selectionBehindNames: true});
  await page.screenshot({path: testInfo.outputPath('hollow-guides.png')});
  await clickCoordinate(page, quietSquare);
  await expect(page.locator('#selection-title')).toHaveText('Quiet square');
  await page.locator('#close-inspector').click();
  await toggleGuides(page);
  await expect(page.locator('#edit-guides')).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => window.editorDebug.map.getLayoutProperty('editor-source-selection-point', 'visibility')))
    .not.toBe('none');
  await expect(page.locator('#open-inspector')).toBeVisible();
  await setView(page, quietSquare, 15);
  expect(await renderedPlaceIds(page)).not.toContain('node/21');
  await clickCoordinate(page, quietSquare);
  await expect(page.locator('#selection-title')).toHaveText('Select an object');
  await toggleGuides(page);
  await clickCoordinate(page, quietSquare);
  await expect(page.locator('#selection-title')).toHaveText('Quiet square');
  await setView(page, quietSquare, 14);
  expect(await page.evaluate(() => window.editorDebug.map.queryRenderedFeatures({layers: ['editor-source-point']}).length))
    .toBe(0);
  await clickCoordinate(page, quietSquare);
  await expect(page.locator('#selection-title')).toHaveText('Select an object');
  await expect(page.locator('#error')).toBeHidden();
});

test('applied changes use amber guides, and undo restores green', async ({page}, testInfo) => {
  await openOverlay(page, testInfo);
  await chooseLayer(page, 'places');
  await setView(page, quietSquare, 17);
  await clickCoordinate(page, quietSquare);
  await expect(page.locator('#selection-title')).toHaveText('Quiet square');
  await page.evaluate(() => window.viewerHarness.recordEdit('places.geojson', 'node/21', {name: 'Amber guide test'}));
  const guideOf = () => page.evaluate(id => {
    const guide = window.editorDebug.map.querySourceFeatures('editor-source').find(hit => hit.properties.entityId === id);
    return {state: guide?.properties.objectState, name: guide?.properties.name};
  }, 'node/21');
  await expect.poll(guideOf).toEqual({state: 'applied', name: 'Amber guide test'});
  await page.getByRole('button', {name: 'Tools', exact: true}).click();
  await page.locator('#undo').click();
  await expect.poll(guideOf).toEqual({state: 'editable', name: 'Quiet square'});
});

test('no layer changes how core draws the map, and guide-off taps need something drawn there', async ({page}, testInfo) => {
  await openOverlay(page, testInfo);
  const publishedStyle = () => page.evaluate(() => {
    const isEditorLayer = ({id}) => id.startsWith('editor-');
    return window.editorDebug.map.getStyle().layers.filter(layer => !isEditorLayer(layer));
  });
  const normal = await publishedStyle();
  for (const layerId of ['buildings', 'addresses', 'roads', 'water', 'places']) {
    await chooseLayer(page, layerId);
    expect(await publishedStyle()).toEqual(normal);
  }
  await toggleGuides(page);
  await setView(page, cityCentre, 12);
  await clickCoordinate(page, cityCentre);
  await expect(page.locator('#selection-title')).toHaveText('Select an object');
  await chooseLayer(page, 'stops');
  await setView(page, at(-5, 0.2), 17);
  await clickCoordinate(page, at(-5, 0.2));
  await expect(page.locator('#selection-title')).toHaveText('West stop');
  await expect(page.locator('#lock-reason')).toBeHidden();
  await expect(page.locator('#editor')).toBeVisible();
  await expect(page.locator('#error')).toBeHidden();
});

test('a tap on two layers selects only what the picked one offers', async ({page}, testInfo) => {
  await openOverlay(page, testInfo);
  // The cafe stands inside a building, and both have a guide there.
  const cornerCafe = [-2.5, 2.5];
  for (const [layerId, source] of [
    ['places', 'places.geojson · node/20'],
    ['buildings', 'buildings.geojson · way/1']
  ]) {
    await chooseLayer(page, layerId);
    await centreOn(page, layerId === 'places' ? cornerCafe : [-3, 2.5], 19);
    await clickMapCenter(page, layerId === 'places' ? 'editor-source-point' : 'editor-source-line');
    await expect(page.locator('#selection-source')).toHaveText(source);
  }
});
