import test from 'node:test';
import assert from 'node:assert/strict';
import {createMap, whenMapReady, hitTest, offsetCoordinate} from './index.js';
import {summitIconId} from './hill-layers.js';
import {railwayIconId} from './railway-layers.js';

// A small eventful engine keeps lifecycle tests isolated from GPU, network and the DOM.
class TestMap {
  constructor(options) {
    this.options = options;
    this.events = new Map();
    this.sources = new Map();
    this.layers = new Map();
    this.images = new Map();
    this.imageAddCounts = new Map();
    this.resizeCount = 0;
    this.controls = [];
    this.missingStyleImageResolver = null;
  }
  addControl(control, position) {
    this.controls.push({control, position});
  }
  getContainer() {
    return {clientWidth: 400, clientHeight: 300};
  }
  resize() {
    this.resizeCount++;
  }
  on(name, callback) {
    if (!this.events.has(name)) this.events.set(name, new Set());
    this.events.get(name).add(callback);
  }
  once(name, callback) {
    const wrapper = () => {
      this.off(name, wrapper);
      callback();
    };
    wrapper.original = callback;
    this.on(name, wrapper);
  }
  off(name, callback) {
    for (const registered of this.events.get(name) ?? []) {
      if (registered === callback || registered.original === callback) this.events.get(name).delete(registered);
    }
  }
  emit(name) {
    for (const callback of [...(this.events.get(name) ?? [])]) callback();
  }
  addSource(name, specification) {
    this.sources.set(name, {
      ...specification,
      setData(data) {
        this.data = data;
      }
    });
  }
  addLayer(layer) {
    this.layers.set(layer.id, layer);
  }
  setMissingStyleImageResolver(resolver) {
    this.missingStyleImageResolver = resolver;
  }
  hasImage(imageId) {
    return this.images.has(imageId);
  }
  addImage(imageId, image, options) {
    const addCount = (this.imageAddCounts.get(imageId) ?? 0) + 1;
    this.imageAddCounts.set(imageId, addCount);
    this.images.set(imageId, {image, options});
  }
  getLayer(name) {
    return this.layers.get(name);
  }
  project([longitude, latitude]) {
    return {x: longitude * 10, y: latitude * 10};
  }
  unproject([horizontal, vertical]) {
    return {toArray: () => [horizontal / 10, vertical / 10], distanceTo: () => 100};
  }
  queryRenderedFeatures(bounds, options) {
    this.lastQuery = {bounds, options};
    return [{id: 1}];
  }
}

test('map lifecycle installs shared controls and tears down observers/listeners', async t => {
  let resizeCallback;
  let didDisconnect = false;
  const scheduledFrames = new Map();
  let nextFrameId = 1;
  const previousGlobals = {
    ResizeObserver: globalThis.ResizeObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame
  };
  t.after(() => {
    for (const [name, value] of Object.entries(previousGlobals)) {
      if (value) globalThis[name] = value;
      else delete globalThis[name];
    }
  });
  globalThis.requestAnimationFrame = callback => {
    scheduledFrames.set(nextFrameId, callback);
    return nextFrameId++;
  };
  globalThis.cancelAnimationFrame = frameId => scheduledFrames.delete(frameId);
  globalThis.ResizeObserver = class {
    constructor(callback) {
      resizeCallback = callback;
    }
    observe() {}
    disconnect() {
      didDisconnect = true;
    }
  };
  // Startup installs the building-number scale, which makes this one MapLibre call.
  class StartupMap extends TestMap {
    setLayoutProperty() {}
  }
  const engine = {Map: StartupMap, NavigationControl: class {}, ScaleControl: class {}};
  const map = createMap({engine, container: 'test', basemapURL: 'archive', assetBaseURL: 'https://local.test/'});
  const resolveMissingStyleImage = map.missingStyleImageResolver;
  assert.equal(typeof resolveMissingStyleImage, 'function');
  resolveMissingStyleImage(summitIconId);
  resolveMissingStyleImage(railwayIconId);
  resolveMissingStyleImage('unknown-icon');
  resolveMissingStyleImage(summitIconId);
  assert.deepEqual([...map.images.keys()].sort(), [railwayIconId, summitIconId].sort());
  assert.equal(map.imageAddCounts.get(summitIconId), 1);
  assert.equal(map.imageAddCounts.get(railwayIconId), 1);
  const ready = whenMapReady(map);
  map.emit('load');
  await ready;
  assert.equal(await whenMapReady(map), map);
  assert.equal(map.controls.length, 2);
  assert.ok(map.getLayer('satellite-preview'));
  resizeCallback();
  resizeCallback();
  assert.equal(map.resizeCount, 0);
  assert.equal(scheduledFrames.size, 1);
  for (const runFrame of scheduledFrames.values()) runFrame();
  assert.equal(map.resizeCount, 1);
  scheduledFrames.clear();
  resizeCallback();
  map.emit('remove');
  assert.equal(scheduledFrames.size, 0);
  assert.equal(map.missingStyleImageResolver, null);
  await assert.rejects(whenMapReady(map), /has been removed/);
  assert.equal(didDisconnect, true);
  assert.equal(map.events.get('move').size, 0);
  assert.equal(map.events.get('resize').size, 0);
});

test('startup rejects removal and timeout, cleaning listeners', async () => {
  const removed = new TestMap();
  const ready = whenMapReady(removed);
  removed.emit('remove');
  await assert.rejects(ready, /removed before startup/);
  assert.equal(removed.events.get('load').size, 0);
  const stalled = new TestMap();
  await assert.rejects(whenMapReady(stalled, 1), /timed out/);
  assert.equal(stalled.events.get('load').size, 0);
});

test('relative projection and hit tests ignore missing optional layers', () => {
  const map = new TestMap();
  assert.deepEqual(offsetCoordinate(map, [19.25, 42.5], 20, -10), [21.25, 41.5]);
  assert.deepEqual(hitTest(map, {x: 40, y: 50}, ['missing']), []);
  map.addLayer({id: 'present'});
  assert.deepEqual(hitTest(map, {x: 40, y: 50}, ['missing', 'present']), [{id: 1}]);
  assert.deepEqual(map.lastQuery, {
    bounds: [
      [35, 45],
      [45, 55]
    ],
    options: {layers: ['present']}
  });
});
