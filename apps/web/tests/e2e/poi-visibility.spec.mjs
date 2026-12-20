import {test, expect} from '@playwright/test';
import {
  CAMERA_HOLD_MILLISECONDS,
  expectToHold,
  mapIdle,
  pinnedEntityById,
  routePinnedCatalog,
  routeTestPlaces
} from './helpers.mjs';
import {
  CENTER_LATITUDE_DEGREES,
  categoryThresholdPlaces,
  createPlaceFeature as place,
  featureCollection,
  queryExceptionPlaces,
  TILE_BOUNDARY_LONGITUDE_DEGREES
} from './support/search-fixtures.mjs';
import {parseJsonProperty} from './support/map-feature-properties.mjs';

// Software WebGL needs seconds per camera step, and these tests compare many exact camera steps.
test.describe.configure({timeout: 400000});

const THRESHOLDS = {1: 12, 2: 14, 3: 15, 4: 16, 5: 17};
// Interior of every viewport at zoom 17: 412 wide means about ±0.0011 degrees of longitude.
const ladder = () =>
  featureCollection(
    [1, 2, 3, 4, 5].flatMap((level) => [
      place(`l${level}-west`, level, -0.0002 * level, 0.00015 * level),
      place(`l${level}-east`, level, 0.0002 * level, -0.00015 * level)
    ])
  );
const eligible = (data, zoom) =>
  data.features
    .filter((feature) => zoom >= THRESHOLDS[feature.properties.visibilityLevel])
    .map((feature) => feature.properties.entityId)
    .sort();

async function open(
  page,
  data,
  center = [TILE_BOUNDARY_LONGITUDE_DEGREES, CENTER_LATITUDE_DEGREES],
  zoom = 17
) {
  if (data) await routeTestPlaces(page, data);
  await page.goto('./');
  await page.waitForFunction(
    () => window.kompasDebug?.map?.isStyleLoaded() && window.kompasDebug.map.getLayer('search-place')
  );
  await expect(page.locator('#loading')).toBeHidden();
  await camera(page, {center, zoom});
  await mapIdle(page);
}
const camera = (page, options) =>
  page.evaluate((cameraOptions) => window.kompasDebug.map.jumpTo(cameraOptions), options);

const listedIds = properties => {
  const activeIds = properties.activeIds;
  try {
    const parsedIds = parseJsonProperty(activeIds ?? '[]');
    if (Array.isArray(parsedIds)) return parsedIds;
    return typeof parsedIds === 'string' ? [parsedIds] : [];
  } catch {
    return typeof activeIds === 'string' ? [activeIds] : [];
  }
};

// What the icon layers actually drew, expanded from shared markers to the original listing IDs.
const renderedPlaceProperties = page =>
  page.evaluate(() => {
    const map = window.kompasDebug.map;
    const iconLayers = window.kompasDebug.selectableLayers.filter(layer => layer.startsWith('place-icons-'));
    const layers = [...iconLayers, 'search-place'];
    return map.queryRenderedFeatures({layers}).map(feature => feature.properties);
  });

const iconIds = async page => {
  const properties = await renderedPlaceProperties(page);
  return [...new Set(properties.flatMap(listedIds))].sort();
};

// One entry per drawn marker, without de-duplicating, so a listing drawn twice is visible.
const drawnListings = async page => {
  const properties = await renderedPlaceProperties(page);
  return properties.flatMap(listedIds).sort();
};
const expectIcons = (page, expected) => expect.poll(() => iconIds(page)).toEqual([...expected].sort());
const screenPoint = (page, coordinates) =>
  page.evaluate((coordinates) => {
    const map = window.kompasDebug.map;
    const screenPoint = map.project(coordinates);
    const canvasBounds = map.getCanvas().getBoundingClientRect();
    return {x: canvasBounds.left + screenPoint.x, y: canvasBounds.top + screenPoint.y};
  }, coordinates);
async function tap(page, coordinates) {
  await expect.poll(() => page.evaluate(() => window.kompasDebug.map.isMoving())).toBe(false);
  const {x, y} = await screenPoint(page, coordinates);
  await page.mouse.click(x, y);
}
async function openMenu(page) {
  if ((await page.locator('#menu-toggle').getAttribute('aria-expanded')) !== 'true')
    await page.locator('#menu-toggle').click();
}

