import test from 'node:test';
import assert from 'node:assert/strict';
import {RoutePlanner} from './route-planner.js';

// The UI boundary is small: record its visible text, mode states and published route geometry.
function plannerEnvironment(testContext, {router, fetchImpl} = {}) {
  const previousGlobals = new Map();
  const installGlobal = (name, value) => {
    previousGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, {value, configurable: true});
  };
  testContext.after(() => {
    for (const [name, descriptor] of previousGlobals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  const buttons = ['car', 'walk', 'transit'].map((mode) => ({
    dataset: {mode},
    attributes: new Map(),
    addEventListener(_type, listener) {
      this.click = listener;
    },
    setAttribute(name, value) {
      this.attributes.set(name, value);
    }
  }));
  const elements = new Map();
  const elementById = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        dataset: {},
        textContent: '',
        hidden: true,
        replaceChildren() {},
        addEventListener() {},
        querySelectorAll: () => buttons
      });
    }
    return elements.get(id);
  };
  installGlobal('document', {getElementById: elementById});
  installGlobal('navigator', {onLine: true});
  installGlobal('addEventListener', () => {});
  const publishedRoutes = [];
  const cameraMoves = [];
  const map = {
    addSource() {},
    addLayer() {},
    resize() {},
    fitBounds: (bounds, options) => cameraMoves.push({bounds, options}),
    getSource: () => ({setData: (data) => publishedRoutes.push(data)})
  };
  const planner = new RoutePlanner(map, {router, fetchImpl});
  return {planner, buttons, elementById, publishedRoutes, cameraMoves, installGlobal};
}

const from = {coordinates: [19.2, 42.44]};
const to = {coordinates: [19.24, 42.44]};

test('choosing a mode presses only that mode and recalculates once', (testContext) => {
  const {planner, buttons} = plannerEnvironment(testContext);
  let calculations = 0;
  planner.calculate = () => {
    calculations++;
  };
  buttons[1].click();
  assert.equal(planner.mode, 'walk');
  assert.deepEqual(
    buttons.map((button) => button.attributes.get('aria-pressed')),
    ['false', 'true', 'false']
  );
  assert.equal(calculations, 1);
});

test('transit mode uses the local network while offline without calling the road provider', async testContext => {
  let roadRequests = 0;
  let transitRequests = 0;
  let renderedResult;
  const routes = {
    retrievedAt: '2026-10-18T19:00:00Z',
    lines: [{entityId: 'line/6', number: '6'}],
    directions: [{entityId: 'direction/6', lineEntityId: 'line/6', headsign: 'End'}],
    variants: [{entityId: 'variant/6', directionEntityId: 'direction/6', stops: ['from', 'to']}],
    timingProfiles: [{variantEntityId: 'variant/6', offsets: [0, 600]}]
  };
  const stops = {features: [
    {properties: {entityId: 'from', name: 'Start'}, geometry: {coordinates: from.coordinates}},
    {properties: {entityId: 'to', name: 'End'}, geometry: {coordinates: to.coordinates}}
  ]};
  const router = {
    route: async () => {
      roadRequests++;
      return {legs: []};
    }
  };
  const fetchImpl = async url => {
    transitRequests++;
    assert.ok(['data/transit-routes.json', 'data/transport-stops.geojson'].includes(url));
    return {ok: true, json: async () => url.endsWith('routes.json') ? routes : stops};
  };
  const {planner, installGlobal} = plannerEnvironment(testContext, {router, fetchImpl});
  installGlobal('navigator', {onLine: false});
  planner.mode = 'transit';
  planner.endpoints = {from, to};
  planner.render = result => {
    renderedResult = result;
  };

  await planner.calculate();

  assert.equal(transitRequests, 2);
  assert.equal(roadRequests, 0);
  assert.equal(renderedResult.mode, 'transit');
  assert.equal(renderedResult.duration, 600);
});

test('offline road routing reports the connection requirement without calling the provider', async testContext => {
  let roadRequests = 0;
  const router = {
    route: async () => {
      roadRequests++;
      return {legs: []};
    }
  };
  const {planner, elementById, installGlobal} = plannerEnvironment(testContext, {router});
  installGlobal('navigator', {onLine: false});
  planner.endpoints = {from, to};

  await planner.calculate();

  assert.equal(roadRequests, 0);
  assert.equal(elementById('route-status').textContent, 'Car and walking routes need an internet connection.');
  assert.equal(elementById('route-retry').hidden, true);
});

