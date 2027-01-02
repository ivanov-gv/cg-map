import test from 'node:test';
import assert from 'node:assert/strict';

const encoder = new TextEncoder();
const configuredLiveStreamURL = 'https://live.example.com/cgmap.live.v1.LiveService/Watch';
const requestLiveStreamURL = async () => configuredLiveStreamURL;

function encodeFrame(payload, flags = 0x00) {
  const payloadBytes = typeof payload === 'string' ? encoder.encode(payload) : payload;
  const frameBytes = new Uint8Array(5 + payloadBytes.length);
  frameBytes[0] = flags;
  new DataView(frameBytes.buffer).setUint32(1, payloadBytes.length);
  frameBytes.set(payloadBytes, 5);
  return frameBytes;
}

function liveMessage(overrides = {}) {
  return encoder.encode(
    JSON.stringify({
      state: {sentAt: '2026-12-18T10:54:59.633283180Z', ...overrides}
    })
  );
}

function createScheduler() {
  const tasks = new Map();
  let nextId = 0;
  return {
    schedule(callback, delayMilliseconds) {
      const taskId = ++nextId;
      tasks.set(taskId, {callback, delayMilliseconds});
      return taskId;
    },
    cancel(taskId) {
      tasks.delete(taskId);
    },
    delays() {
      return [...tasks.values()].map(task => task.delayMilliseconds);
    },
    run(delayMilliseconds) {
      const task = [...tasks].find(([, value]) => value.delayMilliseconds === delayMilliseconds);
      assert.ok(task, `Expected a timer after ${delayMilliseconds} ms`);
      tasks.delete(task[0]);
      task[1].callback();
    }
  };
}

function createControlledResponse() {
  let streamController;
  const body = new ReadableStream({
    start(controller) {
      streamController = controller;
    }
  });
  return {response: new Response(body), streamController};
}

function flushStreamWork() {
  return new Promise(resolve => setImmediate(resolve));
}

test('watch request is one Connect envelope containing an empty JSON object', async () => {
  const {watchRequestBody} = await import('./live-stream.js');

  assert.deepEqual([...watchRequestBody()], [0x00, 0x00, 0x00, 0x00, 0x02, 0x7b, 0x7d]);
});

test('Connect envelope reader keeps headers split across chunks', async () => {
  const {ConnectEnvelopeReader} = await import('./live-stream.js');
  const dataFrame = encodeFrame('{"state":{}}');
  const endFrame = encodeFrame('{"error":{}}', 0x02);

  for (let splitIndex = 1; splitIndex < dataFrame.length; splitIndex += 1) {
    const reader = new ConnectEnvelopeReader();
    assert.deepEqual(reader.feed(dataFrame.subarray(0, splitIndex)), []);
    const dataFrames = reader.feed(dataFrame.subarray(splitIndex));
    assert.equal(dataFrames.length, 1);
    assert.equal(dataFrames[0].isEnd, false);
    assert.deepEqual(dataFrames[0].payload, encoder.encode('{"state":{}}'));
    const endFrames = reader.feed(endFrame);
    assert.equal(endFrames[0].isEnd, true);
    assert.deepEqual(endFrames[0].payload, encoder.encode('{"error":{}}'));
  }
});

test('Connect envelope reader rejects unknown flags', async () => {
  const {ConnectEnvelopeReader} = await import('./live-stream.js');
  const reader = new ConnectEnvelopeReader();

  assert.throws(() => reader.feed(encodeFrame('{}', 0x01)), /flags/i);
});

test('Connect envelope reader rejects oversized payloads from the header alone', async () => {
  const {ConnectEnvelopeReader} = await import('./live-stream.js');
  const reader = new ConnectEnvelopeReader();
  const oversizedPayloadLength = 1024 * 1024 + 1;
  const frameHeader = new Uint8Array(5);
  new DataView(frameHeader.buffer).setUint32(1, oversizedPayloadLength);

  assert.throws(
    () => reader.feed(frameHeader),
    new RegExp(`${oversizedPayloadLength}.*1048576`)
  );
});

