import test from 'node:test';
import assert from 'node:assert/strict';
import {readPinnedArtifact} from '../../tests/pinned-data.mjs';
import {pinnedLocateView} from '../../tests/pinned-locate-view.mjs';
import {focusFor, loadLocateView, locate} from '../data-client/map-data.js';
import {
  highlightResults,
  rankedResults,
  streetEntityIdsOf,
  searchCandidatesFor,
  visibleStreetSegments,
  visibleStreetSegmentsFor
} from './search.js';

const place = (id, name, coordinates, category = 'food') => ({
  type: 'Feature',
  geometry: {type: 'Point', coordinates},
  properties: {entityId: id, name, category, kind: category === 'food' ? 'cafe' : 'museum'}
});

const CAFE = place('node/1', 'Bulevar Cafe', [19.26065, 42.44195]);
const MARKET = place('node/2', 'Bulevar Market', [19.26085, 42.44205]);
const catalogEntities = JSON.parse(readPinnedArtifact('map-catalog.json')).entities;
const entitiesById = new Map(catalogEntities.map(entity => [entity.entityId, entity]));
const streets = catalogEntities;
const BULEVAR_STREET = streets.find(entity => entity.entityId === 'local:3adfad6f-3128-57a9-9abc-621a5f7ac448');
const ROAD = featureLine(BULEVAR_STREET.entityId, [19.250864, 42.422188]);
const BULEVAR_ROAD = featureLine(BULEVAR_STREET.entityId, [19.2607, 42.4419]);
const ADDRESSED_ENTITIES = ['way/1024226640', 'node/10564088183'].map(entityId => {
  const entity = entitiesById.get(entityId);
  assert.ok(entity, `pinned catalog must include ${entityId}`);
  return entity;
});
const UNLINKED_BUILDING = entitiesById.get('way/1024236929');
const SECTION_BUILDING = entitiesById.get('way/203273189');
const SECTION_ENTRANCE = entitiesById.get('node/13134438020');
const ADDRESSED_STREETS = [...new Set(
  ADDRESSED_ENTITIES.map(entity => entity.links['addr:streetEntityId'])
)].map(entityId => {
  const entity = entitiesById.get(entityId);
  assert.ok(entity, `pinned catalog must include linked street ${entityId}`);
  return entity;
});
const {view: locateView} = pinnedLocateView();
await loadLocateView({
  request: async () => ({ok: true, json: async () => locateView})
});
const CENTRE = locate(BULEVAR_STREET.entityId).point;

function featureLine(streetEntityId, firstCoordinate) {
  return {
    type: 'Feature',
    id: `way/${streetEntityId}`,
    geometry: {type: 'LineString', coordinates: [firstCoordinate, [firstCoordinate[0] + 0.001, firstCoordinate[1]]]},
    properties: {streetEntityId}
  };
}

test('visible street segments dedupe repeated tiles and ignore hits without canonical owners', () => {
  const map = {
    queryRenderedFeatures: () => [
      ROAD,
      {...ROAD},
      place('node/9', 'Bulevar Cafe', [19.25, 42.42]),
      {...ROAD, properties: {name: 'Unlinked road'}}
    ]
  };
  const features = visibleStreetSegments(map, ['canonical-roads']);

  assert.deepEqual(features, [ROAD]);
  assert.deepEqual(streetEntityIdsOf(features), new Set([BULEVAR_STREET.entityId]));
});

test('visible street segments are collected only while a query or category filters the directory', () => {
  const map = {queryRenderedFeatures: () => [ROAD, BULEVAR_ROAD]};
  assert.deepEqual(visibleStreetSegmentsFor({map, layers: ['canonical-roads'], hasExplicitFilter: false}), []);
  assert.deepEqual(
    visibleStreetSegmentsFor({map, layers: ['canonical-roads'], hasExplicitFilter: true}),
    [ROAD, BULEVAR_ROAD]
  );
});

test('candidate collection keeps places and returns matching canonical streets by entity identity', () => {
  const candidates = searchCandidatesFor({
    places: [CAFE, MARKET],
    streets: [BULEVAR_STREET],
    query: 'bulevar',
    category: null,
    markerKeys: new Map()
  });

  assert.deepEqual(
    candidates.map(candidate => [candidate.id, candidate.kind]),
    [
      ['node/1', 'place'],
      ['node/2', 'place'],
      [BULEVAR_STREET.entityId, 'street']
    ]
  );
  assert.equal(candidates[2].label, BULEVAR_STREET.facts.name);
  assert.deepEqual(candidates[2].coordinates, CENTRE);
  assert.deepEqual(candidates[2].focus, focusFor(BULEVAR_STREET.entityId));
});

test('a category suppresses canonical street rows', () => {
  const categoryOnly = searchCandidatesFor({
    places: [CAFE, MARKET],
    streets: [BULEVAR_STREET],
    query: 'bulevar',
    category: 'food'
  });
  assert.deepEqual(categoryOnly.map(candidate => candidate.id), ['node/1', 'node/2']);
});

