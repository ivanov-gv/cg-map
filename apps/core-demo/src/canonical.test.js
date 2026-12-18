import test from 'node:test';
import assert from 'node:assert/strict';
import {demoVisibilitySamples, resolveDemoVisibility} from './app.js';

test('samples resolve canonical owner roles and stored icon placements', () => {
  const config = {
    version: 1,
    levels: [{level: 1, minZoom: 12}, {level: 2, minZoom: 14}, {level: 3, minZoom: 15}, {level: 4, minZoom: 16}],
    legacyFallbackLevel: 4
  };
  const policy = {fallbackLevel: 4, kinds: {museum: 2}, categories: {}};
  const result = resolveDemoVisibility(config, policy);
  assert.deepEqual(result.samples.map(sample => sample.level), [2, 4, 4]);
  assert.deepEqual(result.samples.map(sample => sample.coordinates),
    demoVisibilitySamples.map(sample => sample.entity.iconPoint));
  assert.equal(demoVisibilitySamples[0].entity.facts.tourism, 'museum');
  assert.equal(demoVisibilitySamples[2].entity.facts.amenity, 'parking');
});
