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
  buildingGeometry,
  buildingHit,
  buildingNumberHit,
  entrance,
  featureCollectionOf,
  labelFeature,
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
  state.featureStates[`{"source":"places","id":"${id}"}`]?.selected === true;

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
    labels: featureCollectionOf([labelFeature(0, {'addr:street': 'Njegoševa', 'addr:housenumber': '12'})]),
    hits: [buildingHit(0), placeHit(['node/42'])]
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
  expect(detailValue(state, 'In the building at')).toBe('Njegoševa 12');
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

// Old interface.spec.mjs cases 4727 and 5720: the resolved address survives an idle refresh below the buildings layer,
// and a card chosen away from that layer still carries the same recorded address.
test('each listing keeps its building address while the map settles away', async ({page}, testInfo) => {
  const geometry = buildingGeometry();
  const first = placeFeature('node/42', [19.26, 42.44], {
    name: 'First in building',
    website: 'https://example.org/first'
  });
  const second = placeFeature('node/43', [19.2601, 42.4401], {
    name: 'Second in building',
    website: 'https://example.org/second'
  });
  await openDetailsHarness(page, testInfo.project.use.baseURL, {
    places: [first, second],
    labels: featureCollectionOf([labelFeature(0, {'addr:street': 'Njegoševa', 'addr:housenumber': '12'})]),
    hits: [buildingHit(0, geometry)]
  });

  for (const id of ['node/42', 'node/43']) {
    await chooseSelectionResult(page, id);
    expect(detailValue(await selectionSnapshot(page), 'In the building at')).toBe('Njegoševa 12');
    await page.locator('#place-details a').first().focus();
    await setSelectionCamera(page, {center: [19, 42], zoom: 12});
    await emitSelectionIdle(page);
    const state = await selectionSnapshot(page);
    expect(detailValue(state, 'In the building at')).toBe('Njegoševa 12');
    expect(await page.evaluate(() => document.activeElement.textContent)).toBe('Website ↗');
  }
});

// Old interface.spec.mjs case 4986: selecting another building must not carry the previous card's address forward.
test('a replacement card never carries the previous building address', async ({page}, testInfo) => {
  const first = placeFeature('node/42', [19.26, 42.44], {name: 'Address first place'});
  const outside = placeFeature('node/43', [20.8, 43.7], {name: 'Address outside place'});
  const second = placeFeature('node/44', [19.27, 42.45], {name: 'Address second place'});
  await openDetailsHarness(page, testInfo.project.use.baseURL, {
    places: [first, outside, second],
    labels: featureCollectionOf([
      labelFeature(0, {'addr:street': 'First street', 'addr:housenumber': '1'}),
      labelFeature(1, {'addr:street': 'Second street', 'addr:housenumber': '2'})
    ])
  });

  await setSelectionHits(page, [buildingHit(0)]);
  await chooseSelectionResult(page, 'node/42');
  expect(detailValue(await selectionSnapshot(page), 'In the building at')).toBe('First street 1');

  await setSelectionHits(page, []);
  await chooseSelectionResult(page, 'node/43');
  expect(detailValue(await selectionSnapshot(page), 'In the building at')).toBeNull();

  await setSelectionHits(page, [buildingHit(1)]);
  await chooseSelectionResult(page, 'node/44');
  const state = await selectionSnapshot(page);
  expect(detailValue(state, 'In the building at')).toBe('Second street 2');
  expect(JSON.stringify(state.detailRows)).not.toContain('First street 1');
});

// Old interface.spec.mjs case 5211: a building tap groups addresses, entrances and mapped places in one card.
test('a bare building card groups its addresses, entrances and places inside', async ({page}, testInfo) => {
  const inside = placeFeature('node/inside', [19.2601, 42.4401], {
    name: 'Inside café',
    opening_hours: 'Mo-Fr 08:00-18:00'
  });
  const doors = [
    entrance(27, [19.2598, 42.44], {ref: 'M'}),
    entrance(29, [19.2602, 42.44])
  ];
  const geometry = buildingGeometry();
  await openDetailsHarness(page, testInfo.project.use.baseURL, {
    places: [inside],
    labels: featureCollectionOf([
      labelFeature(0, {'addr:street': 'Ulica Slobode', entrances: doors})
    ]),
    hits: [
      buildingHit(0, geometry),
      buildingNumberHit({footprintIndex: 0, 'addr:street': 'Ulica Slobode', entrances: doors})
    ]
  });
  await tapSelectionMap(page);

  const state = await selectionSnapshot(page);
  expect(state.cardEyebrow).toBe('Building');
  expect(state.cardTitle).toBe('Building 27-29');
  expect(state.cardSource).toBe('Source: OpenStreetMap, snapshot 17 Oct 2026.');
  expect(state.sectionTitles).toEqual([
    'Addresses',
    'Entrances (marked on the map)',
    'Inside this building',
    'Details'
  ]);
  const rowsBySection = section =>
    state.detailRows.filter(row => row.section.includes(section)).map(row => row.value);
  expect(rowsBySection('addresses')).toEqual([
    'Ulica Slobode 27-29',
    'Ulica Slobode 27',
    'Ulica Slobode 29'
  ]);
  expect(rowsBySection('entrances')).toEqual([
    '27, Ulaz M · Ulica Slobode 27',
    '29 · Ulica Slobode 29'
  ]);
  expect(rowsBySection('inside-this-building')).toEqual([
    'Inside café · Café · Monday – Friday 08:00–18:00'
  ]);
  expect(state.filters['entrance-selection-arrows']).toEqual(['==', ['get', 'footprintIndex'], 0]);
  expect(state.fitCalls[0].positions).toHaveLength(3);
  await expect(page.getByRole('button', {name: 'To', exact: true})).toBeVisible();
  await page.locator('#point-to').click();
  expect((await selectionSnapshot(page)).endpoints.to).toEqual({
    name: 'Building 27-29',
    coordinates: [19.26, 42.44]
  });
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
  expect(state.selected.placeId).toBe('node/43');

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