test('house-number search uses canonical building and address identities, locations and focus', () => {
  const [building, address] = ADDRESSED_ENTITIES;
  const streetById = new Map(ADDRESSED_STREETS.map(street => [street.entityId, street]));
  for (const entity of [building, address]) {
    const street = streetById.get(entity.links['addr:streetEntityId']);
    const location = locate(entity.entityId);
    const query = `${street.facts.name} ${entity.facts['addr:housenumber']}`;
    const candidates = searchCandidatesFor({
      places: [],
      streets: ADDRESSED_STREETS,
      addressedEntities: ADDRESSED_ENTITIES,
      query,
      category: null
    });
    const [candidate] = candidates.filter(result => result.id === entity.entityId);

    assert.ok(candidate, `${entity.kind} ${entity.entityId} should match ${query}`);
    assert.equal(candidate.kind, entity.kind);
    assert.equal(candidate.label, query);
    assert.deepEqual(candidate.coordinates, location.point);
    assert.deepEqual(candidate.focus, focusFor(entity.entityId));
    assert.equal(rankedResults([candidate], location.point, location.point)[0].distanceText, '0 m');
    assert.equal(candidate.relatedStreetName, street.facts.name);
  }

  const categoryResults = searchCandidatesFor({
    places: [],
    streets: ADDRESSED_STREETS,
    addressedEntities: ADDRESSED_ENTITIES,
    query: '7',
    category: 'food'
  });
  assert.deepEqual(categoryResults, []);
});

test('a number query yields a building row for a pinned entity without a street link', () => {
  assert.ok(UNLINKED_BUILDING, 'pinned catalog must include a streetless numbered building');
  const [candidate] = searchCandidatesFor({
    places: [],
    streets: [],
    addressedEntities: [UNLINKED_BUILDING],
    query: UNLINKED_BUILDING.facts['addr:housenumber'],
    category: null
  });

  assert.equal(candidate.id, UNLINKED_BUILDING.entityId);
  assert.equal(candidate.kind, 'building');
  assert.equal(candidate.label, `Building ${UNLINKED_BUILDING.facts['addr:housenumber']}`);
  assert.deepEqual(candidate.coordinates, locate(UNLINKED_BUILDING.entityId).point);
  assert.deepEqual(candidate.focus, focusFor(UNLINKED_BUILDING.entityId));
});

test('building search uses pinned entrance and section identifiers', () => {
  assert.ok(SECTION_BUILDING, 'pinned catalog must include a numbered section building');
  assert.ok(SECTION_ENTRANCE, 'pinned catalog must include its section entrance');
  const candidates = searchCandidatesFor({
    places: [],
    streets: [],
    addressedEntities: [SECTION_BUILDING, SECTION_ENTRANCE],
    query: 'Ulaz Lamela 2',
    category: null
  });
  const [candidate] = candidates;

  assert.equal(candidates.length, 1);
  assert.equal(candidate.id, SECTION_BUILDING.entityId);
  assert.equal(candidate.kind, 'building');
  assert.equal(candidate.label, 'Building 24');
  assert.deepEqual(candidate.coordinates, locate(SECTION_BUILDING.entityId).point);
  assert.deepEqual(candidate.focus, focusFor(SECTION_BUILDING.entityId));
});

test('ranking uses the map centre without a fix and street bounds from the fix', () => {
  const candidates = searchCandidatesFor({
    places: [CAFE, MARKET],
    streets: [BULEVAR_STREET],
    query: 'bulevar',
    category: null
  });
  const fromCentre = rankedResults(candidates, CENTRE, null);
  assert.deepEqual(fromCentre.map(result => result.id), [BULEVAR_STREET.entityId, 'node/1', 'node/2']);
  assert.ok(fromCentre.every(result => result.distanceText === ''));

  const fromFix = rankedResults(candidates, CENTRE, MARKET.geometry.coordinates);
  assert.deepEqual(fromFix.map(result => result.id), ['node/2', 'node/1', BULEVAR_STREET.entityId]);
  assert.equal(fromFix[0].distanceText, '0 m');
  assert.equal(fromFix[2].distanceText, '861 m');
  assert.deepEqual(rankedResults(candidates, null, null), []);

  const westPlace = place('west', 'West Place', [19.25, 42.44]);
  const eastPlace = place('east', 'East Place', [19.28, 42.44]);
  const nearbyPlaces = searchCandidatesFor({
    places: [westPlace, eastPlace],
    streets: [],
    query: 'Place',
    category: null
  });
  const fromWest = rankedResults(nearbyPlaces, [19.25, 42.44], null);
  const fromEast = rankedResults(nearbyPlaces, [19.28, 42.44], null);
  assert.deepEqual(fromWest.map(result => result.id), ['west', 'east']);
  assert.deepEqual(fromEast.map(result => result.id), ['east', 'west']);
});

test('every in-view match is highlighted except the selected entity', () => {
  const candidates = [
    {id: 'node/1', kind: 'place', markerKey: 'marker/1', coordinates: CAFE.geometry.coordinates},
    {id: 'node/2', kind: 'place', markerKey: 'marker/2', coordinates: MARKET.geometry.coordinates},
    {id: 'node/off', kind: 'place', markerKey: 'marker/off', coordinates: [19.8, 42.8]},
    {id: BULEVAR_STREET.entityId, entityId: BULEVAR_STREET.entityId, kind: 'street', coordinates: CENTRE}
  ];
  const bounds = {contains: coordinates => coordinates[0] < 19.261};
  const filter = {
    candidates,
    visibleStreetEntityIds: new Set([BULEVAR_STREET.entityId]),
    bounds,
    hasQuery: true,
    hasCategory: false
  };

  assert.deepEqual(highlightResults({...filter, selectedId: ''}).map(result => result.id), [
    'node/1', 'node/2', BULEVAR_STREET.entityId
  ]);
  assert.deepEqual(highlightResults({...filter, selectedId: 'node/1'}).map(result => result.id), [
    'node/2', BULEVAR_STREET.entityId
  ]);
  assert.deepEqual(
    highlightResults({...filter, hasQuery: false, hasCategory: false, selectedId: ''}),
    []
  );
});