test('live state parser converts timestamps and represents unset parts as null', async () => {
  const {parseLiveState} = await import('./live-stream.js');
  const sentAtMilliseconds = Date.parse('2026-12-18T10:54:59.633Z');
  const state = parseLiveState(liveMessage(), sentAtMilliseconds - 2500);

  assert.deepEqual(state, {
    serverClockOffsetMilliseconds: 2500,
    vehicles: null,
    carParks: null
  });
});

test('live state parser validates vehicle positions and preserves optional bearings', async () => {
  const {parseLiveState} = await import('./live-stream.js');
  const state = parseLiveState(
    liveMessage({
      vehicles: {
        startsAt: '2026-12-18T10:54:49.163355747Z',
        trustedUntil: '2026-12-18T10:55:49.163355747Z',
        vehicles: [
          {
            id: '168',
            line: '13',
            positions: [
              {longitude: 19.245543, latitude: 42.438667, directionDegrees: 0},
              {longitude: 19.221075, latitude: 42.435043}
            ]
          }
        ]
      }
    }),
    Date.parse('2026-12-18T10:54:59.633Z')
  );

  assert.deepEqual(state.vehicles, {
    startsAtMilliseconds: Date.parse('2026-12-18T10:54:49.163Z'),
    trustedUntilMilliseconds: Date.parse('2026-12-18T10:55:49.163Z'),
    list: [
      {
        id: '168',
        line: '13',
        positions: [
          {longitude: 19.245543, latitude: 42.438667, directionDegrees: 0},
          {longitude: 19.221075, latitude: 42.435043}
        ]
      }
    ]
  });
});

test('live state parser defaults an omitted freeSpots field to zero', async () => {
  const {parseLiveState} = await import('./live-stream.js');
  const state = parseLiveState(
    liveMessage({
      carParks: {
        trustedUntil: '2026-12-18T10:55:39.170055400Z',
        carParks: [{id: '2', name: 'P2 - Beko', position: {longitude: 19.264285, latitude: 42.440876}}]
      }
    }),
    Date.parse('2026-12-18T10:54:59.633Z')
  );

  assert.equal(state.carParks.list[0].id, '2');
  assert.equal(state.carParks.list[0].freeSpots, 0, 'an omitted protobuf scalar means the car park is full');
});

test('live state parser rejects malformed timestamps and out-of-bounds positions', async () => {
  const {parseLiveState} = await import('./live-stream.js');
  const deviceNow = Date.parse('2026-12-18T10:54:59.633Z');

  assert.throws(() => parseLiveState(encoder.encode('{"state":{"sentAt":"yesterday"}}'), deviceNow), /sentAt/i);
  assert.throws(
    () =>
      parseLiveState(
        liveMessage({
          vehicles: {
            startsAt: '2026-12-18T10:54:49Z',
            trustedUntil: '2026-12-18T10:55:49Z',
            vehicles: [{id: 'bus-1', line: '5', positions: [{longitude: 21.01, latitude: 42.4}]}]
          }
        }),
        deviceNow
      ),
    /longitude/i
  );
});

