import assert from 'node:assert/strict';
import test from 'node:test';
import {registerMapLoaded} from './map-lifecycle.js';

function createFakeMap() {
  let isMapLoaded = false;
  let repaintCount = 0;
  const eventHandlers = new Map();
  const map = {
    on(eventName, handler) {
      eventHandlers.set(eventName, handler);
    },
    loaded() {
      return isMapLoaded;
    },
    triggerRepaint() {
      repaintCount += 1;
    }
  };

  return {
    eventHandlers,
    map,
    setLoaded(value) {
      isMapLoaded = value;
    },
    get repaintCount() {
      return repaintCount;
    }
  };
}

test('source errors repaint only while the loaded map has not fired load', () => {
  const fakeMap = createFakeMap();

  registerMapLoaded(fakeMap.map, () => {}, () => {});

  const errorHandler = fakeMap.eventHandlers.get('error');
  assert.equal(typeof errorHandler, 'function', 'source errors should have a recovery handler');

  errorHandler();
  assert.equal(fakeMap.repaintCount, 0, 'errors before the map loads should not repaint');

  fakeMap.setLoaded(true);
  errorHandler();
  assert.equal(fakeMap.repaintCount, 1, 'a loaded map with an un-fired load event should repaint once');

  fakeMap.eventHandlers.get('load')();
  errorHandler();
  assert.equal(fakeMap.repaintCount, 1, 'errors after load should not repaint');
});

test('map load installs app layers before refreshing attribution and only once', () => {
  const fakeMap = createFakeMap();
  const sideEffects = [];

  registerMapLoaded(
    fakeMap.map,
    () => sideEffects.push('layers'),
    () => sideEffects.push('attribution')
  );
  const loadHandler = fakeMap.eventHandlers.get('load');
  loadHandler();
  loadHandler();

  assert.deepEqual(sideEffects, ['layers', 'attribution']);
});