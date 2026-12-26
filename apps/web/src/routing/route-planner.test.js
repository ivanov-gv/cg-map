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
  const createElement = () => ({append() {}});
  installGlobal('document', {getElementById: elementById, createElement});
  installGlobal('navigator', {onLine: true});
  const windowListeners = new Map();
  installGlobal('addEventListener', (type, listener) => windowListeners.set(type, listener));
  const publishedRoutes = [];
  const cameraMoves = [];
  const map = {
    addSource() {},
    addLayer() {},
    resize() {},
    getBearing: () => 35,
    fitBounds: (bounds, options) => cameraMoves.push({bounds, options}),
    getSource: () => ({setData: (data) => publishedRoutes.push(data)})
  };
  const planner = new RoutePlanner(map, {router, fetchImpl, framePadding: () => framePadding});
  const goOffline = () => windowListeners.get('offline')();
  return {planner, buttons, elementById, publishedRoutes, cameraMoves, installGlobal, goOffline};
}

const framePadding = {top: 80, right: 40, bottom: 280, left: 20};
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
  const fetchImpl = async () => {
    transitRequests++;
    const data = transitRequests === 1 ? routes : stops;
    return {ok: true, json: async () => data};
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
    assert.deepEqual(move.options.padding, framePadding);
    assert.equal(move.options.maxZoom, 17);
    assert.equal(move.options.bearing, 35, 'a map the person turned stays turned');
  }
});

test('the travelled part turns grey under what is left, and the stops stay where they are', testContext => {
  const {planner, publishedRoutes} = plannerEnvironment(testContext);
  const ride = {kind: 'bus', coordinates: [from.coordinates, to.coordinates], approximate: true, colour: '#aa0000'};
  planner.route = {legs: [ride]};
  planner.showPassedPart(1000);
  const {features} = publishedRoutes.at(-1);
  assert.deepEqual(features.map(({properties}) => properties.kind), ['passed', 'bus', 'bus-stop', 'bus-stop']);
  const [passed, remaining, ...stops] = features.map(({geometry}) => geometry.coordinates);
  assert.deepEqual(passed.at(-1), remaining[0]);
  assert.deepEqual(stops, ride.coordinates);
});

const walkFrom = start => ({
  mode: 'walk',
  distance: 100,
  duration: 80,
  legs: [{
    kind: 'walk',
    coordinates: [start.coordinates, to.coordinates],
    distance: 100,
    duration: 80,
    approximate: false,
    steps: []
  }]
});

// Navigation follows the planned route, so nothing but a finished replacement may take it off the map.
test('a new route from here replaces the route in use only when it arrives', async testContext => {
  const here = {name: 'Your location', coordinates: [19.22, 42.441]};
  let answer = async () => {
    throw new Error('Routing service unavailable. Try again shortly.');
  };
  const {planner, publishedRoutes} = plannerEnvironment(testContext, {router: {route: () => answer()}});
  planner.mode = 'walk';
  planner.endpoints = {from, to};
  planner.renderItinerary(walkFrom(from));
  const publishedBefore = publishedRoutes.length;

  assert.equal(await planner.replanFrom(here), 'Routing service unavailable. Try again shortly.');
  assert.equal(publishedRoutes.length, publishedBefore);
  assert.deepEqual(planner.endpoints.from, from);

  answer = async () => walkFrom(here);
  assert.equal(await planner.replanFrom(here), null);
  assert.deepEqual(publishedRoutes.at(-1).features[0].geometry.coordinates[0], here.coordinates);
  assert.deepEqual(planner.endpoints, {from: here, to});
});

test('a cancelled new route changes nothing, however late it arrives', async testContext => {
  let answer;
  const router = {route: () => new Promise(resolve => (answer = resolve))};
  const {planner} = plannerEnvironment(testContext, {router});
  planner.mode = 'walk';
  planner.endpoints = {from, to};
  planner.renderItinerary(walkFrom(from));
  const plannedRoute = planner.route;
  const here = {name: 'Your location', coordinates: [19.22, 42.441]};
  const replanning = planner.replanFrom(here);
  planner.cancelRequest();
  answer(walkFrom(here));
  assert.equal(await replanning, undefined);
  assert.equal(planner.route, plannedRoute);
  assert.deepEqual(planner.endpoints, {from, to});
});

test('losing the connection clears a planned route but not one that is being followed', testContext => {
  const {planner, publishedRoutes, goOffline} = plannerEnvironment(testContext);
  planner.isRouteInUse = true;
  goOffline();
  assert.equal(publishedRoutes.length, 0);
  planner.isRouteInUse = false;
  goOffline();
  assert.equal(publishedRoutes.at(-1).features.length, 0);
});
