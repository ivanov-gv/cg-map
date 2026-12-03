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

  assert.equal(genuineCuisine.length, 131);
  assert.ok(building);
  assert.equal(building.facts.cuisine, genuineCuisine);
  assert.ok(settlement);
  assert.equal(settlement.facts.wikidata, 'Q123');
  assert.equal(settlement.facts.capital, 'yes');
  assert.equal(settlement.facts.admin_level, 8);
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
});