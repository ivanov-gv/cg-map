import {test, expect} from '@playwright/test';
import {
  addUnderCross,
  applyEdit,
  chooseLayer,
  exportChangeset,
  operationsOn,
  startDrawing,
  tapAt
} from './city-steps.mjs';
import {openFixtureCity} from './fixture-city.mjs';

const isPhone = testInfo => testInfo.project.name === 'pages-mobile';

// At the desk a point is clicked; a phone adds it under the fixed cross.
async function placePoint(page, position, phone) {
  if (phone) await addUnderCross(page, position);
  else await tapAt(page, position);
}

test.beforeEach(async ({page}) => {
  await openFixtureCity(page);
});

test('a bridge is changed from its deck, and a drawn rail stays marked on the map', async ({page}, testInfo) => {
  const phone = isPhone(testInfo);
  await chooseLayer(page, 'roads', [0, 0]);
  // New bridges cannot be imported, so none is offered to draw.
  const tools = page.getByRole('button', {name: 'Tools', exact: true});
  await tools.click();
  await expect(page.locator('#draw-choices button')).toHaveText(['Draw road', 'Draw path']);
  await tools.click();
  // The deck beside the road is the bridge; the road itself is picked where it runs.
  await tapAt(page, [0.6, 1]);
  await expect(page.locator('#selection-source')).toHaveText('bridges.geojson · way/33');
  await page.locator('[name="name"]').fill('Old bridge');
  await applyEdit(page);

  await chooseLayer(page, 'railways', [0, 5]);
  await startDrawing(page, 'Draw rail');
  await placePoint(page, [-2, 6], phone);
  await placePoint(page, [2, 6], phone);
  await page.locator('#mode-done').click();
  await applyEdit(page);
  const amberLines = () =>
    page.evaluate(() =>
      window.editorDebug.map
        .queryRenderedFeatures({layers: ['editor-source-line']})
        .filter(({properties}) => properties.objectState === 'applied').length
    );
  await expect.poll(amberLines).toBeGreaterThan(0);

  const {changeset} = await exportChangeset(page, testInfo);
  const [bridge] = operationsOn(changeset, 'bridges.geojson');
  expect(bridge.reference).toEqual({entityId: 'way/33'});
  expect(bridge.after.properties).toEqual({...bridge.before.properties, name: 'Old bridge'});
  const [rail] = operationsOn(changeset, 'railways.geojson');
  expect(rail.operation).toBe('add');
  expect(rail.after.properties.kind).toBe('rail');
  expect(rail.after.geometry.type).toBe('LineString');
});
