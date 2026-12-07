// Map-tap selection and route endpoint behaviour beside map-selection.js. A fake map returns local hits, so these cases
// exercise the real selection policy without loading app.js, MapLibre, tiles or published data.
import {test, expect} from '@playwright/test';
import {
  clearSelectionEndpoints,
  openSelectionHarness,
  selectionSnapshot,
  setSelectionHits,
  tapSelectionMap
} from '../../tests/e2e/support/selection-harness.mjs';
import {setInterfaceViewport} from '../../tests/e2e/support/interface-harness.mjs';
import {
  canonicalEntity,
  canonicalEntityHit,
  placeFeature,
  placeHit,
  routeEndpointHit
} from '../../tests/e2e/support/selection-fixtures.mjs';
import {readPinnedArtifact} from '../../tests/pinned-data.mjs';
import {createBridgeTitlesByEntityId} from './map-selection.js';

const SOURCE_DATE = '2026-10-17T20:20:51Z';
let pinnedEntities;

function pinnedEntityById() {
  pinnedEntities ??= new Map(
    JSON.parse(readPinnedArtifact('map-catalog.json')).entities.map(entity => [entity.entityId, entity])
  );
  return pinnedEntities;
}

function openMapHarness(page, baseURL, options) {
  return openSelectionHarness(page, baseURL, {sourceDate: SOURCE_DATE, ...options});
}

// The first known identity in the first shared marker wins, and a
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

test('a canonical building pick supplies both route endpoints and clears together', async ({page}, testInfo) => {
  const building = canonicalEntity('way/1148607640', 'building', {
    building: 'apartments',
    'addr:street': 'Ulica Slobode',
    'addr:housenumber': '27-29'
  });
  await openMapHarness(page, testInfo.project.use.baseURL, {
    canonicalEntities: [building],
    hits: [canonicalEntityHit(building.entityId)]
  });

  await tapSelectionMap(page);
  expect((await selectionSnapshot(page)).cardTitle).toBe('Building');
  await page.locator('#point-from').click();
  await tapSelectionMap(page);
  await page.locator('#point-to').click();
  let state = await selectionSnapshot(page);
  expect(state.endpoints).toEqual({
    from: {name: 'Building', coordinates: [19.26, 42.44]},
    to: {name: 'Building', coordinates: [19.26, 42.44]}
  });
  expect(state.sources['route-points'].map(feature => feature.role)).toEqual(['from', 'to']);
  expect(state.routeEndpointsHidden).toBe(false);

  await clearSelectionEndpoints(page);
  state = await selectionSnapshot(page);
  expect(state.endpoints).toEqual({from: null, to: null});
  expect(state.sources['route-points']).toEqual([]);
  expect(state.routeEndpointsHidden).toBe(true);
});

test('a pinned bridge-deck tap selects and highlights the bridge owner', async ({page}, testInfo) => {
  const bridgeEntity = pinnedEntityById().get('way/777242277');
  const streetEntity = pinnedEntityById().get('local:0f9ed6ff-0a60-58c8-ba09-0f42a76b2d2e');
  expect(bridgeEntity).toBeTruthy();
  expect(streetEntity).toBeTruthy();
  const bridgeTitle = createBridgeTitlesByEntityId([...pinnedEntityById().values()]).get(bridgeEntity.entityId);

  await openMapHarness(page, testInfo.project.use.baseURL, {
    canonicalEntities: [bridgeEntity, streetEntity],
    bridgeTitlesByEntityId: {[bridgeEntity.entityId]: bridgeTitle},
    hits: [{
      layer: {id: 'canonical-entities'},
      properties: {
        entityId: 'way/28466013',
        streetEntityId: streetEntity.entityId,
        bridgeEntityId: bridgeEntity.entityId
      },
      geometry: {type: 'LineString', coordinates: [[19.258687, 42.443891], [19.259, 42.444]]}
    }]
  });

  await tapSelectionMap(page);
  const state = await selectionSnapshot(page);
  expect(state.cardTitle).toBe('Moskovski most');
  expect(state.selected.point.entityId).toBe(bridgeEntity.entityId);
  expect(state.detailRows.find(row => row.label === 'Entity ID')?.value).toBe(bridgeEntity.entityId);
  expect(state.featureStates[JSON.stringify({source: 'canonical-entities', id: bridgeEntity.entityId})])
    .toEqual({selected: true});
});

// The harness uses the real selection modules and stylesheet with a canonical entity hit.
test('a Flip building pick keeps its header and identity above Peek @phone @phone-only', {
  tag: ['@phone', '@phone-only']
}, async ({page}, testInfo) => {
  const building = canonicalEntity('way/1148607640', 'building', {
    building: 'apartments',
    'addr:street': 'Ulica Slobode',
    'addr:housenumber': '27-29'
  });
  await openMapHarness(page, testInfo.project.use.baseURL, {
    canonicalEntities: [building],
    hits: [canonicalEntityHit(building.entityId)]
  });
  await setInterfaceViewport(page, {width: 340, height: 250}, 'flip');
  await tapSelectionMap(page);

  const state = await selectionSnapshot(page);
  expect(state.cardState).toBe('peek');
  expect(state.cardEyebrow).toBe('Apartments');
  expect(state.cardTitle).toBe('Building');
  expect(await page.locator('#place-name').evaluate(element => getComputedStyle(element).textOverflow)).toBe('ellipsis');
  expect(state.selected.point.entityId).toBe(building.entityId);
});
