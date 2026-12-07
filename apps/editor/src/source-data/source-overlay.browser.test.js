// Source-viewer bugs that need a browser but not the whole app. Each test mounts the source overlay and the published
// layers it changes on a fixture-city map; app.js, the source bundle and the basemap archive are not loaded.
import {test, expect} from '@playwright/test';
import {at, cityCentre} from '../../tests/e2e/fixture-city.mjs';
import {centreOn, waitForRepaint} from '../../tests/e2e/city-steps.mjs';
import {browseStatus, layerButton} from '../../tests/e2e/workspace.mjs';
import {draftForFixturePlace, openViewerHarness} from '../../tests/e2e/support/viewer-harness.mjs';

const quietSquare = at(12, -12);
const cornerCafe = at(-2.5, 2.5);

async function openOverlay(page, testInfo, options) {
  await openViewerHarness(page, testInfo.project.use.baseURL, 'overlay', options);
  await expect(page.locator('#status')).toHaveText(browseStatus);
}

async function chooseMode(page, filename) {
  const layers = page.getByRole('button', {name: 'Layers', exact: true});
  if ((await layers.getAttribute('aria-expanded')) !== 'true') await layers.click();
  await layerButton(page, filename).click();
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
    return map.queryRenderedFeatures({layers}).flatMap(hit => JSON.parse(hit.properties.activeIds));
  });

test('source overlay selects polygons and lines from full source geometry, and toggles satellite', async ({page}, testInfo) => {
  await openOverlay(page, testInfo);
  await chooseMode(page, 'buildings.geojson');
  await centreOn(page, [2, 2], 18);
  await clickMapCenter(page, 'edit-preview-buildings');
  await expect(page.locator('#selection-title')).toHaveText('No address');
  await expect(page.locator('#selection-source')).toContainText('buildings.geojson · feature');
  await expect
    .poll(() =>
      page.evaluate(() => window.editorDebug.map.queryRenderedFeatures({layers: ['editor-source-selection-line']}).length)
    )
    .toBeGreaterThan(0);

  await chooseMode(page, 'roads.geojson');
  await centreOn(page, [3, 0], 18);
  await clickMapCenter(page, 'edit-preview-minor-roads');
  await expect(page.locator('#selection-source')).toContainText('roads.geojson · feature');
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
  await chooseMode(page, 'places.geojson');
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

test('applied changes use amber guides, refresh normal rendering, and undo restores green', async ({page}, testInfo) => {
  await openOverlay(page, testInfo);
  await chooseMode(page, 'places.geojson');
  await setView(page, quietSquare, 17);
  await clickCoordinate(page, quietSquare);
  await expect(page.locator('#selection-title')).toHaveText('Quiet square');
  await page.evaluate(() => window.viewerHarness.recordPlacesEdit(1, {name: 'Amber guide test', 'name:en': 'Amber guide test'}));
  const changedState = () => page.evaluate(id => {
    const {map} = window.editorDebug;
    return {
      guide: map.querySourceFeatures('editor-source').find(hit => hit.properties.id === id)?.properties.objectState,
      label: map.querySourceFeatures('places').find(hit => JSON.parse(hit.properties.activeIds).includes(id))?.properties.label
    };
  }, 'node/21');
  await expect.poll(changedState).toEqual({guide: 'applied', label: 'Amber guide test'});
  await page.getByRole('button', {name: 'Tools', exact: true}).click();
  await page.locator('#undo').click();
  await expect.poll(changedState).toEqual({guide: 'editable', label: 'Quiet square'});
});

test('every file keeps normal cartography and guide-off hits require rendered geometry', async ({page}, testInfo) => {
  await openOverlay(page, testInfo);
  const publishedLayers = [
    {filename: 'buildings.geojson', id: 'buildings'},
    {filename: 'roads.geojson', id: 'minor-roads'},
    {filename: 'surface.geojson', id: 'land'},
    {filename: 'surface.geojson', id: 'water'},
    {filename: 'buildings.geojson', id: 'building-numbers'}
  ];
  for (const {filename, id} of publishedLayers) {
    const normal = await page.evaluate(layerId => {
      const {map} = window.editorDebug;
      return map.getStyle().layers.find(layer => layer.id === layerId);
    }, id);
    await chooseMode(page, filename);
    const style = await page.evaluate(layerId => {
      const {map} = window.editorDebug;
      return map.getStyle().layers.find(layer => layer.id === `edit-preview-${layerId}` || layer.id === layerId);
    }, id);
    expect(style.paint).toEqual(normal.paint);
    expect(style.layout).toEqual(normal.layout);
  }
  await page.screenshot({path: testInfo.outputPath('building-label-guides.png')});
  await toggleGuides(page);
  await setView(page, cityCentre, 12);
  await clickCoordinate(page, cityCentre);
  await expect(page.locator('#selection-title')).toHaveText('Select an object');
  await chooseMode(page, 'transport-stops.geojson');
  await setView(page, at(-5, 0.2), 17);
  await clickCoordinate(page, at(-5, 0.2));
  await expect(page.locator('#selection-title')).toHaveText('West stop');
  await expect(page.locator('#lock-reason')).toBeHidden();
  await expect(page.locator('#editor')).toBeVisible();
  await expect(page.locator('#error')).toBeHidden();
});

test('a resumed shared-location move installs its public zoom bands with guides off', async ({page}, testInfo) => {
  const draft = draftForFixturePlace(0, {geometry: {type: 'Point', coordinates: quietSquare}});
  await openOverlay(page, testInfo, {draft});
  await chooseMode(page, 'places.geojson');
  await toggleGuides(page);
  await setView(page, quietSquare, 15);
  await expect.poll(() => renderedPlaceIds(page)).toContain('node/20');
  expect(await renderedPlaceIds(page)).not.toContain('node/21');
  const band = await page.evaluate(() => window.editorDebug.map.getLayer('place-icons-3-4'));
  expect(band).toBeTruthy();
  await clickCoordinate(page, quietSquare);
  await expect(page.locator('#selection-title')).toHaveText('Corner cafe');
  await setView(page, quietSquare, 16);
  await expect.poll(() => renderedPlaceIds(page)).toContain('node/21');
  await expect.poll(() => renderedPlaceIds(page)).toContain('node/20');
  const hasMovedBand = () => page.evaluate(() => Boolean(window.editorDebug.map.getLayer('place-icons-3-4')));
  // The applied move stays on the map outside its layer, and taking it back removes what it needed.
  await page.getByRole('button', {name: 'Layers', exact: true}).click();
  await page.locator('#browse').click();
  await expect.poll(hasMovedBand).toBe(true);
  await page.evaluate(() => window.viewerHarness.discardAll());
  await expect.poll(hasMovedBand).toBe(false);
  await expect(page.locator('#error')).toBeHidden();
});

test('a corrupt saved visibility level keeps the error beside a usable active mode', async ({page}, testInfo) => {
  const draft = draftForFixturePlace(0, {properties: {visibilityLevel: 99}});
  await openViewerHarness(page, testInfo.project.use.baseURL, 'overlay', {draft});
  await expect(page.locator('#error')).toContainText('invalid visibilityLevel 99');
  await chooseMode(page, 'places.geojson');
  await expect(page.locator('#error')).toContainText('invalid visibilityLevel 99');
  await expect(layerButton(page, 'places.geojson')).toHaveAttribute('aria-pressed', 'true');
  await setView(page, cornerCafe, 17);
  await clickCoordinate(page, cornerCafe);
  await expect(page.locator('#selection-source')).toHaveText('places.geojson · feature 0');
});
