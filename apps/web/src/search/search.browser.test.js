// Search bugs that need a browser but not the whole app. Each test mounts the search bar, result list and highlight
// layers through the Web harness in tests/e2e/support, so a broken row or mark is found without app.js or its panels.
import {test, expect} from '@playwright/test';
import {openSearchHarness} from '../../tests/e2e/support/search-harness.mjs';
import {
  alphaSearchPlaces,
  categoryThresholdPlaces,
  nearbySearchPlaces,
  queryExceptionPlaces
} from '../../tests/e2e/support/search-fixtures.mjs';

const CENTRE = [19.2607, 42.4419];
const place = (id, name, coordinates, category = 'food', visibilityLevel = 5) => ({
  type: 'Feature',
  geometry: {type: 'Point', coordinates},
  properties: {id, name, category, kind: category === 'food' ? 'cafe' : 'museum', visibilityLevel}
});
const label = (street, number, coordinates, footprintIndex) => ({
  type: 'Feature',
  geometry: {type: 'Point', coordinates},
  properties: {'addr:street': street, 'addr:housenumber': String(number), footprintIndex}
});
const road = (name, firstCoordinate) => ({
  type: 'Feature',
  id: `way/${name}`,
  geometry: {type: 'LineString', coordinates: [firstCoordinate, [firstCoordinate[0] + 0.001, firstCoordinate[1]]]},
  properties: {name}
});

const PLACES = [
  place('node/1', 'Bulevar Cafe', [19.26065, 42.44195]),
  place('node/2', 'Bulevar Market', [19.26085, 42.44205]),
  place('node/3', 'Threshold Cafe', [19.26068, 42.44192], 'food', 1),
  place('node/4', 'Threshold Market', [19.26095, 42.44208], 'food', 5),
  place('node/5', 'Museum', [19.2605, 42.44215], 'sights')
];
const LABELS = [
  label('Bulevar Stanka Dragojevića', 18, CENTRE, 4),
  label('Njegoševa ulica', 13, [19.26055, 42.44192], 5),
  label('Jerevanska', 4, [19.250864, 42.422188], 7),
  label('Planinska ulica', 77, [19.8, 42.8], 6)
];
const ROADS = [road('Jerevanska', [19.250864, 42.422188]), road('Bulevar Stanka Dragojevića', CENTRE)];
const FIRST_FIX = {coordinates: [19.26085, 42.44205], accuracy: 18};
const CENTRE_FIX = {coordinates: CENTRE, accuracy: 19};

test.use({serviceWorkers: 'block'});

test.beforeEach(async ({page}, testInfo) => {
  await openSearchHarness(page, testInfo.project.use.baseURL);
  await page.evaluate(
    ({places, labels, roads, centre}) => window.installSearchHarness({places, labels, roads, centre}),
    {places: PLACES, labels: LABELS, roads: ROADS, centre: CENTRE}
  );
});

const snapshot = page => page.evaluate(() => window.searchHarness.snapshot());
const rows = async page => (await snapshot(page)).rows;
const rowIds = async page => (await rows(page)).map(row => row.id);
const sortedRowIds = async page => (await rowIds(page)).sort();

test('a typed query lists place, address and street rows with their symbols and no invented distance', async ({page}) => {
  await page.locator('#search').fill('bulevar');

  const currentSnapshot = await snapshot(page);
  expect(currentSnapshot.rows.map(row => row.id)).toEqual([
    'footprint/4',
    'street/bulevar-stanka-dragojevica',
    'node/1',
    'node/2'
  ]);
  expect(currentSnapshot.rings).toEqual(['node/1', 'node/2']);
  expect(currentSnapshot.center).toEqual(CENTRE);
  const currentRows = currentSnapshot.rows;
  expect(currentRows.find(row => row.id === 'footprint/4')).toMatchObject({
    kind: 'address',
    symbol: '📍',
    label: 'Bulevar Stanka Dragojevića 18'
  });
  expect(currentRows.find(row => row.id === 'node/1')).toMatchObject({kind: 'place', symbol: 'C'});
  expect(currentRows.find(row => row.id === 'street/bulevar-stanka-dragojevica')).toMatchObject({
    kind: 'street',
    symbol: '🛣',
    label: 'Bulevar Stanka Dragojevića'
  });
  expect(currentRows.every(row => row.distance === null)).toBe(true);
  expect((await snapshot(page)).markerVisibility).toBe('visible');

  await page.locator('#search').fill('13');
  expect(await rowIds(page)).toEqual(['footprint/5']);
  expect((await rows(page))[0]).toMatchObject({kind: 'building', symbol: '🏢', label: 'Njegoševa ulica 13'});
});

