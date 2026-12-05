import test from 'node:test';
import assert from 'node:assert/strict';
import Ajv2020 from 'ajv/dist/2020.js';
import {readContractJSON} from '../contracts-root.mjs';

const validator = new Ajv2020({strict: false})
  .addSchema(readContractJSON('entity-lineage.schema.json'))
  .addSchema(readContractJSON('poi-roles.schema.json'))
  .compile(readContractJSON('green-areas.schema.json'));

function protectedAreaCollection(labelLine) {
  return {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [{
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [[
          [19.2, 42.4], [19.24, 42.4], [19.24, 42.42],
          [19.2, 42.42], [19.2, 42.4]
        ]]
      },
      properties: {
        entityId: 'way/1',
        entityVersion: 1,
        sourceMemberships: [{sourceEntityId: 'way/1', sourceEntityVersion: 1}],
        kind: 'protected-area',
        name: 'Test Reserve',
        osmTag: 'leisure=nature_reserve',
        labelLine
      }
    }]
  };
}

test('green-area contract accepts protected-area label lines and rejects malformed ones', () => {
  const validCollection = protectedAreaCollection([[19.21, 42.41], [19.23, 42.41]]);
  assert.equal(validator(validCollection), true, JSON.stringify(validator.errors));

  const malformedCollection = protectedAreaCollection([[19.21, 42.41]]);
  assert.equal(validator(malformedCollection), false);
});