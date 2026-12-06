import test from 'node:test';
import assert from 'node:assert/strict';
import {indexStopsByEntityId} from './transit-data.js';

test('canonical stop entities stay unchanged when indexed by identity', () => {
  const stops = {
    features: [
      {properties: {entityId: 'stop/a', name: 'First'}, geometry: {coordinates: [19.26, 42.44]}},
      {properties: {entityId: 'stop/b', name: 'Second'}, geometry: {coordinates: [19.27, 42.45]}}
    ]
  };

  const stopsByEntityId = indexStopsByEntityId(stops);

  assert.equal(stopsByEntityId.get('stop/a'), stops.features[0]);
  assert.equal(stopsByEntityId.get('stop/b'), stops.features[1]);
});
