import test from 'node:test';
import assert from 'node:assert/strict';
import {placeCategory} from '@ivanov-gv/map-core';
import {readPinnedArtifact} from '../../tests/pinned-data.mjs';
import {buildObjectCard, buildPlaceCard, formatCoordinates, openingHourRows} from './place-details.js';

const pinnedEntities = JSON.parse(readPinnedArtifact('map-catalog.json')).entities;
const pinnedEntityById = new Map(pinnedEntities.map(entity => [entity.entityId, entity]));
const sectionById = (card, id) => card.sections.find(section => section.id === id);
const rowByLabel = (section, label) => section.rows.find(row => row.label === label);

function pinnedPlace(entityId) {
  const place = pinnedEntityById.get(entityId);
  assert.ok(place?.kind === 'place', `pinned catalog must include place ${entityId}`);
  return place;
}

function placeFeature(place) {
  const role = place.facts.amenity ?? place.facts.shop ?? place.facts.tourism;
  return {
    geometry: {type: 'Point', coordinates: place.iconPoint},
    properties: {
      entityId: place.entityId,
      name: place.facts.name,
      category: placeCategory({role}),
      kind: role
    }
  };
}

test('coordinates use latitude first and reject incomplete positions', () => {
  assert.equal(formatCoordinates([19.262, 42.441]), '42.44100° N, 19.26200° E');
  assert.equal(formatCoordinates([-19.262, -42.441]), '42.44100° S, 19.26200° W');
  assert.equal(formatCoordinates([19.262]), '');
  assert.equal(formatCoordinates(['19.262', 42.441]), '');
});

test('supported opening hours become day rows; unsupported expressions stay raw', () => {
  assert.deepEqual(openingHourRows('Mo-Fr 07:00-23:00; Sa 08:00-14:00'), [
    {label: 'Monday – Friday', value: '07:00–23:00'},
    {label: 'Saturday', value: '08:00–14:00'}
  ]);
  assert.deepEqual(openingHourRows('Mo-Sa 08:00-20:00; Su'), [
    {label: '', value: 'Mo-Sa 08:00-20:00; Su'}
  ]);
  assert.deepEqual(openingHourRows(undefined), []);
});

test('a POI card exposes only recorded canonical facts', () => {
  const feature = {
    geometry: {type: 'Point', coordinates: [19.262839, 42.439658]},
    properties: {
      entityId: 'node/308967902',
      name: 'Mimoza',
      category: 'food',
      kind: 'cafe',
      source: 'OpenStreetMap',
      'addr:street': 'Njegoševa',
      'addr:housenumber': '12',
      phone: '+382 20 123 456',
      website: 'https://mimoza.example/',
      opening_hours: 'Mo-Fr 07:00-23:00'
    }
  };
  const nearbyPlaces = [
    {
      feature: placeFeature(pinnedPlace('node/10007380492')),
      distanceKilometres: 0.12
    },
    {
      feature: placeFeature(pinnedPlace('node/10029273791')),
      distanceKilometres: 0.26
    },
    {
      feature: placeFeature(pinnedPlace('node/10033350088')),
      distanceKilometres: 0.61
    }
  ];
  const card = buildPlaceCard(feature, {
    sourceDate: '2026-10-17T20:20:51Z',
    nearbyPlaces
  });

  assert.equal(card.eyebrow, 'Eat & drink');
  assert.equal(card.title, 'Mimoza');
  assert.equal(card.subtitle, 'Café · Njegoševa 12');
  assert.equal(
    card.source,
    'Source: OpenStreetMap, snapshot 17 Oct 2026. Hours are as recorded, not checked.'
  );
  assert.deepEqual(
    card.sections.map(section => section.id),
    ['location-and-contacts', 'opening-hours', 'nearby']
  );
  const location = sectionById(card, 'location-and-contacts');
  assert.equal(rowByLabel(location, 'Address').value, 'Njegoševa 12');
  assert.equal(rowByLabel(location, 'Coordinates').value, '42.43966° N, 19.26284° E');
  assert.equal(rowByLabel(location, 'Phone').value, '+382 20 123 456');
  assert.deepEqual(location.links, [
    {text: 'Website ↗', url: 'https://mimoza.example/'},
    {text: 'View source ↗', url: 'https://www.openstreetmap.org/node/308967902'}
  ]);
  assert.deepEqual(sectionById(card, 'opening-hours').rows, [
    {label: 'Monday – Friday', value: '07:00–23:00'}
  ]);
  assert.deepEqual(
    sectionById(card, 'nearby').rows.map(row => row.value),
    ['CKB · Essentials · 120 m', 'IDEA · Shops · 260 m']
  );
});

