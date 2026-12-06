import test from 'node:test';
import assert from 'node:assert/strict';
import {roadURL, parseRoadRoute, RoadRouter} from '../src/routing/routing.js';
import {planTransit} from '../src/routing/transit-routing.js';
import {indexStopsByEntityId} from '../src/shared/transit-data.js';
const routes = {
  version: 2,
  retrievedAt: '2026-10-18T19:00:00Z',
  lines: [
    {entityId: 'line/1', number: '1', name: 'One'},
    {entityId: 'line/2', number: '2', name: 'Two'}
  ],
  directions: [
    {entityId: 'direction/1', lineEntityId: 'line/1', headsign: 'B'},
    {entityId: 'direction/2', lineEntityId: 'line/2', headsign: 'C'}
  ],
  variants: [
    {entityId: 'variant/1', directionEntityId: 'direction/1', stops: ['a', 'b']},
    {entityId: 'variant/2', directionEntityId: 'direction/2', stops: ['b', 'c']}
  ],
  timingProfiles: [
    {entityId: 'profile/1', variantEntityId: 'variant/1', offsets: [0, 300]},
    {entityId: 'profile/2', variantEntityId: 'variant/2', offsets: [0, 360]}
  ]
};
const stopDocument = {
  type: 'FeatureCollection',
  features: [
    {type: 'Feature', geometry: {type: 'Point', coordinates: [19.2, 42.44]}, properties: {entityId: 'a', name: 'A'}},
    {type: 'Feature', geometry: {type: 'Point', coordinates: [19.22, 42.44]}, properties: {entityId: 'b', name: 'B'}},
    {type: 'Feature', geometry: {type: 'Point', coordinates: [19.24, 42.44]}, properties: {entityId: 'c', name: 'C'}}
  ]
};
const stopsByEntityId = indexStopsByEntityId(stopDocument);
const road = () => ({
  code: 'Ok',
  routes: [
    {
      distance: 1200,
      duration: 180,
      geometry: {
        type: 'LineString',
        coordinates: [
          [19.2, 42.44],
          [19.24, 42.44]
        ]
      },
      legs: [{steps: []}]
    }
  ]
});
test('walk uses the separate foot profile; invalid coordinates and service routes are rejected', () => {
  assert.match(roadURL('walk', [19, 42], [20, 43]), /routed-foot/);
  assert.match(roadURL('car', [19, 42], [20, 43]), /routed-car/);
  const walkingURL = new URL(roadURL('walk', [19, 42], [20, 43]));
  const drivingURL = new URL(roadURL('car', [19, 42], [20, 43]));
  assert.equal(walkingURL.searchParams.get('radiuses'), '300;300');
  assert.equal(drivingURL.searchParams.get('radiuses'), '1000;1000');
  assert.throws(() => roadURL('walk', [NaN, 42], [20, 43]));
  assert.throws(() => parseRoadRoute({code: 'NoRoute'}, 'car'));
  const bad = road();
  bad.routes[0].geometry.coordinates[0] = [Infinity, 42];
  assert.throws(() => parseRoadRoute(bad, 'car'));
});
test('road results are cached and cancelled queued requests do not fetch', async () => {
  let calls = 0;
  const router = new RoadRouter(async () => {
    calls++;
    return Response.json(road());
  });
  await router.route('car', [19.2, 42.44], [19.24, 42.44]);
  await router.route('car', [19.2, 42.44], [19.24, 42.44]);
  assert.equal(calls, 1);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(router.route('walk', [19.2, 42.44], [19.24, 42.44], controller.signal));
  assert.equal(calls, 1);
});
test('transit supports direct buses and one transfer without fabricating waiting times', () => {
  const direct = planTransit(routes, stopsByEntityId, [19.2, 42.44], [19.22, 42.44]);
  assert.equal(direct.legs.filter(leg => leg.kind === 'bus').length, 1);
  assert.equal(direct.duration, 300);
  const transfer = planTransit(routes, stopsByEntityId, [19.2, 42.44], [19.24, 42.44]);
  assert.deepEqual(
    transfer.legs.filter(leg => leg.kind === 'bus').map(leg => leg.route),
    ['1', '2']
  );
  assert.equal(transfer.duration, 660);
  assert.throws(() => planTransit(routes, stopsByEntityId, [19.24, 42.44], [19.2, 42.44]), /No bus suggestion/);
  assert.throws(() => planTransit(routes, stopsByEntityId, [18, 43], [20, 43]), /No bus suggestion/);
});

test('a provider response arriving after cancellation cannot enter the route cache', async () => {
  let respond;
  let started;
  const waiting = new Promise(resolve => {
    started = resolve;
  });
  const router = new RoadRouter(
    () =>
      new Promise(resolve => {
        respond = resolve;
        started();
      })
  );
  const controller = new AbortController();
  const pending = router.route('car', [19.2, 42.44], [19.24, 42.44], controller.signal);
  await waiting;
  controller.abort();
  respond(Response.json(road()));
  await assert.rejects(pending);
  assert.equal(router.cache.size, 0);
});
