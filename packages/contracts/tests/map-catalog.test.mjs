import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';

const contractsDirectory = new URL('../', import.meta.url);
const readJSON = relativePath => JSON.parse(readFileSync(new URL(relativePath, contractsDirectory)));

const ajv = new Ajv2020({strict: false, formats: {'date-time': /^\d{4}-\d{2}-\d{2}T/}});
for (const filename of [
  'entity-lineage.schema.json',
  'poi-roles.schema.json',
  'transit-routes-v2.schema.json'
]) {
  ajv.addSchema(readJSON(filename));
}

const validateCatalog = ajv.compile(readJSON('map-catalog.schema.json'));
const cases = readJSON('fixtures/map-catalog-cases.json');

test('runtime catalog accepts normalized owner roles and transit projection', () => {
  const building = cases.validCatalog.entities.find(entity => entity.kind === 'building');
  const genuineCuisine =
    'coffee_shop;pizza;regional;sandwich;burger;italian;chicken;french;cake;juice;pasta;crepe;bakery;breakfast;' +
    'italian_pizza;local;salad';
  const settlement = cases.validCatalog.entities.find(entity => entity.kind === 'settlement');
  const reservoir = cases.validCatalog.entities.find(entity => entity.entityId === 'relation/11538700');
  const lake = cases.validCatalog.entities.find(entity => entity.entityId === 'way/708');
  const river = cases.validCatalog.entities.find(entity => entity.entityId === 'way/716');
  const address = cases.validCatalog.entities.find(entity => entity.kind === 'address');
  const place = cases.validCatalog.entities.find(entity => entity.entityId === 'node/711');
  const localizedPlace = cases.validCatalog.entities.find(entity => entity.entityId === 'node/11445836869');

  assert.equal(genuineCuisine.length, 131);
  assert.ok(building);
  assert.equal(building.facts.cuisine, genuineCuisine);
  assert.ok(settlement);
  assert.equal(settlement.facts.wikidata, 'Q123');
  assert.equal(settlement.facts.capital, 'yes');
  assert.equal(settlement.facts.admin_level, 8);
  assert.ok(reservoir);
  assert.equal(reservoir.kind, 'reservoir');
  assert.equal(reservoir.facts.wikidata, 'Q2097502');
  assert.equal(reservoir.facts.wikipedia, 'sr:Пивско језеро');
  assert.ok(lake);
  assert.equal(lake.facts.wikidata, 'Q1234');
  assert.ok(river);
  assert.equal(river.facts.wikipedia, 'en:Example_River');
  assert.ok(place);
  assert.equal(Object.hasOwn(place.facts, 'name'), false);
  assert.deepEqual(place.facts, {
    leisure: 'fitness_centre',
    'addr:city': 'Podgorica',
    'addr:postcode': '81000',
    'addr:flats': '1',
    'addr:floor': '2'
  });
  assert.ok(localizedPlace);
  assert.equal(Object.hasOwn(localizedPlace.facts, 'name'), false);
  assert.equal(localizedPlace.facts['name:en'], 'Gloria Jean’s Coffee Podgorica');
  assert.ok(address);
  assert.equal(address.owner, 'buildings.geojson');
  assert.deepEqual(address.facts, {
    'addr:housenumber': '42',
    'addr:city': 'Podgorica',
    'addr:postcode': '81000',
    'addr:flats': '1',
    'addr:floor': '2'
  });
  assert.deepEqual(address.links, {
    'addr:streetEntityId': 'way/202',
    buildingEntityId: 'way/101'
  });
  assert.equal(validateCatalog(cases.validCatalog), true, JSON.stringify(validateCatalog.errors));
});

