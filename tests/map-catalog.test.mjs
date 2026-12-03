import test from 'node:test';
import assert from 'node:assert/strict';
import Ajv2020 from 'ajv/dist/2020.js';
import {readContractJSON} from './contracts-root.mjs';

const ajv = new Ajv2020({strict: false, formats: {'date-time': /^\d{4}-\d{2}-\d{2}T/}});
for (const filename of [
  'entity-lineage.schema.json',
  'poi-roles.schema.json',
  'transit-routes-v2.schema.json'
]) {
  ajv.addSchema(readContractJSON(filename));
}

const validateCatalog = ajv.compile(readContractJSON('map-catalog.schema.json'));
const cases = readContractJSON('fixtures/map-catalog-cases.json');

test('runtime catalog accepts the normalized owner and transit projection', () => {
  assert.equal(validateCatalog(cases.validCatalog), true, JSON.stringify(validateCatalog.errors));
});

test('runtime catalog rejects unprojected fields and malformed projected shapes', () => {
  for (const invalidCase of cases.invalidCases) {
    const catalog = structuredClone(cases.validCatalog);
    let target = catalog;

    for (const pathSegment of invalidCase.path.slice(0, -1)) {
      target = target[pathSegment];
    }
    target[invalidCase.path.at(-1)] = invalidCase.value;

    assert.equal(validateCatalog(catalog), false, invalidCase.name);
  }
});