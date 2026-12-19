import test from 'node:test';
import assert from 'node:assert/strict';
import {readPinnedArtifact} from '../../tests/pinned-data.mjs';
import {buildPlaceCard} from '../selection/place-details.js';
import {
  categories,
  normalizeSearchText,
  matchesPlaceSearch,
  matchesStreetName,
  collectStreetCandidates,
  distanceKilometres,
  placesExcludingCategory,
  placesForMapLayer,
  rankSearchResults,
  selectNearestPlaces,
  selectSearchResults,
  safeWebsite
} from './core.js';
const feature = (name, category, coordinates) => ({
  type: 'Feature',
  geometry: {type: 'Point', coordinates},
  properties: {entityId: name, name, category}
});
test('search handles Serbian Latin diacritics and Cyrillic', () => {
  assert.equal(normalizeSearchText('Његошева улица'), 'njegoseva ulica');
  assert.equal(normalizeSearchText('Đorđević'), 'djordjevic');
  assert.equal(matchesPlaceSearch(feature('Никшић', 'sights', [19, 42]), 'niksic', null), true);
});
test('null category matches every category', () => {
  const cafe = feature('Cafe', 'food', [19.25, 42.44]);
  const museum = feature('Museum', 'sights', [18.8, 42.4]);
  assert.equal(matchesPlaceSearch(cafe, 'cafe', null), true);
  assert.equal(matchesPlaceSearch(museum, 'museum', null), true);
});
test('parking places are searchable without a category filter and keep their card label', () => {
  const carPark = feature('Car park', 'parking', [19.25, 42.44]);
  carPark.properties.kind = 'parking';
  const matchingPlaces = [carPark].filter(place => matchesPlaceSearch(place, 'parking', null));
  const card = buildPlaceCard(carPark);

  assert.deepEqual(matchingPlaces, [carPark], 'searching without a category finds the car park');
  assert.equal(card.eyebrow, 'Parking', 'the car-park card keeps its category label');
  assert.equal(Object.hasOwn(categories, 'parking'), false, 'parking does not add a filter chip');
});
test('bus stop places can be hidden from the place symbols without hiding other places', () => {
  const stop = feature('Pozorište (B)', 'bus_stop', [19.25, 42.44]);
  const cafe = feature('Cafe', 'food', [19.26, 42.44]);
  assert.deepEqual(placesExcludingCategory([stop, cafe], 'bus_stop'), [cafe]);
});

test('category filter and nearest ordering operate independently', () => {
  const cafe = feature('Cafe', 'food', [19.25, 42.44]);
  const museum = feature('Museum', 'sights', [18.8, 42.4]);
  assert.equal(matchesPlaceSearch(cafe, 'cafe', 'shops'), false);
  assert.equal(selectNearestPlaces([museum, cafe], [19.25, 42.44])[0].feature, cafe);
});
test('selectNearestPlaces orders by distance from centre', () => {
  const near = feature('Near', 'food', [19.26, 42.44]);
  const far = feature('Far', 'food', [19.5, 42.5]);
  const middle = feature('Middle', 'food', [19.35, 42.47]);
  const center = [19.26, 42.44];
  const ordered = selectNearestPlaces([far, middle, near], center);
  assert.equal(ordered[0].feature.properties.name, 'Near');
  assert.equal(ordered[1].feature.properties.name, 'Middle');
  assert.equal(ordered[2].feature.properties.name, 'Far');
  assert.ok(ordered[0].distanceKilometres < ordered[1].distanceKilometres);
  assert.ok(ordered[1].distanceKilometres < ordered[2].distanceKilometres);
});
test('category and query filters both apply', () => {
  const cafeAlpha = feature('Cafe Alpha', 'food', [19.25, 42.44]);
  const cafeBeta = feature('Cafe Beta', 'food', [19.26, 42.44]);
  const alphaShop = feature('Alpha Shop', 'shops', [19.27, 42.44]);
  // Query 'alpha' with category 'food': only Cafe Alpha matches both
  const filtered = [cafeAlpha, cafeBeta, alphaShop].filter(place =>
    matchesPlaceSearch(place, 'alpha', 'food')
  );
  assert.equal(filtered.length, 1, 'only Cafe Alpha matches category food and query "alpha"');
  assert.ok(filtered.some(place => place === cafeAlpha));
  // Cafe Beta is excluded by query; Alpha Shop is excluded by category
  assert.equal(filtered.includes(cafeBeta), false);
  assert.equal(filtered.includes(alphaShop), false);
});
test('no category filter includes all categories', () => {
  const cafe = feature('Cafe', 'food', [19.25, 42.44]);
  const museum = feature('Museum', 'sights', [18.8, 42.4]);
  const shop = feature('Shop', 'shops', [19.3, 42.45]);
  const filtered = [cafe, museum, shop].filter(place =>
    matchesPlaceSearch(place, '', null)
  );
  assert.equal(filtered.length, 3, 'no category and empty query matches all');
});
test('the map layer keeps category places that the query does not match', () => {
  const cafeMatch = feature('Cafe Alpha', 'food', [19.25, 42.44]);
  const cafeOther = feature('Cafe Beta', 'food', [19.26, 42.44]);
  const shopMatch = feature('Shop Alpha', 'shops', [19.27, 42.44]);
  const categoryPlaces = placesForMapLayer([cafeMatch, cafeOther, shopMatch], 'food');

  assert.deepEqual(
    categoryPlaces.map(place => place.properties.name),
    ['Cafe Alpha', 'Cafe Beta']
  );
  assert.deepEqual(
    categoryPlaces
      .filter(place => matchesPlaceSearch(place, 'alpha', 'food'))
      .map(place => place.properties.name),
    ['Cafe Alpha']
  );
  assert.deepEqual(
    placesForMapLayer([cafeMatch, cafeOther, shopMatch], null).map(place => place.properties.name),
    ['Cafe Alpha', 'Cafe Beta', 'Shop Alpha']
  );
});
const streets = JSON.parse(readPinnedArtifact('map-catalog.json')).entities;
const JEREVANSKA = streets.find(entity => entity.entityId === 'local:b0c1248d-9321-5486-880c-27621af418d3');
test('street search matches every query word against words in the street name', () => {
  assert.equal(matchesStreetName('Jerevanska', 'jerevan'), true);
  assert.equal(matchesStreetName('Jerevanska', 'Jerevanska'), true);
  assert.equal(matchesStreetName('Bulevar Stanka Dragojevića', 'Stanka dragojevica'), true);
  assert.equal(matchesStreetName('Jerevanska', 'Jerevanska 42'), false);
  assert.equal(matchesStreetName('Bulevar Stanka Dragojevića', 'Stanka 18'), false);
  assert.equal(matchesStreetName('Jerevanska', ''), false);
});