test('runtime catalog rejects unprojected fields and malformed projected shapes', () => {
  const catalogTemplate = structuredClone(cases.validCatalog);
  const building = catalogTemplate.entities.find(entity => entity.kind === 'building');
  const settlement = catalogTemplate.entities.find(entity => entity.kind === 'settlement');

  // Keep this base valid before the new facts so each rejection is about its own mutation.
  delete building.facts.cuisine;
  settlement.facts = {name: 'Example settlement', place: 'village'};
  assert.equal(validateCatalog(catalogTemplate), true, JSON.stringify(validateCatalog.errors));

  for (const invalidCase of cases.invalidCases) {
    const catalog = structuredClone(catalogTemplate);
    let target = catalog;

    for (const pathSegment of invalidCase.path.slice(0, -1)) {
      target = target[pathSegment];
    }
    target[invalidCase.path.at(-1)] = invalidCase.value;

    assert.equal(validateCatalog(catalog), false, invalidCase.name);
  }

  for (const invalidCase of cases.invalidAddressCases) {
    const catalog = structuredClone(catalogTemplate);
    const address = catalog.entities.find(entity => entity.kind === 'address');
    const addressSection = address[invalidCase.section ?? 'facts'];

    if (invalidCase.remove) {
      delete addressSection[invalidCase.property];
    } else {
      addressSection[invalidCase.property] = invalidCase.value;
    }

    assert.equal(validateCatalog(catalog), false, invalidCase.name);
  }

  const addressWithPlaceholderPart = structuredClone(catalogTemplate);
  addressWithPlaceholderPart.entities.find(entity => entity.kind === 'address').parts = {
    '0': {facts: {'addr:housenumber': 'bb'}, links: {}},
    '1': {facts: {}, links: {}}
  };
  assert.equal(validateCatalog(addressWithPlaceholderPart), false, 'address part facts cannot hide a house-number placeholder');

  const placeWithBlankName = structuredClone(catalogTemplate);
  placeWithBlankName.entities.find(entity => entity.entityId === 'node/711').facts.name = '';
  assert.equal(validateCatalog(placeWithBlankName), false, 'supplied place names must not be blank');

  const whitespaceOnlyName = ' \t\n';
  const placeWithWhitespaceOnlyName = structuredClone(catalogTemplate);
  placeWithWhitespaceOnlyName.entities.find(entity => entity.entityId === 'node/711').facts.name = whitespaceOnlyName;
  const commonNameIsAccepted = validateCatalog(placeWithWhitespaceOnlyName);

  const placeWithWhitespaceOnlyPartName = structuredClone(catalogTemplate);
  placeWithWhitespaceOnlyPartName.entities.find(entity => entity.entityId === 'node/711').parts = {
    '0': {facts: {leisure: 'fitness_centre', name: whitespaceOnlyName}, links: {}},
    '1': {facts: {leisure: 'fitness_centre'}, links: {}}
  };
  const partNameIsAccepted = validateCatalog(placeWithWhitespaceOnlyPartName);
  assert.deepEqual(
    {commonNameIsAccepted, partNameIsAccepted},
    {commonNameIsAccepted: false, partNameIsAccepted: false},
    'common and part place names must contain non-whitespace text'
  );

  const placeWithRawStreet = structuredClone(catalogTemplate);
  placeWithRawStreet.entities.find(entity => entity.entityId === 'node/711').facts['addr:street'] = 'Ulica 6';
  assert.equal(validateCatalog(placeWithRawStreet), false, 'raw street names are not canonical place facts');

  const placeWithoutRole = structuredClone(catalogTemplate);
  delete placeWithoutRole.entities.find(entity => entity.entityId === 'node/711').facts.leisure;
  assert.equal(validateCatalog(placeWithoutRole), false, 'a primary or localized name cannot replace a source role');

  const invalidIdentifiers = [
    {name: 'surface Wikidata facts remain strings', property: 'wikidata', value: 123},
    {name: 'surface Wikipedia facts remain strings', property: 'wikipedia', value: 123},
    {name: 'surface Wikidata facts keep their maximum length', property: 'wikidata', value: 'a'.repeat(65)},
    {name: 'surface Wikipedia facts keep their maximum length', property: 'wikipedia', value: 'a'.repeat(129)}
  ];
  for (const {name, property, value} of invalidIdentifiers) {
    const catalog = structuredClone(catalogTemplate);
    const reservoir = catalog.entities.find(entity => entity.entityId === 'relation/11538700');
    reservoir.facts[property] = value;

    assert.equal(validateCatalog(catalog), false, name);
  }
});