// Search bugs that need a browser but not the whole app. Each test mounts the search bar, result list and highlight
// layers through the Web harness in tests/e2e/support, so a broken row or mark is found without app.js or its panels.
import {test, expect} from '@playwright/test';
import {openSearchHarness} from '../../tests/e2e/support/search-harness.mjs';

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

test('a typed query lists place, address and street rows with their symbols and no invented distance', async ({page}) => {
  await page.locator('#search').fill('bulevar');

  expect(await rowIds(page)).toEqual(['footprint/4', 'street/bulevar-stanka-dragojevica', 'node/1', 'node/2']);
  const currentRows = await rows(page);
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

test('a street row draws a green outline and a chosen result drops out of the green set', async ({page}) => {
  await page.locator('#search').fill('jerevanska');
  expect(await rowIds(page)).toEqual(['street/jerevanska', 'footprint/7']);
  expect((await snapshot(page)).streetFilter).toEqual(['in', ['get', 'name'], ['literal', ['Jerevanska']]]);
  expect((await snapshot(page)).buildingFilter).toEqual(['in', ['id'], ['literal', []]]);

  await page.locator('#search').fill('13');
  expect((await snapshot(page)).buildingFilter).toEqual(['in', ['id'], ['literal', [5]]]);
  await page.locator('.result').click();
  expect((await snapshot(page)).buildingFilter).toEqual(['in', ['id'], ['literal', []]]);
  expect((await snapshot(page)).cardTitle).toBe('Njegoševa ulica 13');
  await page.locator('#card-close').click();
  expect((await snapshot(page)).buildingFilter).toEqual(['in', ['id'], ['literal', [5]]]);
});

test('a category keeps its marks when the query is cleared, and clearing both removes them', async ({page}) => {
  await page.locator('#search').fill('bulevar');
  expect((await snapshot(page)).rings).toEqual(['node/1', 'node/2']);
  await page.evaluate(() => window.searchHarness.setCategory('food'));

  await page.locator('#clear-search').click();
  await expect(page.locator('#search')).toHaveValue('');
  expect((await snapshot(page)).rings).toEqual([
    'node/1',
    'node/2',
    'node/3',
    'node/4'
  ]);
  expect((await snapshot(page)).markerVisibility).toBe('visible');

  await page.evaluate(() => window.searchHarness.setCategory(null));
  expect((await snapshot(page)).rings).toEqual([]);
  expect((await snapshot(page)).markerVisibility).toBe('none');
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