test('an unnamed place uses its category as its card title', () => {
  const card = buildPlaceCard({
    geometry: {type: 'Point', coordinates: [19.26, 42.44]},
    properties: {entityId: 'way/416525415', category: 'parking', kind: 'parking'}
  });

  assert.equal(card.title, 'Parking');
});

test('free spot counts distinguish available, full, and unknown car parks', async () => {
  const {freeSpotsView} = await import('./place-details.js');

  assert.deepEqual(freeSpotsView(118), {value: '118', label: 'free spots', state: 'free'});
  assert.deepEqual(freeSpotsView(0), {value: 'Full', label: '0 free spots', state: 'full'});
  assert.deepEqual(freeSpotsView(undefined), {
    value: 'Free spots:',
    label: 'no live number now',
    state: 'unknown'
  });
});

test('an ePodgorica car park card identifies both sources and starts without a live count', () => {
  const card = buildPlaceCard(
    {
      geometry: {type: 'Point', coordinates: [19.26, 42.44]},
      properties: {entityId: 'way/42', name: 'Central parking', category: 'parking', kind: 'parking'}
    },
    {
      facts: {amenity: 'parking', 'ref:epodgorica': '5', source: 'OpenStreetMap'},
      sourceDate: '2026-10-17T20:20:51Z'
    }
  );

  assert.equal(card.eyebrow, 'Parking');
  assert.deepEqual(card.freeSpots, {
    value: 'Free spots:',
    label: 'no live number now',
    state: 'unknown'
  });
  assert.equal(card.source, 'Free spots: ePodgorica, live. Car park: OpenStreetMap, snapshot 17 Oct 2026.');
});

test('a parking place without an ePodgorica reference shows the unknown count', () => {
  const card = buildPlaceCard(
    {
      geometry: {type: 'Point', coordinates: [19.26, 42.44]},
      properties: {entityId: 'way/43', name: 'Other parking', category: 'parking', kind: 'parking'}
    },
    {facts: {amenity: 'parking', source: 'OpenStreetMap'}}
  );

  assert.deepEqual(card.freeSpots, {
    value: 'Free spots:',
    label: 'no live number now',
    state: 'unknown'
  });
  assert.equal(card.source, 'Source: OpenStreetMap.');
});

test('a POI card omits sections with no recorded facts', () => {
  const place = pinnedPlace('node/10029273791');
  const card = buildPlaceCard(placeFeature(place));
  assert.equal(card.subtitle, 'Supermarket');
  assert.deepEqual(
    card.sections.map(section => section.id),
    ['location-and-contacts']
  );
  assert.equal(
    rowByLabel(sectionById(card, 'location-and-contacts'), 'Coordinates').value,
    formatCoordinates(place.iconPoint)
  );
  assert.equal(card.source, 'Source: OpenStreetMap.');
});

test('a building card renders its canonical identity and recorded address facts', () => {
  const point = {
    id: 'way/1148607640',
    entityId: 'way/1148607640',
    name: 'Building',
    kind: 'building',
    coordinates: [19.262, 42.44],
    facts: {
      building: 'apartments',
      'building:levels': '4',
      'addr:street': 'Ulica Slobode',
      'addr:housenumber': '1',
      source: 'OpenStreetMap'
    }
  };
  const card = buildObjectCard(point, {sourceDate: '2026-10-17T20:20:51Z'});

  assert.equal(card.title, 'Building');
  assert.equal(card.subtitle, 'Apartments · Ulica Slobode 1');
  assert.deepEqual(card.sections.map(section => section.id), ['location-and-contacts', 'details']);
  assert.equal(rowByLabel(sectionById(card, 'location-and-contacts'), 'Address').value, 'Ulica Slobode 1');
  assert.equal(rowByLabel(sectionById(card, 'details'), 'Entity ID').value, 'way/1148607640');
  assert.equal(rowByLabel(sectionById(card, 'details'), 'Type').value, 'Apartments');
  assert.equal(card.source, 'Source: OpenStreetMap, snapshot 17 Oct 2026.');
});

