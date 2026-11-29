// The version 5 relief edit that needs a browser: map-core's own contours and summits layers must draw the working
// feature at once. This mounts only the preview component through the shared harness, without starting app.js.
import {test, expect} from '@playwright/test';
import {openReliefPreviewHarness} from '../../tests/e2e/support/relief-preview-harness.mjs';

const at = (east, north) => [19.26 + east * 0.0001, 42.44 + north * 0.0001];
const contourFeature = (elevation = 100) => ({
  type: 'Feature',
  properties: {entityId: 'derived:contour-100', kind: 'contour', elevation},
  geometry: {
    type: 'LineString',
    coordinates: [at(-10, -10), at(10, -10), at(10, 10), at(-10, 10), at(-10, -10)]
  }
});
const summitFeature = (name = 'Town hill', ele = 120) => ({
  type: 'Feature',
  properties: {entityId: 'node/70', kind: 'summit', name, ele, natural: 'peak'},
  geometry: {type: 'Point', coordinates: at(0, 0)}
});

const drawnBy = (page, publishedId) =>
  page.evaluate(async id =>
    (await window.reliefPreviewHarness.sourceFeatures(id)).map(({properties}) => [
      properties.kind,
      properties.elevation ?? null,
      properties.ele ?? null
    ]), publishedId);
// A line can be returned once per rendered tile, so the same object is read by its identity, not by a row count.
const renderedBy = page =>
  page.evaluate(() =>
    Object.fromEntries(
      window.reliefPreviewHarness
        .rendered(['edit-preview-contour-lines', 'edit-preview-summits'])
        .map(row => [row[0], row])
    )
  );

test('a version 5 relief edit reaches map-core contour and summit layers at once', async ({page}, testInfo) => {
  test.skip(testInfo.project.name === 'pages-mobile', 'Contours are edited on the desk.');
  await openReliefPreviewHarness(page, testInfo.project.use.baseURL, [contourFeature(), summitFeature()]);

  const layerIds = await page.evaluate(() => window.reliefPreviewHarness.layerIds());
  expect(layerIds).toEqual(expect.arrayContaining([
    'edit-preview-contour-lines',
    'edit-preview-contour-labels',
    'edit-preview-summits'
  ]));
  expect(await drawnBy(page, 'contour-lines')).toEqual([['contour', 100, null]]);
  expect(await drawnBy(page, 'summits')).toEqual([['summit', null, 120]]);

  await expect.poll(() => renderedBy(page)).toEqual({
    'derived:contour-100': ['derived:contour-100', null, 100, null],
    'node/70': ['node/70', 'Town hill', null, 120]
  });

  // One working-file update is enough: the same published layers show the new facts without a second mount.
  await page.evaluate(
    ({features}) => window.reliefPreviewHarness.show(features),
    {features: [contourFeature(140), summitFeature('Renamed hill', 160)]}
  );
  expect(await drawnBy(page, 'contour-lines')).toEqual([['contour', 140, null]]);
  expect(await drawnBy(page, 'summits')).toEqual([['summit', null, 160]]);
  await expect.poll(() => renderedBy(page)).toEqual({
    'derived:contour-100': ['derived:contour-100', null, 140, null],
    'node/70': ['node/70', 'Renamed hill', null, 160]
  });
});