test('live state parser enforces repeated-field and scalar limits', async () => {
  const {parseLiveState} = await import('./live-stream.js');
  const deviceNow = Date.parse('2026-12-18T10:54:59.633Z');
  const tooManyVehicles = Array.from({length: 2001}, () => null);
  const tooManyCarParks = Array.from({length: 201}, () => null);
  const invalidVehicle = overrides => ({
    id: 'bus-1',
    line: '5',
    positions: [{longitude: 19.2, latitude: 42.4}],
    ...overrides
  });
  const vehiclePart = vehicles => ({
    startsAt: '2026-12-18T10:54:49Z',
    trustedUntil: '2026-12-18T10:55:49Z',
    vehicles
  });
  const carParkPart = carParks => ({trustedUntil: '2026-12-18T10:55:49Z', carParks});

  assert.throws(() => parseLiveState(liveMessage({vehicles: vehiclePart(tooManyVehicles)}), deviceNow), /2000/);
  assert.throws(() => parseLiveState(liveMessage({carParks: carParkPart(tooManyCarParks)}), deviceNow), /200/);
  assert.throws(
    () => parseLiveState(liveMessage({vehicles: vehiclePart([invalidVehicle({line: 'x'.repeat(33)})])}), deviceNow),
    /line/
  );
  assert.throws(
    () => parseLiveState(liveMessage({vehicles: vehiclePart([invalidVehicle({id: ''})])}), deviceNow),
    /id/
  );
  assert.throws(
    () => parseLiveState(liveMessage({vehicles: vehiclePart([invalidVehicle({positions: []})])}), deviceNow),
    /positions/
  );
  assert.throws(
    () =>
      parseLiveState(
        liveMessage({vehicles: vehiclePart([invalidVehicle({positions: Array.from({length: 63}, () => ({longitude: 19.2, latitude: 42.4}))})])}),
        deviceNow
      ),
    /positions/
  );
  assert.throws(
    () =>
      parseLiveState(
        liveMessage({vehicles: vehiclePart([invalidVehicle({positions: [{longitude: 19.2, latitude: 42.4, directionDegrees: 360}]})])}),
        deviceNow
      ),
    /directionDegrees/
  );
  assert.throws(
    () =>
      parseLiveState(
        liveMessage({vehicles: vehiclePart([invalidVehicle({positions: [{longitude: 19.2, latitude: 44.2}]})])}),
        deviceNow
      ),
    /latitude/
  );
  assert.throws(
    () => parseLiveState(liveMessage({carParks: carParkPart([{id: '0'}])}), deviceNow),
    /positive decimal ID/
  );
  assert.throws(
    () => parseLiveState(liveMessage({carParks: carParkPart([{id: '9223372036854775808'}])}), deviceNow),
    /positive decimal ID/
  );
  assert.throws(
    () => parseLiveState(liveMessage({carParks: carParkPart([{id: '01'}])}), deviceNow),
    /positive decimal ID/
  );
  assert.throws(
    () => parseLiveState(liveMessage({carParks: carParkPart([{id: '1', freeSpots: -1}])}), deviceNow),
    /freeSpots/
  );
  assert.throws(
    () => parseLiveState(liveMessage({carParks: carParkPart([{id: '1', freeSpots: 2147483648}])}), deviceNow),
    /freeSpots/
  );
  assert.throws(
    () => parseLiveState(liveMessage({carParks: carParkPart([{id: '1', name: 'x'.repeat(101)}])}), deviceNow),
    /name/
  );
  assert.throws(
    () =>
      parseLiveState(
        liveMessage({carParks: carParkPart([{id: '1', position: {longitude: 21.01, latitude: 42.4}}])}),
        deviceNow
      ),
    /longitude/
  );
});

test('live stream posts only the required content type and reports valid states', async () => {
  const {LiveStream} = await import('./live-stream.js');
  const scheduler = createScheduler();
  const controlledResponse = createControlledResponse();
  const requests = [];
  const states = [];
  const liveStream = new LiveStream({
    requestLiveStreamURL,
    fetchImpl: (url, options) => {
      requests.push({url, options});
      return Promise.resolve(controlledResponse.response);
    },
    schedule: scheduler.schedule,
    cancel: scheduler.cancel,
    now: () => Date.parse('2026-12-18T10:54:59.633Z'),
    onState: state => states.push(state)
  });

  liveStream.start();
  await flushStreamWork();
  assert.equal(requests[0].url, configuredLiveStreamURL);
  assert.equal(requests[0].options.method, 'POST');
  assert.deepEqual(requests[0].options.headers, {'Content-Type': 'application/connect+json'});
  assert.deepEqual([...requests[0].options.body], [0, 0, 0, 0, 2, 0x7b, 0x7d]);
  controlledResponse.streamController.enqueue(encodeFrame(liveMessage()));
  await flushStreamWork();
  assert.equal(states.length, 1);
  assert.equal(scheduler.delays().includes(90000), true);

  liveStream.stop();
  assert.equal(requests[0].options.signal.aborted, true);
  assert.deepEqual(scheduler.delays(), []);
});

