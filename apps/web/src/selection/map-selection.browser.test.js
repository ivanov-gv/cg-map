// Map-tap selection and route endpoint behaviour beside map-selection.js. A fake map returns local hits, so these cases
// exercise the real selection policy without loading app.js, MapLibre, tiles or published data.
import {test, expect} from '@playwright/test';
import {
  chooseSelectionResult,
  clearSelectionEndpoints,
  closeSelectionCard,
  openSelectionHarness,
  selectionSnapshot,
  setSelectionHits,
  tapSelectionMap
} from '../../tests/e2e/support/selection-harness.mjs';
import {setInterfaceViewport} from '../../tests/e2e/support/interface-harness.mjs';
import {
  buildingGeometry,
  buildingHit,
  buildingNumberHit,
  entrance,
  entranceHit,
  featureCollectionOf,
  labelFeature,
  placeFeature,
  placeHit,
  routeEndpointHit,
  streetHit
} from '../../tests/e2e/support/selection-fixtures.mjs';

const SOURCE_DATE = '2026-10-17T20:20:51Z';

function openMapHarness(page, baseURL, options) {
  return openSelectionHarness(page, baseURL, {sourceDate: SOURCE_DATE, ...options});
}

// Old poi-visibility.spec.mjs cases 3487 and 3543: the first known identity in the first shared marker wins, and a
// route endpoint stays ahead of the marker beneath it on the next tap.
test('a shared marker opens its first known listing and a route endpoint wins over it', async ({page}, testInfo) => {
  await openMapHarness(page, testInfo.project.use.baseURL, {
    places: [
      placeFeature('node/42', [19.26, 42.44], {name: 'Museum'}),
      placeFeature('node/43', [19.26, 42.44], {name: 'Café'})
    ],
    hits: [placeHit(['node/missing', 'node/43']), placeHit(['node/42'])]
  });

  await tapSelectionMap(page);
  expect((await selectionSnapshot(page)).cardTitle).toBe('Café');
  await page.locator('#point-from').click();

  await setSelectionHits(page, [
    routeEndpointHit('Chosen from', 'from', [19.26, 42.44]),
    placeHit(['node/43'])
  ]);
  await tapSelectionMap(page);
  const state = await selectionSnapshot(page);
  expect(state.cardEyebrow).toBe('From point');
  expect(state.cardTitle).toBe('Chosen from');
  expect(state.endpoints.from.coordinates).toEqual([19.26, 42.44]);
});

// Old journeys.spec.mjs case 2704: a bare map point offers both roles, keeps them in place, and clears as one action.
test('map points keep both route roles and clear together', async ({page}, testInfo) => {
  await openMapHarness(page, testInfo.project.use.baseURL, {});

  await tapSelectionMap(page);
  expect((await selectionSnapshot(page)).cardTitle).toBe('Map point');
  await page.locator('#point-from').click();

  await tapSelectionMap(page);
  await page.locator('#point-to').click();
  let state = await selectionSnapshot(page);
  expect(state.endpoints).toEqual({
    from: {name: 'Map point', coordinates: [19.26, 42.44]},
    to: {name: 'Map point', coordinates: [19.26, 42.44]}
  });
  expect(state.sources['route-points'].map(feature => feature.role)).toEqual(['from', 'to']);
  expect(state.routeEndpointsHidden).toBe(false);

  await clearSelectionEndpoints(page);
  state = await selectionSnapshot(page);
  expect(state.endpoints).toEqual({from: null, to: null});
  expect(state.sources['route-points']).toEqual([]);
  expect(state.routeEndpointsHidden).toBe(true);
});

// Old journeys.spec.mjs case 4680: a house number opens the reviewed building address and point actions.
test('a house-number tap opens the recorded building address', async ({page}, testInfo) => {
  const properties = {
    footprintIndex: 0,
    'addr:street': 'Oktobarske revolucije',
    'addr:housenumber': '105,107'
  };
  await openMapHarness(page, testInfo.project.use.baseURL, {
    labels: featureCollectionOf([labelFeature(0, properties)]),
    hits: [buildingNumberHit(properties)]
  });

  await tapSelectionMap(page);
  const state = await selectionSnapshot(page);
  expect(state.cardEyebrow).toBe('Building');
  expect(state.cardTitle).toBe('Building 105,107');
  expect(state.detailRows.some(row => row.value === 'Oktobarske revolucije 105,107')).toBe(true);
  expect(state.filters['selected-buildings-outline']).toEqual(['==', ['id'], 0]);
  await expect(page.locator('#point-from')).toBeVisible();
});