test('an empty query lists nearby places nearest first', async ({page}) => {
  await page.evaluate(places => window.searchHarness.setPlaces(places), nearbySearchPlaces);
  expect(await rowIds(page)).toEqual(['nearby/0', 'nearby/1', 'nearby/2', 'nearby/3', 'nearby/4', 'nearby/5']);
});

test('a moved nearby list keeps focus on the same result row', async ({page}) => {
  const firstRow = page.locator('.result').first();
  const focusedId = await firstRow.getAttribute('data-id');
  expect(focusedId).toBe('node/3');
  await firstRow.focus();

  await page.evaluate(centre => window.searchHarness.jumpTo(centre), PLACES[1].geometry.coordinates);

  expect((await rowIds(page))[0]).toBe('node/2');
  await expect(page.locator('.result:focus')).toHaveAttribute('data-id', focusedId);
});

test('a street row and a building row keep their card journey while the query changes', async ({page}) => {
  await page.locator('#search').fill('jerevanska');
  expect(await rowIds(page)).toEqual(['street/jerevanska', 'footprint/7']);

  await page.locator('#search').fill('13');
  await page.locator('.result').click();
  expect((await snapshot(page)).cardTitle).toBe('Njegoševa ulica 13');
  await page.locator('#card-close').click();
  expect(await rowIds(page)).toEqual(['footprint/5']);
});

test('category and query filters keep matching rows and markers until both clear', async ({page}) => {
  await page.evaluate(places => window.searchHarness.setPlaces(places), alphaSearchPlaces);
  await page.evaluate(() => window.searchHarness.setCategory('food'));
  expect(await sortedRowIds(page)).toEqual(['node/101', 'node/102']);
  expect((await snapshot(page)).rings).toEqual(['node/101', 'node/102']);

  await page.locator('#search').fill('alpha');
  expect(await sortedRowIds(page)).toEqual(['node/101']);
  expect((await snapshot(page)).rings).toEqual(['node/101']);

  await page.locator('#clear-search').click();
  await expect(page.locator('#search')).toHaveValue('');
  expect(await sortedRowIds(page)).toEqual(['node/101', 'node/102']);
  expect((await snapshot(page)).rings).toEqual(['node/101', 'node/102']);

  await page.locator('#search').fill('alpha');
  expect(await sortedRowIds(page)).toEqual(['node/101']);
  expect((await snapshot(page)).rings).toEqual(['node/101']);
  await page.evaluate(() => window.searchHarness.setCategory(null));
  await expect(page.locator('#search')).toHaveValue('alpha');
  expect(await sortedRowIds(page)).toEqual(['node/101', 'node/103', 'node/104']);
  expect((await snapshot(page)).rings).toEqual(['node/101', 'node/103', 'node/104']);

  await page.locator('#clear-search').click();
  await expect(page.locator('#search')).toHaveValue('');
  expect(await sortedRowIds(page)).toEqual(['node/101', 'node/102', 'node/103', 'node/104']);
  expect((await snapshot(page)).rings).toEqual([]);
  expect((await snapshot(page)).markerVisibility).toBe('none');
});

