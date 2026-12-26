import test from 'node:test';
import assert from 'node:assert/strict';
import {RouteEndpoints} from './route-endpoints.js';

const museum = {name: 'Museum', coordinates: [19.26, 42.44]};
const liveFix = {state: 'live', fix: {coordinates: [19.2, 42.4]}};

const newerFix = {state: 'live', fix: {coordinates: [19.4, 42.5]}};

function endpointsWithPosition(testContext, initialPosition) {
  const previousDocument = globalThis.document;
  globalThis.document = {getElementById: () => ({textContent: ''})};
  testContext.after(() => {
    globalThis.document = previousDocument;
  });
  const published = [];
  let position = initialPosition;
  let locationRequests = 0;
  const endpoints = new RouteEndpoints({
    position: () => position,
    requestPosition: () => {
      locationRequests++;
    },
    showMarkers: () => {},
    onChange: ({from, to}, message) => published.push([from?.name ?? null, to?.name ?? null, message])
  });
  const moveTo = newPosition => {
    position = newPosition;
  };
  return {endpoints, published, moveTo, locationRequests: () => locationRequests};
}

test('a destination chosen first starts from the current location', testContext => {
  const {endpoints, published, locationRequests} = endpointsWithPosition(testContext, liveFix);
  endpoints.set('to', museum);
  assert.deepEqual(published, [['Your location', 'Museum', '']]);
  assert.equal(locationRequests(), 0);
});

test('a destination waits for a location that is still being found, and only once', testContext => {
  const {endpoints, published, locationRequests} = endpointsWithPosition(testContext, {state: 'prompt', fix: null});
  endpoints.set('to', museum);
  endpoints.positionChanged({state: 'acquiring', fix: null});
  endpoints.positionChanged(liveFix);
  endpoints.positionChanged(liveFix);
  assert.equal(locationRequests(), 1);
  assert.deepEqual(published, [
    [null, 'Museum', 'Finding your location…'],
    ['Your location', 'Museum', '']
  ]);
});

test('another destination starts from where the person is now, but keeps a start they chose', testContext => {
  const {endpoints, moveTo} = endpointsWithPosition(testContext, liveFix);
  endpoints.set('to', museum);
  moveTo(newerFix);
  endpoints.set('to', {name: 'Theatre', coordinates: [19.27, 42.45]});
  assert.deepEqual(endpoints.endpoints.from.coordinates, newerFix.fix.coordinates);

  endpoints.set('from', museum);
  endpoints.set('to', {name: 'Theatre', coordinates: [19.27, 42.45]});
  assert.equal(endpoints.endpoints.from.name, 'Museum');
});

test('without a location the person is asked for a start', testContext => {
  const blocked = endpointsWithPosition(testContext, {state: 'denied', fix: null});
  blocked.endpoints.set('to', museum);
  assert.deepEqual(blocked.published, [[null, 'Museum', 'Choose a starting point']]);
  assert.equal(blocked.locationRequests(), 0);

  const failing = endpointsWithPosition(testContext, {state: 'acquiring', fix: null});
  failing.endpoints.set('to', museum);
  failing.endpoints.positionChanged({state: 'timeout', fix: null});
  // The person may choose a start by then; a late fix must not replace that choice.
  failing.endpoints.positionChanged(liveFix);
  assert.deepEqual(failing.published.at(-1), [null, 'Museum', 'Choose a starting point']);

  // An old fix never becomes a start, so waiting ends once the device stops sending newer ones.
  const outdated = endpointsWithPosition(testContext, {...liveFix, state: 'stale'});
  outdated.endpoints.set('to', museum);
  outdated.endpoints.positionChanged({...liveFix, state: 'stale', isUpdateFailing: true});
  assert.deepEqual(outdated.published.at(-1), [null, 'Museum', 'Choose a starting point']);
});
