import assert from 'node:assert/strict';
import test from 'node:test';
import {registerMapLoaded} from './map-lifecycle.js';

test('map load installs app layers before refreshing attribution', () => {
  let loadHandler;
  const map = {
    on(eventName, handler) {
      assert.equal(eventName, 'load');
      loadHandler = handler;
    }
  };
  const sideEffects = [];

  registerMapLoaded(
    map,
    () => sideEffects.push('layers'),
    () => sideEffects.push('attribution')
  );
  loadHandler();

  assert.deepEqual(sideEffects, ['layers', 'attribution']);
});