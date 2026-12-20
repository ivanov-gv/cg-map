import test from 'node:test';
import assert from 'node:assert/strict';
import {entityIdsInFeature, parseJsonProperty} from './map-feature-properties.mjs';

test('nested feature properties accept JSON strings and decoded values', () => {
  const expectedActiveIds = ['node/1', 'node/2'];

  assert.deepEqual(parseJsonProperty(JSON.stringify(expectedActiveIds)), expectedActiveIds);
  assert.deepEqual(parseJsonProperty(expectedActiveIds), expectedActiveIds);
});

test('feature entity lookup handles decoded IDs and falls back on malformed JSON', () => {
  const expectedEntityIds = ['node/direct', 'node/active'];

  assert.deepEqual(
    entityIdsInFeature({entityId: 'node/direct', activeIds: JSON.stringify(['node/active'])}),
    expectedEntityIds
  );
  assert.deepEqual(entityIdsInFeature({entityId: 'node/direct', activeIds: ['node/active']}), expectedEntityIds);
  assert.deepEqual(entityIdsInFeature({entityId: 'node/direct', activeIds: '{broken'}), ['node/direct']);
});