test('an address card follows its canonical street and building links', () => {
  const entities = JSON.parse(readPinnedArtifact('map-catalog.json')).entities;
  const entityById = new Map(entities.map(entity => [entity.entityId, entity]));
  const address = entityById.get('node/10564088183');
  const street = entityById.get(address.links['addr:streetEntityId']);
  const card = buildObjectCard({
    id: address.entityId,
    entityId: address.entityId,
    name: `${street.facts.name} ${address.facts['addr:housenumber']}`,
    kind: address.kind,
    coordinates: [19.25, 42.43],
    relatedStreetName: street.facts.name,
    facts: address.facts,
    links: address.links
  });

  assert.equal(card.title, 'Ulica 6 17');
  assert.equal(rowByLabel(sectionById(card, 'location-and-contacts'), 'Address').value, 'Ulica 6 17');
  assert.equal(rowByLabel(sectionById(card, 'details'), 'Building').value, address.links.buildingEntityId);
});

test('a place card follows its canonical street link when the number has no street fact', () => {
  const entities = JSON.parse(readPinnedArtifact('map-catalog.json')).entities;
  const entityById = new Map(entities.map(entity => [entity.entityId, entity]));
  const place = entityById.get('node/10007380492');
  const street = entityById.get(place.links['addr:streetEntityId']);
  const card = buildPlaceCard({
    geometry: {type: 'Point', coordinates: place.iconPoint},
    properties: {entityId: place.entityId, name: place.facts.name, category: 'food', kind: 'bank'}
  }, {
    facts: place.facts,
    links: place.links,
    relatedStreetName: street.facts.name
  });

  assert.equal(rowByLabel(sectionById(card, 'location-and-contacts'), 'Address').value, `${street.facts.name} 30`);
});

test('other map objects use the same card without duplicating their source line', () => {
  const stop = {
    id: 'epodgorica:1',
    entityId: 'epodgorica:1',
    name: 'Ul. 13. jula (B)',
    kind: 'Bus stop',
    coordinates: [19.254951, 42.446057],
    source: 'ePodgorica',
    facts: {entityId: 'epodgorica:1', name: 'Ul. 13. jula (B)'}
  };
  const card = buildObjectCard(stop, {sourceDate: '2026-10-18T19:00:00Z'});
  const details = sectionById(card, 'details');

  assert.equal(card.eyebrow, 'Bus stop');
  assert.equal(card.title, 'Ul. 13. jula (B)');
  assert.equal(rowByLabel(details, 'Entity ID').value, 'epodgorica:1');
  assert.equal(rowByLabel(sectionById(card, 'location-and-contacts'), 'Coordinates').value, '42.44606° N, 19.25495° E');
  assert.equal(card.source, 'Source: ePodgorica, snapshot 18 Oct 2026.');
});

test('canonical street cards use the Road label', () => {
  const card = buildObjectCard({
    name: 'Jerevanska',
    kind: 'street',
    entityId: 'local:b0c1248d-9321-5486-880c-27621af418d3',
    coordinates: [19.25, 42.42],
    facts: {name: 'Jerevanska'}
  });

  assert.equal(card.eyebrow, 'Road');
  assert.equal(rowByLabel(sectionById(card, 'details'), 'Type').value, 'Road');
});

test('object card details show canonical type and ID, not display-only values', () => {
  const card = buildObjectCard({
    name: 'Bridge',
    kind: 'bridge',
    entityId: 'way/42',
    coordinates: [19.262, 42.44],
    facts: {
      name: 'Bridge',
      highway: 'M-2'
    }
  });

  assert.deepEqual(sectionById(card, 'details').rows, [
    {label: 'Type', value: 'Bridge'},
    {label: 'Entity ID', value: 'way/42'}
  ]);
});
