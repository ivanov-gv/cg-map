import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';

const contractsDirectory = new URL('../', import.meta.url);
const readJSON = relativePath => JSON.parse(readFileSync(new URL(relativePath, contractsDirectory)));
const ajv = new Ajv2020({strict: false});
const validateMapChanges = ajv.compile(readJSON('map-changes.schema.json'));
const mapChanges = readJSON('fixtures/map-changes.json');

test('map changes fixture is valid', () => {
  assert.equal(validateMapChanges(mapChanges), true, JSON.stringify(validateMapChanges.errors));
});

test('map changes tile with leading zero is rejected for its own reason', () => {
  const invalidMapChanges = {...mapChanges, changed: ['012/2266/1514']};
  assert.equal(validateMapChanges(invalidMapChanges), false);
  assert.equal(validateMapChanges.errors[0].keyword, 'pattern');
  assert.equal(validateMapChanges.errors[0].instancePath, '/changed/0');
});