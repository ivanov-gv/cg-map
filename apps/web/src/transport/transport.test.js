import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveTransport} from './transport.js';

const startTimeMilliseconds = 1000;
const emptyFeatureCollection = {type: 'FeatureCollection', features: []};

function vehicleState(trustedUntilMilliseconds = 5000) {
  return {
    serverClockOffsetMilliseconds: 0,
    vehicles: {
      startsAtMilliseconds: startTimeMilliseconds,
      trustedUntilMilliseconds,
      list: [
        {
          id: 'bus-1',
          line: '6A',
          positions: [{longitude: 19.26, latitude: 42.44, directionDegrees: 90}]
        }
      ]
    }
  };
}

function createEnvironment() {
  const updates = [];
  const visibility = new Map();
  const scheduledTasks = new Map();
  const stateReceivers = [];
  let currentTimeMilliseconds = startTimeMilliseconds;
  let streamStartCount = 0;
  let streamStopCount = 0;
  let nextTimerId = 0;
  const map = {
    getSource: () => ({setData: data => updates.push(data)}),
    setLayoutProperty: (layerId, property, value) => visibility.set(layerId, {property, value})
  };
  const transport = new LiveTransport(map, {
    streamFactory: ({onState}) => {
      stateReceivers.push(onState);
      return {
        start: () => streamStartCount++,
        stop: () => streamStopCount++
      };
    },
    schedule: (callback, delayMilliseconds) => {
      const timerId = ++nextTimerId;
      scheduledTasks.set(timerId, {callback, delayMilliseconds});
      return timerId;
    },
    cancel: timerId => scheduledTasks.delete(timerId),
    now: () => currentTimeMilliseconds
  });
  return {
    transport,
    updates,
    visibility,
    scheduledTasks,
    stateReceivers,
    setNow: nowMilliseconds => {
      currentTimeMilliseconds = nowMilliseconds;
    },
    get streamStartCount() {
      return streamStartCount;
    },
    get streamStopCount() {
      return streamStopCount;
    }
  };
}

test('enabling starts the stream and a 100 ms tick publishes live vehicles', () => {
  const environment = createEnvironment();

  environment.transport.setEnabled(true);
  assert.equal(environment.streamStartCount, 1);
  assert.equal([...environment.scheduledTasks.values()][0].delayMilliseconds, 100);

  environment.stateReceivers[0](vehicleState());
  [...environment.scheduledTasks.values()][0].callback();
  assert.deepEqual(environment.updates.at(-1).features[0].properties, {id: 'bus-1', line: '6A', bearing: 90});
});

test('a bus is removed when its trusted-until time passes', () => {
  const environment = createEnvironment();
  environment.transport.setEnabled(true);
  environment.stateReceivers[0](vehicleState());
  [...environment.scheduledTasks.values()][0].callback();

  environment.setNow(5000);
  [...environment.scheduledTasks.values()][0].callback();
  assert.deepEqual(environment.updates.at(-1), emptyFeatureCollection);
});

test('pausing stops the stream and clears buses without hiding the stops', () => {
  const environment = createEnvironment();
  environment.transport.setEnabled(true);
  environment.stateReceivers[0](vehicleState());
  [...environment.scheduledTasks.values()][0].callback();

  environment.transport.pause();
  environment.transport.pause();
  assert.equal(environment.streamStopCount, 1);
  assert.equal(environment.scheduledTasks.size, 0);
  assert.deepEqual(environment.updates.at(-1), emptyFeatureCollection);
  assert.equal(environment.visibility.get('transport-stops').value, 'visible');
});

test('resuming starts the stream again without duplicating its timer', () => {
  const environment = createEnvironment();
  environment.transport.setEnabled(true);
  environment.transport.pause();
  environment.transport.resume();
  environment.transport.resume();
  assert.equal(environment.streamStartCount, 2);
  assert.equal(environment.scheduledTasks.size, 1);
  environment.stateReceivers[1](vehicleState());
  [...environment.scheduledTasks.values()][0].callback();
  assert.equal(environment.updates.at(-1).features.length, 1);
});

test('disabling clears buses and hides the bus and stop layers', () => {
  const environment = createEnvironment();
  environment.transport.setEnabled(true);
  environment.stateReceivers[0](vehicleState());
  [...environment.scheduledTasks.values()][0].callback();

  environment.transport.setEnabled(false);
  assert.equal(environment.streamStopCount, 1);
  assert.equal(environment.scheduledTasks.size, 0);
  assert.deepEqual(environment.updates.at(-1), emptyFeatureCollection);
  assert.deepEqual([...environment.visibility.entries()], [
    ['transport-stops', {property: 'visibility', value: 'none'}],
    ['transport-stop-names', {property: 'visibility', value: 'none'}],
    ['transport-buses', {property: 'visibility', value: 'none'}],
    ['transport-routes', {property: 'visibility', value: 'none'}],
    ['transport-bus-directions', {property: 'visibility', value: 'none'}]
  ]);
});
