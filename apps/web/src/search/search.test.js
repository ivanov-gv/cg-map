import test from 'node:test';
import assert from 'node:assert/strict';
import {indexBuildingLabels} from '../shared/core.js';
import {
  highlightResults,
  rankedResults,
  roadNamesOf,
  searchCandidatesFor,
  visibleRoadFeatures,
  visibleRoadsFor
} from './search.js';

const place = (id, name, coordinates, category = 'food') => ({
  type: 'Feature',
  geometry: {type: 'Point', coordinates},
  properties: {id, name, category, kind: category === 'food' ? 'cafe' : 'museum'}
});

const label = (street, number, coordinates, footprintIndex) => ({
  type: 'Feature',
  geometry: {type: 'Point', coordinates},
  properties: {'addr:street': street, 'addr:housenumber': String(number), footprintIndex}
});

const CENTRE = [19.2607, 42.4419];
const CAFE = place('node/1', 'Bulevar Cafe', [19.26065, 42.44195]);
const MARKET = place('node/2', 'Bulevar Market', [19.26085, 42.44205]);
const ADDRESS = label('Bulevar Stanka Dragojevića', 18, CENTRE, 4);
const JEREVANSKA = label('Jerevanska', 4, [19.250864, 42.422188], 7);
const BUILDING = label('Njegoševa ulica', 13, [19.26055, 42.44192], 5);
const ROAD = featureLine('Jerevanska', [19.250864, 42.422188]);
const BULEVAR_ROAD = featureLine('Bulevar Stanka Dragojevića', [19.2607, 42.4419]);

function featureLine(name, firstCoordinate) {
  return {
    type: 'Feature',
    id: `way/${name}`,
    geometry: {type: 'LineString', coordinates: [firstCoordinate, [firstCoordinate[0] + 0.001, firstCoordinate[1]]]},
    properties: {name}
  };
}

test('visible road features dedupe repeated tiles and ignore unnamed points', () => {
  const map = {
    queryRenderedFeatures: () => [
      ROAD,
      {...ROAD},
      place('node/9', 'Jerevanska Cafe', [19.25, 42.42]),
      featureLine('', [19.25, 42.42])
    ]
  };
  const features = visibleRoadFeatures(map, ['minor-roads']);

  assert.deepEqual(features, [ROAD]);
  assert.deepEqual(roadNamesOf(features), new Set(['Jerevanska']));
});

test('visible roads are collected only while a query or category filters the directory', () => {
  const map = {queryRenderedFeatures: () => [ROAD, BULEVAR_ROAD]};
  assert.deepEqual(visibleRoadsFor({map, layers: ['minor-roads'], hasExplicitFilter: false}), []);
  assert.deepEqual(visibleRoadsFor({map, layers: ['minor-roads'], hasExplicitFilter: true}), [ROAD, BULEVAR_ROAD]);
});

test('candidate collection keeps places, address labels and one row per matching street', () => {
  const candidates = searchCandidatesFor({
    places: [CAFE, MARKET],
    labels: indexBuildingLabels({type: 'FeatureCollection', features: [ADDRESS, JEREVANSKA, BUILDING]}),
    roads: [ROAD, BULEVAR_ROAD],
    query: 'bulevar',
    category: null,
    markerKeys: new Map(),
    referencePoint: CENTRE
  });

  assert.deepEqual(
    candidates.map(candidate => [candidate.id, candidate.kind]),
    [
      ['node/1', 'place'],
      ['node/2', 'place'],
      ['footprint/4', 'address'],
      ['street/bulevar-stanka-dragojevica', 'street']
    ]
  );
  assert.equal(candidates.find(candidate => candidate.kind === 'address').label, 'Bulevar Stanka Dragojevića 18');
});