// Old journeys.spec.mjs entrance cases: one building selection marks every entrance, and a door tap supplies its own
// endpoint. The repeated number variants are covered by point-selection's unit tests; this case covers map wiring.
test('a building entrance tap marks all doors and supplies its own endpoint', async ({page}, testInfo) => {
  const doors = [
    entrance(27, [19.2598, 42.44], {ref: 'M', lamela: 'P'}),
    entrance(32, [19.2602, 42.44])
  ];
  await openMapHarness(page, testInfo.project.use.baseURL, {
    labels: featureCollectionOf([
      labelFeature(0, {'addr:street': 'Ulica Slobode', building_number: '1', entrances: doors})
    ]),
    hits: [entranceHit(doors[0], doors[0].coordinates)]
  });

  await tapSelectionMap(page);
  let state = await selectionSnapshot(page);
  expect(state.cardEyebrow).toBe('Entrance');
  expect(state.cardTitle).toBe('27, Ulaz M, Lamela P');
  expect(state.filters['entrance-selection-arrows']).toEqual(['==', ['get', 'footprintIndex'], 0]);

  await page.locator('#point-to').click();
  state = await selectionSnapshot(page);
  expect(state.endpoints.to).toEqual({
    name: '27, Ulaz M, Lamela P',
    coordinates: doors[0].coordinates
  });
  await closeSelectionCard(page);
  expect((await selectionSnapshot(page)).filters['entrance-selection-arrows']).toEqual([
    '==',
    ['get', 'footprintIndex'],
    -1
  ]);
});

// Old interface.spec.mjs case 4129: a street row must use the same card facts and red outline as a map tap.
test('a street row and a map tap produce the same Road card and outline', async ({page}, testInfo) => {
  const hit = streetHit('Jerevanska');
  const result = {
    id: 'street/jerevanska',
    kind: 'street',
    label: 'Jerevanska',
    streetName: 'Jerevanska',
    feature: hit,
    coordinates: [19.26, 42.44]
  };
  await openMapHarness(page, testInfo.project.use.baseURL, {
    results: [result],
    hits: [hit]
  });

  await tapSelectionMap(page);
  const tapped = await selectionSnapshot(page);
  expect(tapped.cardTitle).toBe('Jerevanska');
  expect(tapped.cardEyebrow).toBe('Road');
  const tappedDetails = tapped.detailRows.map(row => row.value);
  await closeSelectionCard(page);

  await chooseSelectionResult(page, 'street/jerevanska');
  const chosen = await selectionSnapshot(page);
  expect(chosen.cardTitle).toBe(tapped.cardTitle);
  expect(chosen.cardEyebrow).toBe(tapped.cardEyebrow);
  expect(chosen.detailRows.map(row => row.value)).toEqual(tappedDetails);
  expect(chosen.filters['selected-roads-outline']).toEqual(['==', ['get', 'name'], 'Jerevanska']);
});

// Old interface.spec.mjs case 3073: a building pick on Flip keeps its truthful header, ellipsis and footprint outline
// while the card rests at Peek. The harness uses the real stylesheet and selection modules with a fake map.
test('a Flip building pick keeps its Building header and outline above Peek @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  const properties = {'addr:street': 'Ulica Slobode', 'addr:housenumber': '27-29'};
  await openMapHarness(page, testInfo.project.use.baseURL, {
    labels: featureCollectionOf([labelFeature(0, properties)]),
    hits: [buildingHit(0, buildingGeometry())]
  });
  await setInterfaceViewport(page, {width: 340, height: 250}, 'flip');
  await tapSelectionMap(page);

  const state = await selectionSnapshot(page);
  expect(state.cardState).toBe('peek');
  expect(state.cardEyebrow).toBe('Building');
  expect(state.cardTitle).toBe('Building 27-29');
  expect(await page.locator('#place-name').evaluate(element => getComputedStyle(element).textOverflow)).toBe('ellipsis');
  expect(state.filters['selected-buildings-outline']).toEqual(['==', ['id'], 0]);
  expect(state.selected.footprintIndex).toBe(0);
});
