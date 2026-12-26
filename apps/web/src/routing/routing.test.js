import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRoadRoute, roadURL, RoadRouter} from './routing.js';

const from = [19.2, 42.44];
const to = [19.24, 42.44];

function providerResponse() {
  return {
    code: 'Ok',
    routes: [
      {
        distance: 1200,
        duration: 180,
        geometry: {type: 'LineString', coordinates: [from, [19.22, 42.44], to]},
        legs: [
          {
            steps: [
              {distance: 500, name: 'Main Road', maneuver: {type: 'turn', modifier: 'left'}},
              {distance: 700, maneuver: {type: 'arrive'}}
            ]
          }
        ]
      }
    ]
  };
}

test('road URLs choose separate car and foot profiles and bounded radiuses', () => {
  const carURL = new URL(roadURL('car', from, to));
  const walkingURL = new URL(roadURL('walk', from, to));
  const expectedRouteCoordinates = '/route/v1/driving/19.2,42.44;19.24,42.44';
  const carQuery = [...carURL.searchParams];
  const walkingQuery = [...walkingURL.searchParams];

  assert.equal(carURL.host, 'routing.openstreetmap.de');
  assert.equal(carURL.pathname, `/routed-car${expectedRouteCoordinates}`);
  assert.deepEqual(carQuery, [
    ['overview', 'full'],
    ['geometries', 'geojson'],
    ['steps', 'true'],
    ['radiuses', '1000;1000']
  ]);
  assert.equal(walkingURL.host, 'routing.openstreetmap.de');
  assert.equal(walkingURL.pathname, `/routed-foot${expectedRouteCoordinates}`);
  assert.deepEqual(walkingQuery, [
    ['overview', 'full'],
    ['geometries', 'geojson'],
    ['steps', 'true'],
    ['radiuses', '300;300']
  ]);
});

test('road URLs reject unknown modes and coordinates outside WGS84', () => {
  const invalidRequests = [
    ['transit', from, to],
    ['car', [181, 42], to],
    ['walk', from, [19, 91]],
    ['car', [19, Number.NaN], to],
    ['walk', [19], to]
  ];

  for (const [mode, origin, destination] of invalidRequests) {
    assert.throws(() => roadURL(mode, origin, destination), {message: 'Invalid route request'});
  }
});

test('provider routes keep validated geometry, metrics and steps', () => {
  const route = parseRoadRoute(providerResponse(), 'car');

  assert.deepEqual(route, {
    mode: 'car',
    distance: 1200,
    duration: 180,
    legs: [
      {
        kind: 'car',
        coordinates: [from, [19.22, 42.44], to],
        distance: 1200,
        duration: 180,
        approximate: false,
        steps: [
          {type: 'turn', modifier: 'left', exit: null, street: 'Main Road', distance: 500},
          {type: 'arrive', modifier: null, exit: null, street: '', distance: 700}
        ]
      }
    ]
  });
});

test('provider routes reject missing, negative and malformed results', () => {
  const validRoute = providerResponse().routes[0];
  const invalidCoordinates = [[181, 42], to];
  const invalidResponses = [
    {code: 'NoRoute', routes: []},
    {code: 'Ok', routes: [{...validRoute, distance: -1}]},
    {
      code: 'Ok',
      routes: [{...validRoute, geometry: {type: 'LineString', coordinates: invalidCoordinates}}]
    }
  ];

  for (const response of invalidResponses) {
    assert.throws(() => parseRoadRoute(response, 'car'));
  }
});

test('a malformed provider step becomes a plain continue without distance', () => {
  const response = providerResponse();
  response.routes[0].legs = [{steps: [null, {name: 7, distance: -5, maneuver: {type: 'roundabout', modifier: {}, exit: 'two'}}]}];
  assert.deepEqual(parseRoadRoute(response, 'car').legs[0].steps, [
    {type: 'continue', modifier: null, exit: null, street: '', distance: 0},
    {type: 'roundabout', modifier: null, exit: null, street: '', distance: 0}
  ]);
});

test('road router caches a validated provider result for the same request', async () => {
  let requests = 0;
  const router = new RoadRouter(async (_url, options) => {
    requests++;
    assert.equal(options.credentials, 'omit');
    return {ok: true, json: async () => providerResponse()};
  });

  const firstRoute = await router.route('car', from, to);
  const secondRoute = await router.route('car', from, to);

  assert.equal(requests, 1);
  assert.strictEqual(secondRoute, firstRoute);
});

test('road router returns an actionable error for a provider HTTP failure', async () => {
  const router = new RoadRouter(async () => ({ok: false}));

  await assert.rejects(router.route('car', from, to), {
    message: 'Routing service unavailable. Try again shortly.'
  });
});