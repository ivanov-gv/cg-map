import {test, expect} from '@playwright/test';
import {openMapHarness} from '../../tests/e2e/support/map-harness.mjs';

const rawVisibilityConfig = {
  version: 1,
  legacyFallbackLevel: 5,
  levels: [12, 14, 15, 16, 17].map((minZoom, index) => ({level: index + 1, minZoom}))
};
const rawPlaces = [
  ['sight', 'sights'],
  ['essential', 'essentials'],
  ['food', 'food'],
  ['shop', 'shops'],
  ['stay', 'stay']
].map(([id, category], index) => ({
  type: 'Feature',
  geometry: {type: 'Point', coordinates: [19.2627 + index * 0.00015, 42.4411]},
  properties: {id, name: `Place ${id}`, category, visibilityLevel: index + 1}
}));

async function openMap(page, testInfo) {
  await openMapHarness(page, testInfo.project.use.baseURL);
  await page.evaluate(() => window.mapHarness.waitForMapLoad());
}

async function renderedPlaceIcons(page) {
  return page.evaluate(() => {
    const map = window.mapHarness.getMap();
    const iconLayers = map
      .getStyle()
      .layers.map(layer => layer.id)
      .filter(id => id.startsWith('place-icons-'));
    const ids = map
      .queryRenderedFeatures({layers: iconLayers})
      .flatMap(feature =>
        JSON.parse(feature.properties.activeIds).map(id => ({
          id,
          category: feature.properties.category,
          level: feature.properties.visibilityLevel
        }))
      );

    return ids.sort((left, right) => left.id.localeCompare(right.id));
  });
}

async function renderedPlaceIds(page) {
  const icons = await renderedPlaceIcons(page);
  return icons.map(icon => icon.id);
}

async function installPlaces(page) {
  await page.evaluate(async ({rawPlaces, rawVisibilityConfig}) => {
    const map = window.mapHarness.getMap();
    const core = await import('/map-core/index.js');
    const {installPlaceDirectoryLayers, installPublicPlaceLayers} = await import('/map/public-map-layers.js');
    const visibilityConfig = core.parseVisibilityConfig(rawVisibilityConfig);
    const places = core.normalizePlaces(rawPlaces, visibilityConfig);
    const placeKeys = core.markerKeys(places);
    const markers = core.buildPlaceMarkers(places, placeKeys);

    installPublicPlaceLayers(map);
    installPlaceDirectoryLayers(map, places, visibilityConfig);
    map.getSource('places').setData({type: 'FeatureCollection', features: markers});
    map.jumpTo({center: [19.263, 42.4411], zoom: 16});
  }, {rawPlaces, rawVisibilityConfig});
}

async function moveMapTo(page, zoom) {
  await page.evaluate(async zoom => {
    const map = window.mapHarness.getMap();
    const idle = new Promise(resolve => map.once('idle', resolve));

    map.jumpTo({center: [19.263, 42.4411], zoom});
    map.triggerRepaint();
    await idle;
  }, zoom);
}

test('place icons follow country, district and street visibility thresholds', async ({page}, testInfo) => {
  await openMap(page, testInfo);
  await installPlaces(page);

  await moveMapTo(page, 8);
  await expect.poll(() => renderedPlaceIcons(page)).toEqual([]);
  expect(
    await page.evaluate(() => window.mapHarness.getMap().getStyle().layers.some(layer => layer.id === 'clusters'))
  ).toBe(false);

  await moveMapTo(page, 14.5);
  await expect.poll(() => renderedPlaceIcons(page)).toEqual([
    {id: 'essential', category: 'essentials', level: 2},
    {id: 'sight', category: 'sights', level: 1}
  ]);

  await moveMapTo(page, 16);
  await expect.poll(() => renderedPlaceIcons(page)).toEqual([
    {id: 'essential', category: 'essentials', level: 2},
    {id: 'food', category: 'food', level: 3},
    {id: 'shop', category: 'shops', level: 4},
    {id: 'sight', category: 'sights', level: 1}
  ]);
  expect(await page.evaluate(() => window.mapHarness.getMap().getSource('places')._data.features.length)).toBe(
    rawPlaces.length
  );
});

test('satellite visibility changes keep the same rendered place icons', async ({page}, testInfo) => {
  await openMap(page, testInfo);
  await installPlaces(page);

  const expectedIds = rawPlaces
    .filter(place => {
      const placeLevel = place.properties.visibilityLevel;
      const threshold = rawVisibilityConfig.levels.find(level => level.level === placeLevel).minZoom;
      return threshold <= 16;
    })
    .map(place => place.properties.id)
    .sort();
  await expect.poll(() => renderedPlaceIds(page)).toEqual(expectedIds);

  await page.locator('#menu-toggle').click();
  const satelliteToggle = page.getByRole('button', {name: 'Satellite', exact: true});
  await satelliteToggle.click();
  await expect(satelliteToggle).toHaveAttribute('aria-pressed', 'true');
  await expect
    .poll(() => page.evaluate(() => window.mapHarness.getMap().getLayoutProperty('satellite-preview', 'visibility')))
    .toBe('visible');
  await expect.poll(() => renderedPlaceIds(page)).toEqual(expectedIds);

  await satelliteToggle.click();
  await expect(satelliteToggle).toHaveAttribute('aria-pressed', 'false');
  await expect
    .poll(() => page.evaluate(() => window.mapHarness.getMap().getLayoutProperty('satellite-preview', 'visibility')))
    .toBe('none');
  await expect.poll(() => renderedPlaceIds(page)).toEqual(expectedIds);
});

test('keyboard zoom still works', {tag: ['@phone', '@phone-only']}, async ({page}, testInfo) => {
  await openMap(page, testInfo);
  const startingZoom = await page.evaluate(() => window.mapHarness.getMap().getZoom());

  await page.locator('#map canvas').focus();
  await page.keyboard.press('+');

  await expect
    .poll(() => page.evaluate(() => window.mapHarness.getMap().getZoom()))
    .toBeGreaterThan(startingZoom);
});