// Every level's own threshold is a unit test of the layers in packages/map-core. What only an engine can prove is that its
// inclusive minzoom behaves at fractional zooms, the same at any threshold, so this crosses one, both ways.

test.describe('stability', () => {
  // page.route cannot replace a request the service worker answers, and the reload below must see the reordered input.
  test.use({serviceWorkers: 'block'});

});






test(
  'the camera holds still for a selected marker while the phone keyboard is open',
  {tag: ['@phone', '@phone-only']},
  async ({page}) => {
    const MIMOZA = pinnedEntityById().get('node/308967902');
    const coordinates = MIMOZA.iconPoint;
    await routePinnedCatalog(page);
    await open(page, null, coordinates);
    await page.locator('#search').click();
    await page.evaluate(() => {
      const viewport = new EventTarget();
      Object.assign(viewport, {height: 420, offsetTop: 0});
      Object.defineProperty(window, 'visualViewport', {configurable: true, value: viewport});
      window.dispatchEvent(new Event('resize'));
    });
    // Below the search panel, but near the edge of the small visible area, so a reveal would have to move the map.
    await page.evaluate(() => window.kompasDebug.map.panBy([150, 110], {duration: 0}));
    await expect.poll(() => iconIds(page)).toContain(MIMOZA.entityId);
    const before = await page.evaluate(() => window.kompasDebug.map.getCenter().toArray());
    await tap(page, coordinates);
    await expect(page.locator('#place-name')).toHaveText(MIMOZA.facts.name);
    await expectToHold(
      async () => expect(await page.evaluate(() => window.kompasDebug.map.getCenter().toArray())).toEqual(before),
      CAMERA_HOLD_MILLISECONDS
    );
    // The keyboard closes: the pending check now runs against the full map area.
    await page.evaluate(() => {
      Object.assign(window.visualViewport, {height: 840});
      window.dispatchEvent(new Event('resize'));
    });
    await expect
      .poll(() => page.evaluate(() => window.kompasDebug.map.getCenter().toArray()))
      .not.toEqual(before);
  }
);

test('a query keeps other places while the leading match keeps its icon exception', async ({page}) => {
  const data = featureCollection(queryExceptionPlaces);
  const hasPreview = (id) =>
    page.evaluate((key) => Boolean(window.kompasDebug.map.getFeatureState({source: 'places', id: key}).preview), id);
  await open(page, data, data.features[0].geometry.coordinates, 16);
  await page.locator('#search').fill('only-match');
  await expect.poll(() => drawnListings(page)).toEqual(['only-match', 'other']);
  await mapIdle(page);
  expect(await hasPreview('only-match')).toBe(false);
  expect(
    await page.evaluate(() => window.kompasDebug.map.queryRenderedFeatures({layers: ['search-place']}).length)
  ).toBe(0);
  await page.locator('#search').fill('');
  await mapIdle(page);
  expect(await hasPreview('only-match')).toBe(false);
});

test('a broad filter admits only eligible matches plus one exception that moves and clears', async ({page}) => {
  const data = ladder();
  await open(page, data);
  await page.locator('#search').fill('Place');
  // The leading result appears once the debounced filter applies.
  await expect
    .poll(() =>
      page.evaluate(() => window.kompasDebug.map.getSource('requested-place').serialize().data.features.length)
    )
    .toBe(1);
  await expect.poll(() => page.evaluate(() => window.kompasDebug.map.isMoving())).toBe(false);
  await camera(page, {center: [TILE_BOUNDARY_LONGITUDE_DEGREES, CENTER_LATITUDE_DEGREES], zoom: 9});
  const leading = await page.evaluate(() =>
    window.kompasDebug.map.getSource('requested-place').serialize().data.features
      .map(feature => feature.properties.activeIds)
  );
  expect(leading).toHaveLength(1);
  await expectIcons(page, leading.flatMap(activeIds => listedIds({activeIds})));

  // Choosing another result moves the single exception and keeps it through zooming out.
  await page.locator('.result[data-id="l5-east"]').click();
  await expect(page.locator('#place-name')).toHaveText('Place l5-east');
  // Opening the card may recenter the map around it, so each step below sets the center as well as the zoom.
  await expect.poll(() => page.evaluate(() => window.kompasDebug.map.isMoving())).toBe(false);
  await camera(page, {center: [TILE_BOUNDARY_LONGITUDE_DEGREES, CENTER_LATITUDE_DEGREES], zoom: 9});
  await expectIcons(page, ['l5-east']);
  // No listing is ever drawn twice: below, just below, at, and above its own threshold.
  for (const [zoom, expected] of [
    [9, ['l5-east']],
    [16.99, ['l5-east', ...eligible(data, 16.99)]],
    [17, eligible(data, 17)],
    [17.01, eligible(data, 17.01)]
  ]) {
    await camera(page, {center: [TILE_BOUNDARY_LONGITUDE_DEGREES, CENTER_LATITUDE_DEGREES], zoom});
    await expect.poll(() => drawnListings(page)).toEqual([...expected].sort());
  }
  // Phones have no visible close button; it stays available to screen readers.
  await page.locator('#close-place').dispatchEvent('click');
  await camera(page, {center: [TILE_BOUNDARY_LONGITUDE_DEGREES, CENTER_LATITUDE_DEGREES], zoom: 9});
  await expectIcons(page, []);

  // Clearing the filter removes the preview exception.
  await page.locator('#search').fill('');
  await expect
    .poll(() =>
      page.evaluate(() => window.kompasDebug.map.getSource('requested-place').serialize().data.features.length)
    )
    .toBe(0);
  await camera(page, {zoom: 9});
  await expectIcons(page, []);
});