test('live stream reports and ignores invalid messages without replacing the last state', async () => {
  const {LiveStream} = await import('./live-stream.js');
  const scheduler = createScheduler();
  const controlledResponse = createControlledResponse();
  const states = [];
  const errors = [];
  const originalConsoleError = console.error;
  console.error = (...values) => errors.push(values);
  const liveStream = new LiveStream({
    requestLiveStreamURL,
    fetchImpl: () => Promise.resolve(controlledResponse.response),
    schedule: scheduler.schedule,
    cancel: scheduler.cancel,
    now: () => Date.parse('2026-12-18T10:54:59.633Z'),
    onState: state => states.push(state)
  });

  try {
    liveStream.start();
    controlledResponse.streamController.enqueue(encodeFrame(liveMessage()));
    await flushStreamWork();
    const previousState = states[0];
    assert.ok(previousState);
    controlledResponse.streamController.enqueue(encodeFrame('not JSON'));
    await flushStreamWork();
    assert.equal(errors.length, 1);
    assert.equal(states.length, 1);
    assert.strictEqual(states[0], previousState);
  } finally {
    liveStream.stop();
    console.error = originalConsoleError;
  }
});

test('live stream reconnects one second after the server ends the stream', async () => {
  const {LiveStream} = await import('./live-stream.js');
  const scheduler = createScheduler();
  const responses = [createControlledResponse(), createControlledResponse()];
  let requestCount = 0;
  const liveStream = new LiveStream({
    requestLiveStreamURL,
    fetchImpl: () => Promise.resolve(responses[requestCount++].response),
    schedule: scheduler.schedule,
    cancel: scheduler.cancel,
    now: () => Date.parse('2026-12-18T10:54:59.633Z'),
    onState: () => {}
  });

  liveStream.start();
  responses[0].streamController.enqueue(encodeFrame('{}', 0x02));
  await flushStreamWork();
  assert.deepEqual(scheduler.delays(), [1000]);
  scheduler.run(1000);
  await flushStreamWork();
  assert.equal(requestCount, 2);

  liveStream.stop();
});

test('live stream reconnects after 90 seconds without a message and stops cleanly', async () => {
  const {LiveStream} = await import('./live-stream.js');
  const scheduler = createScheduler();
  const responses = [createControlledResponse(), createControlledResponse()];
  let requestOptions;
  let requestCount = 0;
  const liveStream = new LiveStream({
    requestLiveStreamURL,
    fetchImpl: (_url, options) => {
      const response = responses[requestCount++];
      requestOptions = options;
      options.signal.addEventListener(
        'abort',
        () => response.streamController.error(new DOMException('The stream was aborted', 'AbortError')),
        {once: true}
      );
      return Promise.resolve(response.response);
    },
    schedule: scheduler.schedule,
    cancel: scheduler.cancel,
    now: () => Date.parse('2026-12-18T10:54:59.633Z'),
    onState: () => {}
  });

  liveStream.start();
  await flushStreamWork();
  scheduler.run(90000);
  await flushStreamWork();
  assert.equal(requestOptions.signal.aborted, true);
  assert.deepEqual(scheduler.delays(), [1000]);
  scheduler.run(1000);
  await flushStreamWork();
  assert.equal(requestCount, 2);
  liveStream.stop();
  assert.deepEqual(scheduler.delays(), []);
});

test('live stream retries a failed request and cancels retries when stopped', async () => {
  const {LiveStream} = await import('./live-stream.js');
  const scheduler = createScheduler();
  let requestCount = 0;
  const errors = [];
  const originalConsoleError = console.error;
  console.error = (...values) => errors.push(values);
  const liveStream = new LiveStream({
    requestLiveStreamURL,
    fetchImpl: () => {
      requestCount += 1;
      return Promise.reject(new Error('offline'));
    },
    schedule: scheduler.schedule,
    cancel: scheduler.cancel,
    now: () => Date.now(),
    onState: () => {}
  });

  try {
    liveStream.start();
    await flushStreamWork();
    assert.equal(requestCount, 1);
    assert.equal(errors.length, 1);
    assert.deepEqual(scheduler.delays(), [1000]);
    liveStream.stop();
    assert.deepEqual(scheduler.delays(), []);
  } finally {
    liveStream.stop();
    console.error = originalConsoleError;
  }
});