test('clearing endpoints while transit data loads prevents the late route from rendering', async (testContext) => {
  const responses = [];
  const fetchImpl = () =>
    new Promise((resolve) => {
      responses.push(resolve);
    });
  const {planner, elementById, publishedRoutes} = plannerEnvironment(testContext, {fetchImpl});
  planner.mode = 'transit';
  planner.endpoints = {from, to};
  let wasRendered = false;
  planner.render = () => {
    wasRendered = true;
  };
  const pending = planner.calculate();
  planner.setEndpoints({});
  responses.forEach(respond => respond(Response.json({features: []})));
  await pending;
  assert.equal(wasRendered, false);
  assert.equal(planner.network, undefined);
  assert.equal(elementById('route-status').dataset.state, 'idle');
  assert.equal(publishedRoutes.at(-1).features.length, 0);
});

test('an unavailable foot router keeps the approximate walking link', async (testContext) => {
  const router = {
    route: async () => {
      throw new Error('Provider unavailable');
    }
  };
  const {planner} = plannerEnvironment(testContext, {router});
  const leg = {
    kind: 'walk',
    coordinates: [from.coordinates, to.coordinates],
    distance: 100,
    approximate: true
  };
  const result = {legs: [leg]};
  await planner.refineWalkingLegs(result, new AbortController().signal, planner.generation);
  assert.equal(result.legs[0], leg);
});

test('a cancelled walking refinement propagates cancellation instead of using a stale result', async (testContext) => {
  const controller = new AbortController();
  const router = {
    route: async () => {
      controller.abort();
      controller.signal.throwIfAborted();
    }
  };
  const {planner} = plannerEnvironment(testContext, {router});
  const result = {legs: [{kind: 'walk', coordinates: [from.coordinates, to.coordinates], distance: 100}]};
  await assert.rejects(planner.refineWalkingLegs(result, controller.signal, planner.generation), {
    name: 'AbortError'
  });
});

test('coincident endpoints show a clear status instead of calling the provider', async testContext => {
  let requests = 0;
  const router = {
    route: async () => {
      requests++;
      return {legs: []};
    }
  };
  const {planner, elementById, publishedRoutes} = plannerEnvironment(testContext, {router});
  planner.endpoints = {from, to: {coordinates: [...from.coordinates]}};
  await planner.calculate();
  assert.match(elementById('route-status').textContent, /same point/);
  assert.equal(requests, 0);
  assert.equal(publishedRoutes.at(-1).features.length, 0);
});

test('a provider failure shows its message and offers a retry without stale geometry', async testContext => {
  const router = {
    route: async () => {
      throw new Error('Routing service unavailable. Try again shortly.');
    }
  };
  const {planner, elementById, publishedRoutes} = plannerEnvironment(testContext, {router});
  planner.endpoints = {from, to};
  await planner.calculate();
  assert.equal(elementById('route-status').textContent, 'Routing service unavailable. Try again shortly.');
  assert.equal(elementById('route-status').dataset.state, 'error');
  assert.equal(elementById('route-retry').hidden, false);
  assert.equal(publishedRoutes.at(-1).features.length, 0);
});

// Preserve the route planner's existing live preference, independent of the startup camera policy.
test('route framing reads reduced motion for each camera move and includes both endpoints', (testContext) => {
  const {planner, cameraMoves, installGlobal} = plannerEnvironment(testContext);
  let isReducedMotionEnabled = false;
  installGlobal('matchMedia', (query) => {
    assert.equal(query, '(prefers-reduced-motion: reduce)');
    return {matches: isReducedMotionEnabled};
  });
  planner.endpoints = {from, to};
  const result = {
    legs: [
      {
        coordinates: [
          [19.21, 42.44],
          [19.23, 42.44]
        ]
      }
    ]
  };
  planner.frameRoute(result);
  isReducedMotionEnabled = true;
  planner.frameRoute(result);
  isReducedMotionEnabled = false;
  planner.frameRoute(result);
  assert.deepEqual(
    cameraMoves.map((move) => move.options.duration),
    [450, 0, 450]
  );
  for (const move of cameraMoves) {
    assert.deepEqual(move.bounds, [from.coordinates, to.coordinates]);
    assert.deepEqual(move.options.padding, {top: 115, right: 65, bottom: 90, left: 65});
    assert.equal(move.options.maxZoom, 17);
  }
});
