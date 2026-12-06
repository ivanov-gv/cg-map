// Card, address and entrance behaviour beside the modules that render it. These tests start the real card, interface
// and selection modules with a fake map: no app.js, MapLibre, network or archive data. Fixture facts are local.
import {test, expect} from '@playwright/test';
import {
  chooseSelectionResult,
  emitSelectionIdle,
  openSelectionHarness,
  selectionSnapshot,
  setSelectionCamera,
  setSelectionFilter,
  setSelectionHits,
  tapSelectionMap
} from '../../tests/e2e/support/selection-harness.mjs';
import {setInterfaceViewport} from '../../tests/e2e/support/interface-harness.mjs';
import {
  canonicalEntity,
  canonicalEntityHit,
  placeFeature,
  placeHit
} from '../../tests/e2e/support/selection-fixtures.mjs';

const SOURCE_DATE = '2026-10-17T20:20:51Z';
const FLIP_VIEWPORT = {width: 340, height: 250};

function openDetailsHarness(page, baseURL, options) {
  return openSelectionHarness(page, baseURL, {sourceDate: SOURCE_DATE, ...options});
}

const detailValue = (state, label) =>
  state.detailRows.find(row => row.label === label)?.value ?? null;

const markerSelected = (state, id) =>
  state.featureStates[`{"source":"canonical-entities","id":"${id}"}`]?.selected === true;

// Old interface.spec.mjs case 4207: one tap fills the card from recorded facts and selects only that listing's marker.
test('a tapped listing shows recorded facts and selects its own marker', async ({page}, testInfo) => {
  const first = placeFeature('node/42', [19.26, 42.44], {
    name: 'Café Ribnica',
    'addr:street': 'Njegoševa',
    'addr:housenumber': '12',
    opening_hours: 'Mo-Fr 07:00-23:00',
    phone: '+382 20 123 456',
    website: 'https://example.org/ribnica'
  });
  const second = placeFeature('node/43', [19.263, 42.44], {
    name: 'Second place',
    category: 'shops',
    kind: 'shop'
  });
  await openDetailsHarness(page, testInfo.project.use.baseURL, {
    places: [first, second],
    hits: [placeHit(['node/42'])]
  });
  await tapSelectionMap(page);

  const state = await selectionSnapshot(page);
  expect(state.cardHidden).toBe(false);
  expect(state.cardTitle).toBe('Café Ribnica');
  expect(state.cardEyebrow).toBe('Eat & drink');
  expect(state.cardSubtitle).toBe('Café · Njegoševa 12');
  expect(state.cardSource).toBe(
    'Source: OpenStreetMap, snapshot 17 Oct 2026. Hours are as recorded, not checked.'
  );
  expect(state.sectionTitles).toEqual(['Location and contacts', 'Opening hours', 'Nearby']);
  expect(detailValue(state, 'Address')).toBe('Njegoševa 12');
  expect(detailValue(state, 'Coordinates')).toMatch(/^42\./);
  expect(detailValue(state, 'Phone')).toBe('+382 20 123 456');
  expect(detailValue(state, 'Monday – Friday')).toBe('07:00–23:00');
  expect(state.detailRows.filter(row => row.section.includes('nearby')).map(row => row.value)).toEqual([
    'Second place · Shops · 246 m'
  ]);
  expect(state.links).toEqual([
    {name: 'Website ↗', href: 'https://example.org/ribnica'},
    {name: 'View source ↗', href: 'https://www.openstreetmap.org/node/42'}
  ]);
  expect(markerSelected(state, 'node/42')).toBe(true);
  expect(markerSelected(state, 'node/43')).toBe(false);
});

// Old interface.spec.mjs case 4505: a replacement selection must withdraw the previous marker ring.
test('choosing another listing replaces the card and moves the marker ring', async ({page}, testInfo) => {
  const first = placeFeature('node/42', [19.26, 42.44], {name: 'First place'});
  const second = placeFeature('node/43', [19.263, 42.44], {name: 'Second place'});
  await openDetailsHarness(page, testInfo.project.use.baseURL, {places: [first, second]});

  await chooseSelectionResult(page, 'node/42');
  await expect(page.locator('#place-name')).toHaveText('First place');
  let state = await selectionSnapshot(page);
  expect(markerSelected(state, 'node/42')).toBe(true);

  await chooseSelectionResult(page, 'node/43');
  await expect(page.locator('#place-name')).toHaveText('Second place');
  state = await selectionSnapshot(page);
  expect(markerSelected(state, 'node/42')).toBe(false);
  expect(markerSelected(state, 'node/43')).toBe(true);
  expect(state.currentResultId).toBe('node/43');
});