test('live stream asks for its URL again after a failure and stops when the host has no stream', async () => {
  const {LiveStream} = await import('./live-stream.js');
  const scheduler = createScheduler();
  const requestedURLs = [];
  const urlAnswers = [
    () => Promise.reject(new Error('config.json is unavailable')),
    () => Promise.resolve(configuredLiveStreamURL),
    () => Promise.resolve(null)
  ];
  const originalConsoleError = console.error;
  console.error = () => {};
  const liveStream = new LiveStream({
    requestLiveStreamURL: () => urlAnswers.shift()(),
    fetchImpl: url => {
      requestedURLs.push(url);
      return Promise.reject(new Error('offline'));
    },
    schedule: scheduler.schedule,
    cancel: scheduler.cancel
  });

  try {
    liveStream.start();
    await flushStreamWork();
    assert.deepEqual(requestedURLs, []);

    scheduler.run(1000);
    await flushStreamWork();
    assert.deepEqual(requestedURLs, [configuredLiveStreamURL]);

    scheduler.run(2000);
    await flushStreamWork();
    assert.deepEqual(requestedURLs, [configuredLiveStreamURL]);
    assert.deepEqual(scheduler.delays(), []);
  } finally {
    liveStream.stop();
    console.error = originalConsoleError;
  }
});

test('live stream increases reconnect delays to a cap and resets after a state', async () => {
  const {LiveStream} = await import('./live-stream.js');
  const scheduler = createScheduler();
  const expectedReconnectDelays = [1000, 2000, 4000, 8000, 16000, 30000, 30000];
  const expectedRequestCount = expectedReconnectDelays.length + 1;
  const states = [];
  const originalConsoleError = console.error;
  console.error = () => {};
  let requestCount = 0;
  const liveStream = new LiveStream({
    requestLiveStreamURL,
    fetchImpl: () => {
      requestCount += 1;
      if (requestCount < expectedRequestCount) return Promise.reject(new Error('offline'));
      const controlledResponse = createControlledResponse();
      controlledResponse.streamController.enqueue(encodeFrame(liveMessage()));
      controlledResponse.streamController.close();
      return Promise.resolve(controlledResponse.response);
    },
    schedule: scheduler.schedule,
    cancel: scheduler.cancel,
    now: () => Date.parse('2026-12-18T10:54:59.633Z'),
    onState: state => states.push(state)
  });

  try {
    liveStream.start();
    await flushStreamWork();
    for (const delayMilliseconds of expectedReconnectDelays) {
      assert.deepEqual(scheduler.delays(), [delayMilliseconds]);
      scheduler.run(delayMilliseconds);
      await flushStreamWork();
    }

    assert.equal(requestCount, expectedRequestCount);
    assert.equal(states.length, 1);
    assert.deepEqual(scheduler.delays(), [1000]);
  } finally {
    liveStream.stop();
    console.error = originalConsoleError;
  }
});

test('live stream defaults preserve browser global receivers', async () => {
  const {LiveStream} = await import('./live-stream.js');
  const controlledResponse = createControlledResponse();
  const globalCalls = [];
  const unhandledErrors = [];
  const originalFetch = globalThis.fetch;
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const captureUnhandledError = error => unhandledErrors.push(error);
  globalThis.fetch = function () {
    globalCalls.push('fetch');
    assert.strictEqual(this, globalThis);
    return Promise.resolve(controlledResponse.response);
  };
  globalThis.setTimeout = function () {
    globalCalls.push('setTimeout');
    assert.strictEqual(this, globalThis);
    return 'timer';
  };
  globalThis.clearTimeout = function (timerId) {
    globalCalls.push('clearTimeout');
    assert.strictEqual(this, globalThis);
    assert.equal(timerId, 'timer');
  };
  process.on('unhandledRejection', captureUnhandledError);

  const liveStream = new LiveStream({requestLiveStreamURL});
  try {
    assert.doesNotThrow(() => liveStream.start());
    await flushStreamWork();
    liveStream.stop();
    await flushStreamWork();

    assert.equal(unhandledErrors.length, 0, unhandledErrors.map(error => error.message).join('\n'));
    assert.deepEqual(globalCalls, ['setTimeout', 'fetch', 'clearTimeout']);
  } finally {
    liveStream.stop();
    process.off('unhandledRejection', captureUnhandledError);
    globalThis.fetch = originalFetch;
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});