test('category switching filters all nearby rows and returning to All keeps the query', async ({page}) => {
  await page.evaluate(places => window.searchHarness.setPlaces(places), nearbySearchPlaces);
  expect(await sortedRowIds(page)).toEqual(['nearby/0', 'nearby/1', 'nearby/2', 'nearby/3', 'nearby/4', 'nearby/5']);

  await page.evaluate(() => window.searchHarness.setCategory('food'));
  expect(await sortedRowIds(page)).toEqual(['nearby/1', 'nearby/3', 'nearby/5']);

  await page.evaluate(() => window.searchHarness.setCategory('shops'));
  expect(await sortedRowIds(page)).toEqual(['nearby/0', 'nearby/2', 'nearby/4']);

  await page.evaluate(() => window.searchHarness.setCategory(null));
  expect(await sortedRowIds(page)).toEqual(['nearby/0', 'nearby/1', 'nearby/2', 'nearby/3', 'nearby/4', 'nearby/5']);

  await page.locator('#search').fill('Nearby');
  await page.evaluate(() => window.searchHarness.setCategory('shops'));
  await expect(page.locator('#search')).toHaveValue('Nearby');
  expect(await sortedRowIds(page)).toEqual(['nearby/0', 'nearby/2', 'nearby/4']);

  await page.evaluate(() => window.searchHarness.setCategory(null));
  await expect(page.locator('#search')).toHaveValue('Nearby');
  expect(await sortedRowIds(page)).toEqual(['nearby/0', 'nearby/1', 'nearby/2', 'nearby/3', 'nearby/4', 'nearby/5']);
});

test('a query excludes other places from its result rows', async ({page}) => {
  await page.evaluate(places => window.searchHarness.setPlaces(places), queryExceptionPlaces);
  await page.locator('#search').fill('only-match');

  expect(await rowIds(page)).toEqual(['only-match']);
});

test('a category filters POI result rows and All restores the full directory', async ({page}) => {
  await page.evaluate(places => window.searchHarness.setPlaces(places), categoryThresholdPlaces);
  await page.evaluate(() => window.searchHarness.setCategory('food'));
  expect(await sortedRowIds(page)).toEqual(['cafe-high', 'cafe-low']);

  await page.evaluate(() => window.searchHarness.setCategory(null));
  expect(await sortedRowIds(page)).toEqual(['cafe-high', 'cafe-low', 'shop']);
});

test('a GPS fix orders rows by distance and a card freezes that order until it closes', async ({page}) => {
  await page.evaluate(origin => window.searchHarness.setOrigin(origin), FIRST_FIX);
  await expect(page.locator('#position-badge')).toHaveAttribute('data-state', 'live');
  await expect(page.locator('#position-status')).toHaveText('±18 m');
  await page.locator('#search').fill('bulevar');
  expect(await rowIds(page)).toEqual(['node/2', 'node/1', 'footprint/4', 'street/bulevar-stanka-dragojevica']);
  const withFix = await rows(page);
  expect(withFix[0].distance).toBe('0 m');
  expect(withFix[2].distance).toMatch(/^\d+ m$/);

  await page.locator('.result[data-id="node/2"]').click();
  await page.evaluate(origin => window.searchHarness.setOrigin(origin), CENTRE_FIX);
  await expect(page.locator('#position-status')).toHaveText('±19 m');
  expect(await rowIds(page)).toEqual(['node/2', 'node/1', 'footprint/4', 'street/bulevar-stanka-dragojevica']);

  // Switching cards keeps the deferred order until the last card closes, not just the first selection.
  await page.locator('.result[data-id="node/1"]').click();
  await expect(page.locator('#card-title')).toHaveText('Bulevar Cafe');
  expect(await rowIds(page)).toEqual(['node/2', 'node/1', 'footprint/4', 'street/bulevar-stanka-dragojevica']);

  await page.locator('#card-close').click();
  expect(await rowIds(page)).toEqual(['footprint/4', 'street/bulevar-stanka-dragojevica', 'node/1', 'node/2']);
  expect((await rows(page))[0].distance).toBe('0 m');
});

test('an off-screen result reveals its location, while an in-focus one keeps the camera', async ({page}) => {
  await page.locator('#search').fill('77');
  const before = await snapshot(page);
  await page.locator('.result').click();
  const revealed = await snapshot(page);
  expect(revealed.center).not.toEqual(before.center);
  expect(revealed.zoom).toBeGreaterThanOrEqual(15);

  await page.locator('#card-close').click();
  await page.evaluate(centre => window.searchHarness.jumpTo(centre), CENTRE);
  await page.locator('#search').fill('13');
  const atCentre = await snapshot(page);
  await page.locator('.result').click();
  expect((await snapshot(page)).center).toEqual(atCentre.center);
  expect((await snapshot(page)).zoom).toEqual(atCentre.zoom);
});