// Canonical entity facts remain with the selected identity; no footprint query contributes neighboring labels.
test('a building card uses only its own canonical facts and identity', async ({page}, testInfo) => {
  const first = canonicalEntity('way/1148607640', 'building', {
    building: 'apartments',
    'addr:street': 'Njegoševa',
    'addr:housenumber': '12',
    source: 'OpenStreetMap',
    website: 'https://example.org/first'
  });
  const second = canonicalEntity('way/1148607641', 'building', {
    building: 'commercial',
    'addr:street': 'Ulica Slobode',
    'addr:housenumber': '2',
    source: 'OpenStreetMap'
  });
  await openDetailsHarness(page, testInfo.project.use.baseURL, {
    canonicalEntities: [first, second],
    hits: [canonicalEntityHit(first.entityId)]
  });

  await tapSelectionMap(page);
  let state = await selectionSnapshot(page);
  expect(state.cardTitle).toBe('Building');
  expect(detailValue(state, 'Address')).toBe('Njegoševa 12');
  expect(detailValue(state, 'Entity ID')).toBe(first.entityId);
  expect(state.selected.point.entityId).toBe(first.entityId);
  await page.locator('#place-details a').first().focus();
  await setSelectionCamera(page, {center: [19, 42], zoom: 12});
  await emitSelectionIdle(page);
  expect(await page.evaluate(() => document.activeElement.textContent)).toBe('Website ↗');

  await setSelectionHits(page, [canonicalEntityHit(second.entityId)]);
  await tapSelectionMap(page);
  state = await selectionSnapshot(page);
  expect(detailValue(state, 'Address')).toBe('Ulica Slobode 2');
  expect(detailValue(state, 'Entity ID')).toBe(second.entityId);
  expect(JSON.stringify(state.detailRows)).not.toContain('Njegoševa 12');
});

// Old interface.spec.mjs case 6338: closing the card clears selection state while query, category and endpoints stay.
test('closing a selection clears its highlight without changing filters or endpoints', async ({page}, testInfo) => {
  const place = placeFeature('node/42', [19.26, 42.44], {category: 'food'});
  await openDetailsHarness(page, testInfo.project.use.baseURL, {
    places: [place],
    hits: [placeHit(['node/42'])]
  });
  await setSelectionFilter(page, {query: 'Place', category: 'food'});
  await tapSelectionMap(page);
  await page.locator('#point-from').click();

  await tapSelectionMap(page);
  await page.keyboard.press('Escape');
  const state = await selectionSnapshot(page);
  expect(state.cardHidden).toBe(true);
  expect(markerSelected(state, 'node/42')).toBe(false);
  expect(state.endpoints.from.coordinates).toEqual([19.26, 42.44]);
  expect(state.searchValue).toBe('Place');
  expect(state.activeCategory).toBe('food');
  await expect(page.locator('#categories button[data-category="food"]')).toHaveAttribute('aria-pressed', 'true');
});

// Old poi-visibility.spec.mjs case 2257: a changed filter closes a card whose listing no longer matches.
test('a filter change closes a selected listing that no longer matches', async ({page}, testInfo) => {
  await openDetailsHarness(page, testInfo.project.use.baseURL, {
    places: [
      placeFeature('node/42', [19.26, 42.44]),
      placeFeature('node/43', [19.261, 42.44])
    ],
    hits: [placeHit(['node/42'])]
  });
  await tapSelectionMap(page);
  expect((await selectionSnapshot(page)).cardHidden).toBe(false);

  await setSelectionFilter(page, {query: 'node/43'});
  const state = await selectionSnapshot(page);
  expect(state.cardHidden).toBe(true);
  expect(state.resultIds).toEqual(['node/43']);
  expect(markerSelected(state, 'node/42')).toBe(false);
});

// Old interface.spec.mjs case 6261: a replacement card on Flip keeps the first card's dock row as its return target.
test('a replacement Flip card keeps its dock origin and returning row @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  const first = placeFeature('node/42', [19.26, 42.44], {name: 'First place'});
  const second = placeFeature('node/43', [19.261, 42.44], {name: 'Second place'});
  await openDetailsHarness(page, testInfo.project.use.baseURL, {places: [first, second]});
  await setInterfaceViewport(page, FLIP_VIEWPORT, 'flip');
  await page.locator('#menu-toggle').click();
  await page.locator('.result[data-id="node/42"]').click();

  let state = await selectionSnapshot(page);
  expect(state.cardState).toBe('peek');
  expect(state.dockHidden).toBe(true);
  await setSelectionHits(page, [placeHit(['node/43'])]);
  await tapSelectionMap(page);
  state = await selectionSnapshot(page);
  expect(state.cardTitle).toBe('Second place');
  expect(state.cardState).toBe('peek');
  expect(state.selected.entityId).toBe('node/43');

  await page.locator('#close-place').dispatchEvent('click');
  state = await selectionSnapshot(page);
  expect(state.cardHidden).toBe(true);
  expect(state.view).toBe('dock');
  expect(state.focusedResultId).toBe('node/42');
});

// Old interface.spec.mjs case 3055: a programmatic row activation never moves focus to the row, so the selection itself
// must remember that row as the Flip return target.
test('a programmatic Flip row activation keeps its originating row for return focus @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  const place = placeFeature('node/42', [19.26, 42.44], {name: 'First place'});
  await openDetailsHarness(page, testInfo.project.use.baseURL, {places: [place]});
  await setInterfaceViewport(page, FLIP_VIEWPORT, 'flip');
  await page.locator('#menu-toggle').click();
  await page.locator('#search').focus();
  await chooseSelectionResult(page, 'node/42');

  let state = await selectionSnapshot(page);
  expect(state.cardState).toBe('peek');
  expect(state.focusedId).toBe('menu-toggle');
  await page.locator('#menu-toggle').click();
  state = await selectionSnapshot(page);
  expect(state.view).toBe('dock');
  expect(state.focusedResultId).toBe('node/42');
});
