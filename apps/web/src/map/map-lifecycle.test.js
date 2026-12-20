import assert from 'node:assert/strict';
import test from 'node:test';
import {createPublicMap, registerMapStyleLoaded} from './map-lifecycle.js';

test('style load installs app layers before refreshing attribution', () => {
  let styleLoadHandler;
  const map = {
    on(eventName, handler) {
      assert.equal(eventName, 'style.load');
      styleLoadHandler = handler;
    }
  };
  const sideEffects = [];

  registerMapStyleLoaded(
    map,
    () => sideEffects.push('layers'),
    () => sideEffects.push('attribution')
  );
  styleLoadHandler();

  assert.deepEqual(sideEffects, ['layers', 'attribution']);
});

test('scale-sensitive building numbers use an isolated copy of the basemap source', () => {
  let mapOptions;
  class TestMap {
    constructor(options) {
      mapOptions = options;
    }

    setMissingStyleImageResolver() {}
    addControl() {}
    getContainer() {
      return {};
    }
    once() {}
  }
  const previousResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    observe() {}
  };

  try {
    createPublicMap({
      engine: {Map: TestMap, NavigationControl: class {}, ScaleControl: class {}},
      basemapURL: 'pmtiles://archive',
      assetBaseURL: 'https://map.test/'
    });
  } finally {
    if (previousResizeObserver === undefined) delete globalThis.ResizeObserver;
    else globalThis.ResizeObserver = previousResizeObserver;
  }

  const basemapSource = mapOptions.style.sources.basemap;
  const buildingNumberSourceId = 'building-number-labels';
  const buildingNumberSource = mapOptions.style.sources[buildingNumberSourceId];
  assert.notStrictEqual(buildingNumberSource, basemapSource);
  assert.deepEqual(buildingNumberSource, basemapSource);
  assert.equal(
    mapOptions.style.layers.find(layer => layer.id === 'building-numbers').source,
    buildingNumberSourceId
  );
});