test('a number query yields a building row, and a category suppresses label and street rows', () => {
  const numberQuery = searchCandidatesFor({
    places: [],
    labels: indexBuildingLabels({type: 'FeatureCollection', features: [ADDRESS, BUILDING]}),
    roads: [],
    query: '13',
    category: null,
    referencePoint: CENTRE
  });
  assert.deepEqual(
    numberQuery.map(candidate => [candidate.id, candidate.kind]),
    [['footprint/5', 'building']]
  );

  const categoryOnly = searchCandidatesFor({
    places: [CAFE, MARKET],
    labels: indexBuildingLabels({type: 'FeatureCollection', features: [ADDRESS]}),
    roads: [BULEVAR_ROAD],
    query: 'bulevar',
    category: 'food',
    referencePoint: CENTRE
  });
  assert.deepEqual(categoryOnly.map(candidate => candidate.id), ['node/1', 'node/2']);
});

test('ranking orders from the map centre without a fix and from the fix when one exists', () => {
  const candidates = searchCandidatesFor({
    places: [CAFE, MARKET],
    labels: indexBuildingLabels({type: 'FeatureCollection', features: [ADDRESS]}),
    query: 'bulevar',
    category: null,
    referencePoint: CENTRE
  });
  const fromCentre = rankedResults(candidates, CENTRE, null);
  assert.deepEqual(fromCentre.map(result => result.id), [
    'footprint/4',
    'street/bulevar-stanka-dragojevica',
    'node/1',
    'node/2'
  ]);
  assert.ok(fromCentre.every(result => result.distanceText === ''));

  const fromFix = rankedResults(candidates, CENTRE, MARKET.geometry.coordinates);
  assert.deepEqual(fromFix.map(result => result.id), [
    'node/2',
    'node/1',
    'footprint/4',
    'street/bulevar-stanka-dragojevica'
  ]);
  assert.equal(fromFix[0].distanceText, '0 m');
  assert.match(fromFix[2].distanceText, /^\d+ m$/);
  assert.deepEqual(rankedResults(candidates, null, null), []);

  const westPlace = place('west', 'West Place', [19.25, 42.44]);
  const eastPlace = place('east', 'East Place', [19.28, 42.44]);
  const nearbyPlaces = searchCandidatesFor({
    places: [westPlace, eastPlace],
    labels: indexBuildingLabels({type: 'FeatureCollection', features: []}),
    roads: [],
    query: 'Place',
    category: null,
    referencePoint: [19.26, 42.44]
  });
  const fromWest = rankedResults(nearbyPlaces, [19.25, 42.44], null);
  const fromEast = rankedResults(nearbyPlaces, [19.28, 42.44], null);
  assert.deepEqual(fromWest.map(result => result.id), ['west', 'east']);
  assert.deepEqual(fromEast.map(result => result.id), ['east', 'west']);
});

test('every in-view match is highlighted, except the selected result and its footprint', () => {
  const candidates = [
    {id: 'node/1', kind: 'place', markerKey: 'marker/1', coordinates: CAFE.geometry.coordinates},
    {id: 'node/2', kind: 'place', markerKey: 'marker/2', coordinates: MARKET.geometry.coordinates},
    {id: 'node/off', kind: 'place', markerKey: 'marker/off', coordinates: [19.8, 42.8]},
    {id: 'footprint/4', kind: 'address', footprintIndex: 4, coordinates: CENTRE},
    {id: 'street/jerevanska', kind: 'street', streetName: 'Jerevanska', coordinates: [19.25, 42.42]}
  ];
  const bounds = {contains: coordinates => coordinates[0] < 19.261};
  const filter = {
    candidates,
    roadNames: new Set(['Jerevanska']),
    bounds,
    hasQuery: true,
    hasCategory: false
  };

  assert.deepEqual(highlightResults({...filter, selectedId: '', selectedFootprintIndex: null}).map(result => result.id), [
    'node/1',
    'node/2',
    'footprint/4',
    'street/jerevanska'
  ]);
  assert.deepEqual(highlightResults({...filter, selectedId: 'node/1', selectedFootprintIndex: 4}).map(result => result.id), [
    'node/2',
    'street/jerevanska'
  ]);
  assert.deepEqual(
    highlightResults({...filter, hasQuery: false, hasCategory: false, selectedId: '', selectedFootprintIndex: null}),
    []
  );
});