test('street candidates use the canonical locate point and camera target', () => {
  const location = {point: [19.25, 42.43], bounds: [[19.24, 42.42], [19.26, 42.44]]};
  const focus = {bounds: location.bounds, padding: 48, maxZoom: 17};
  const results = collectStreetCandidates({
    query: 'jerevanska',
    streets: [JEREVANSKA],
    locateEntity: entityId => entityId === JEREVANSKA.entityId ? location : null,
    focusEntity: entityId => entityId === JEREVANSKA.entityId ? focus : null
  });

  assert.equal(results.length, 1);
  assert.equal(results[0].kind, 'street');
  assert.equal(results[0].id, JEREVANSKA.entityId);
  assert.equal(results[0].entityId, JEREVANSKA.entityId);
  assert.equal(results[0].name, 'Jerevanska');
  assert.deepEqual(results[0].coordinates, location.point);
  assert.deepEqual(results[0].bounds, location.bounds);
  assert.deepEqual(results[0].feature.geometry.coordinates, location.point);
  assert.deepEqual(results[0].focus, focus);
  assert.deepEqual(collectStreetCandidates({streets: [JEREVANSKA], query: 'jerevanska'}), []);
});

test('ranking measures a street from the nearest point in its stored bounds', () => {
  const origin = [19.26085, 42.44205];
  const street = {
    id: 'Bulevar',
    coordinates: [19.254817887307333, 42.43323532657446],
    bounds: [[19.253495, 42.431918], [19.258294, 42.434541]]
  };

  const [rankedStreet] = rankSearchResults([street], origin, {origin});

  assert.ok(rankedStreet.distanceKilometres < distanceKilometres(origin, street.coordinates));
  assert.match(rankedStreet.distanceText, /^\d+ m$/);
});

test('search combines canonical street owners with places and supports category filtering', () => {
  const location = {point: [19.25, 42.43]};
  const cafe = feature('Jerevanska Cafe', 'food', [19.26, 42.44]);
  const center = [19.25, 42.43];
  const search = {
    places: [cafe],
    streets: [JEREVANSKA],
    center,
    locateEntity: () => location,
    markerKeys: new Map([[cafe.properties.entityId, 'place-key']])
  };

  const results = selectSearchResults({...search, query: 'jerevanska'});
  assert.deepEqual(results.map(result => result.kind), ['street', 'place']);
  assert.equal(results[0].entityId, JEREVANSKA.entityId);
  assert.equal(results[0].distanceText, '');
  const ranked = selectSearchResults({...search, query: 'jerevanska', origin: center});
  assert.equal(ranked[0].kind, 'street');
  assert.equal(ranked[0].distanceText, '0 m');
  assert.deepEqual(
    selectSearchResults({...search, query: 'jerevanska', category: 'food'}).map(result => result.kind),
    ['place']
  );
  assert.deepEqual(
    selectSearchResults({...search, query: '', streets: [JEREVANSKA]}).map(result => result.kind),
    ['place']
  );
});

test('ranking keeps only the nearest forty results and their order', () => {
  const center = [19.26, 42.44];
  const results = Array.from({length: 41}, (_, index) => ({
    id: `place-${index}`,
    coordinates: [19.26 + index / 10000, 42.44]
  }));
  const ranked = rankSearchResults(results, center);
  assert.equal(ranked.length, 40);
  assert.deepEqual(ranked.map(result => result.id), results.slice(0, 40).map(result => result.id));
});

test('place URLs reject executable and malformed schemes', () => {
  for (const value of ['javascript:alert(1)', 'data:text/html,hello', 'file:///tmp/x', 'not a URL'])
    assert.equal(safeWebsite(value), null);
  assert.equal(safeWebsite('https://example.org'), 'https://example.org/');
});