test('a category keeps thresholds, untoggles cleanly, and leaves the directory complete', async ({page}) => {
  const data = featureCollection(categoryThresholdPlaces);
  await open(page, data, [TILE_BOUNDARY_LONGITUDE_DEGREES, CENTER_LATITUDE_DEGREES], 15);
  await expectIcons(page, ['cafe-low', 'shop']);
  await openMenu(page);
  const food = page.locator('#categories').getByRole('button', {name: 'Eat & drink', exact: true});
  await food.click();
  await expect.poll(() => page.evaluate(() => window.kompasDebug.map.isMoving())).toBe(false);
  await camera(page, {center: [TILE_BOUNDARY_LONGITUDE_DEGREES, CENTER_LATITUDE_DEGREES], zoom: 15});
  const leading = await page.evaluate(
    () => window.kompasDebug.map.getSource('requested-place').serialize().data.features[0].properties.activeIds
  );
  await expectIcons(page, [...new Set(['cafe-low', ...listedIds({activeIds: leading})])]);
  await food.click();
  await camera(page, {center: [TILE_BOUNDARY_LONGITUDE_DEGREES, CENTER_LATITUDE_DEGREES], zoom: 15});
  await expectIcons(page, ['cafe-low', 'shop']);
});

test('level metadata is an offline shell asset and offline reload keeps the same icons', async ({
  page,
  context
}) => {
  await open(page, null, [19.2627, 42.4411], 17);
  await expect.poll(async () => (await iconIds(page)).length).toBeGreaterThan(5);
  await expect.poll(() => page.evaluate(() => window.kompasDebug.map.areTilesLoaded())).toBe(true);
  await openMenu(page);
  await expect(page.locator('#download')).toBeEnabled();
  await page.locator('#download').click();
  await page.waitForFunction(() => window.kompasDebug.offline, null, {timeout: 60000});
  const manifest = await page.evaluate(() => fetch('data/manifest.json').then((response) => response.json()));
  expect(manifest.shell).toEqual(
    expect.arrayContaining([
      'data/place-visibility.json',
      'data/place-visibility-policy.json',
      'data/map-catalog.json',
      'data/transit-routes.json',
      'data/bus-stops.geojson',
      'map-core/place-visibility.js',
    ])
  );
  await page.locator('#menu-toggle').click();
  await camera(page, {center: [19.2627, 42.4411], zoom: 17});
  await expect.poll(() => page.evaluate(() => window.kompasDebug.map.areTilesLoaded())).toBe(true);
  await mapIdle(page);
  const online = await iconIds(page);
  await context.setOffline(true);
  await page.reload();
  await page.waitForFunction(
    () => window.kompasDebug?.offline && window.kompasDebug.map.getLayer('search-place')
  );
  await expect(page.locator('#loading')).toBeHidden();
  await camera(page, {center: [19.2627, 42.4411], zoom: 17});
  await expect.poll(() => page.evaluate(() => window.kompasDebug.map.areTilesLoaded())).toBe(true);
  await mapIdle(page);
  await expectIcons(page, online);
});
