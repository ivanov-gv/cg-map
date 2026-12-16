import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';

const contractsDirectory = new URL('../', import.meta.url);
const readJSON = relativePath => JSON.parse(readFileSync(new URL(relativePath, contractsDirectory)));

const ajv = new Ajv2020({strict: false, formats: {'date-time': /^\d{4}-\d{2}-\d{2}T/}});
const validateLive = ajv.compile(readJSON('live.schema.json'));
const validateMapChanges = ajv.compile(readJSON('map-changes.schema.json'));

const liveMessage = readJSON('fixtures/live-message.json');
const mapChanges = readJSON('fixtures/map-changes.json');

function rejectsWith(name, validate, value, expected) {
  assert.equal(validate(value), false, `${name}: expected the message to be invalid`);
  const error = validate.errors[0];
  assert.equal(error.keyword, expected.keyword, `${name}: keyword`);
  assert.equal(error.instancePath, expected.path, `${name}: path`);
  if (expected.missingProperty !== undefined) {
    assert.equal(error.params.missingProperty, expected.missingProperty, `${name}: missingProperty`);
  }
  if (expected.additionalProperty !== undefined) {
    assert.equal(error.params.additionalProperty, expected.additionalProperty, `${name}: additionalProperty`);
  }
}

test('live message fixture is valid', () => {
  assert.equal(validateLive(liveMessage), true, JSON.stringify(validateLive.errors));
});

test('map changes fixture is valid', () => {
  assert.equal(validateMapChanges(mapChanges), true, JSON.stringify(validateMapChanges.errors));
});

test('live car parks may include a name and position', () => {
  const message = {
    ...liveMessage,
    carParks: {
      ...liveMessage.carParks,
      freeSpots: [{id: 5, freeSpots: 306, name: 'G4 - Bazar', position: [19.244735, 42.448127]}]
    }
  };

  assert.equal(validateLive(message), true, JSON.stringify(validateLive.errors));
});

test('live car park position outside contract bounds is rejected', () => {
  const message = {
    ...liveMessage,
    carParks: {
      ...liveMessage.carParks,
      freeSpots: [{id: 5, freeSpots: 306, name: 'G4 - Bazar', position: [21.000001, 42.448127]}]
    }
  };

  rejectsWith(
    'car park longitude outside contract bounds',
    validateLive,
    message,
    {keyword: 'maximum', path: '/carParks/freeSpots/0/position/0'}
  );
});

test('invalid live messages are rejected for their own reason', () => {
  const invalidMessages = [
    {
      name: 'direction 360 is not allowed',
      value: {
        ...liveMessage,
        vehicles: {
          ...liveMessage.vehicles,
          items: [{id: '17', line: '6A', positions: [[19.26, 42.44, 360]]}]
        }
      },
      expected: {keyword: 'exclusiveMaximum', path: '/vehicles/items/0/positions/0/2'}
    },
    {
      name: 'unknown property is rejected',
      value: {...liveMessage, stale: true},
      expected: {keyword: 'additionalProperties', path: '', additionalProperty: 'stale'}
    },
    {
      name: 'negative free spots are rejected',
      value: {
        ...liveMessage,
        carParks: {
          ...liveMessage.carParks,
          freeSpots: [{id: 5, freeSpots: -1}]
        }
      },
      expected: {keyword: 'minimum', path: '/carParks/freeSpots/0/freeSpots'}
    },
    {
      name: 'missing trustedUntil is rejected',
      value: {
        ...liveMessage,
        vehicles: {startsAt: liveMessage.vehicles.startsAt, items: liveMessage.vehicles.items}
      },
      expected: {keyword: 'required', path: '/vehicles', missingProperty: 'trustedUntil'}
    },
    {
      name: 'empty positions are rejected',
      value: {
        ...liveMessage,
        vehicles: {
          ...liveMessage.vehicles,
          items: [{id: '17', line: '6A', positions: []}]
        }
      },
      expected: {keyword: 'minItems', path: '/vehicles/items/0/positions'}
    }
  ];

  for (const {name, value, expected} of invalidMessages) {
    rejectsWith(name, validateLive, value, expected);
  }
});

test('map changes tile with leading zero is rejected for its own reason', () => {
  rejectsWith(
    'tile with leading zero is rejected',
    validateMapChanges,
    {...mapChanges, changed: ['012/2266/1514']},
    {keyword: 'pattern', path: '/changed/0'}
  );
});
