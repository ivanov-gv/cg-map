import test from 'node:test';
import assert from 'node:assert/strict';
import {measurePath} from '../shared/path-geometry.js';
import {Navigation} from './navigation.js';

const onStreet = [0.002, 0];
const besideStreet = [0.002, 0.003];
const failure = 'Routing service unavailable. Try again shortly.';

function streetGuidance() {
  const path = measurePath([[0, 0], [0.01, 0]]);
  const {lengthMetres} = path;
  return {
    path,
    legs: [{kind: 'walk', startMetres: 0, endMetres: lengthMetres, durationSeconds: 1000, isApproximate: false}],
    steps: [{action: 'arrive', atMetres: lengthMetres, instruction: 'Arrive'}],
    destinationGapMetres: 0
  };
}

function fakeElement() {
  const attributes = new Map();
  return {
    textContent: '',
    hidden: false,
    children: [],
    addEventListener(_type, listener) {
      this.click = listener;
    },
    replaceChildren() {},
    focus() {},
    setAttribute: (name, value) => attributes.set(name, value),
    getAttribute: name => attributes.get(name)
  };
}

// The planner's requests are answered by the test; everything else only has to accept the calls.
function startNavigation(testContext) {
  const elements = new Map();
  const elementById = id => elements.get(id) ?? elements.set(id, fakeElement()).get(id);
  globalThis.document = {getElementById: elementById, createElement: fakeElement, addEventListener() {}};
  testContext.after(() => {
    delete globalThis.document;
  });
  const requests = {answer: null, isCancelled: false, startsReplaced: 0};
  const planner = {
    guidance: streetGuidance,
    showPassedPart() {},
    frameRoute() {},
    replanFrom: () => new Promise(resolve => (requests.answer = resolve)),
    cancelRequest: () => (requests.isCancelled = true)
  };
  const locationControls = {snapshot: {state: 'idle', fix: null}, startGuidedFollowing() {}, stopGuidedFollowing() {}};
  const navigation = new Navigation({
    planner: () => planner,
    interface: () => ({setNavigating() {}}),
    endpoints: {locationEndpoint: coordinates => ({coordinates}), replaceStart: () => requests.startsReplaced++},
    locationControls,
    onOrientationChanged() {}
  });
  navigation.start();
  let seconds = 0;
  const walkTo = (...places) => {
    for (const coordinates of places) {
      seconds += 1;
      locationControls.snapshot = {state: 'live', fix: {coordinates, accuracy: 5, timestamp: seconds * 1000}};
      navigation.positionChanged(locationControls.snapshot);
    }
  };
  return {navigation, elementById, requests, walkTo};
}

test('ending navigation while a new route is being found keeps the planned one', async testContext => {
  const {navigation, elementById, requests, walkTo} = startNavigation(testContext);
  walkTo(onStreet, besideStreet, besideStreet, besideStreet);
  elementById('replan-route').click();
  elementById('end-navigation').click();
  assert.equal(navigation.isActive, false);
  assert.equal(requests.isCancelled, true);
  requests.answer(null);
  await Promise.resolve();
  assert.equal(requests.startsReplaced, 0);
  assert.equal(navigation.isActive, false);
});

test('a new route that fails is announced, and forgotten once the person is back on the route', async testContext => {
  const {elementById, requests, walkTo} = startNavigation(testContext);
  const progress = elementById('navigation-progress');
  walkTo(onStreet, besideStreet, besideStreet, besideStreet);
  elementById('replan-route').click();
  requests.answer(failure);
  await Promise.resolve();
  assert.equal(progress.textContent, failure);
  assert.equal(progress.getAttribute('aria-live'), 'polite');

  walkTo(onStreet);
  assert.equal(progress.getAttribute('aria-live'), 'off');
  walkTo(besideStreet, besideStreet, besideStreet);
  assert.equal(progress.textContent, 'Go back to the line, or ask for a new route.');
});
