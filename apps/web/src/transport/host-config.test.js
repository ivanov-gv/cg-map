import test from 'node:test';
import assert from 'node:assert/strict';
import {HostConfig} from './host-config.js';

const liveStreamPath = '/cgmap.live.v1.LiveService/Watch';
const firstLiveStreamURL = `https://first.example.com${liveStreamPath}`;
const secondLiveStreamURL = `https://second.example.com${liveStreamPath}`;

const answer = config => () => Promise.resolve(Response.json(config));
const answerStatus = status => () => Promise.resolve(new Response('', {status}));
const connectionLost = () => Promise.reject(new TypeError('Failed to fetch'));

function createStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key)
  };
}

// Each page start gets its own HostConfig; the storage outlives them, as in a browser.
function createHostConfig(answers, storage = () => createStorage()) {
  const remainingAnswers = [...answers];
  return new HostConfig({fetchImpl: () => remainingAnswers.shift()(), storage});
}

const streamSignal = () => new AbortController().signal;

function hangUntilAborted(_url, {signal}) {
  return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
}

async function createHostConfigWithRememberedDomain(options) {
  const storage = createStorage();
  await createHostConfig([answer({api: 'mock', backendDomain: 'first.example.com'})], () => storage).load();
  return new HostConfig({storage: () => storage, ...options});
}

test.beforeEach(context => context.mock.method(console, 'warn', () => {}));

test('a config that failed at startup is requested again until the host answers', async () => {
  const hostConfig = createHostConfig([connectionLost, answerStatus(404), answer({api: 'mock', backendDomain: 'first.example.com'})]);

  assert.deepEqual(await hostConfig.load(), {config: null, serverErrorStatus: null});
  assert.equal(hostConfig.isWithoutLiveStream, false);
  await assert.rejects(hostConfig.requestLiveStreamURL(streamSignal()), /no backend domain is remembered/);
  assert.equal(await hostConfig.requestLiveStreamURL(streamSignal()), firstLiveStreamURL);
  // No answers are left, so another request would throw.
  assert.equal(await hostConfig.requestLiveStreamURL(streamSignal()), firstLiveStreamURL);
});

test('a host without a live stream is not asked again', async () => {
  const hostConfig = createHostConfig([answer({api: 'mock'})]);

  await hostConfig.load();
  assert.equal(hostConfig.isWithoutLiveStream, true);
  assert.equal(await hostConfig.requestLiveStreamURL(streamSignal()), null);
});

test('the last confirmed domain is used only until the host answers with its current one', async () => {
  const storage = createStorage();
  await createHostConfig([answer({api: 'mock', backendDomain: 'first.example.com'})], () => storage).load();

  const nextStart = createHostConfig(
    [connectionLost, connectionLost, answer({api: 'mock', backendDomain: 'second.example.com'})],
    () => storage
  );
  await nextStart.load();
  assert.equal(await nextStart.requestLiveStreamURL(streamSignal()), firstLiveStreamURL);
  assert.equal(await nextStart.requestLiveStreamURL(streamSignal()), secondLiveStreamURL);

  await createHostConfig([answer({api: 'mock'})], () => storage).load();
  const startAfterRetirement = createHostConfig([connectionLost], () => storage);
  await assert.rejects(startAfterRetirement.requestLiveStreamURL(streamSignal()), /no backend domain is remembered/);
});

test('the remembered domain is used however the config request fails', async () => {
  const captivePortalPage = () => Promise.resolve(new Response('<html>'));
  for (const failure of [connectionLost, answerStatus(404), answerStatus(403), answerStatus(503), captivePortalPage]) {
    const hostConfig = await createHostConfigWithRememberedDomain({fetchImpl: failure});
    assert.equal(await hostConfig.requestLiveStreamURL(streamSignal()), firstLiveStreamURL);
  }
});

test('a hanging config request gives way to the remembered domain and leaves the stream signal usable', async () => {
  const timeout = new AbortController();
  const hostConfig = await createHostConfigWithRememberedDomain({
    fetchImpl: hangUntilAborted,
    createTimeoutSignal: () => timeout.signal
  });
  const signal = streamSignal();

  const requestedURL = hostConfig.requestLiveStreamURL(signal);
  timeout.abort();
  assert.equal(await requestedURL, firstLiveStreamURL);
  assert.equal(signal.aborted, false);
});

test('stopping the stream ends a config request without a warning', async context => {
  const hostConfig = await createHostConfigWithRememberedDomain({fetchImpl: hangUntilAborted});
  const warning = context.mock.method(console, 'warn', () => {});
  const stream = new AbortController();

  const requestedURL = hostConfig.requestLiveStreamURL(stream.signal);
  stream.abort();
  await assert.rejects(requestedURL, {name: 'AbortError'});
  assert.equal(warning.mock.callCount(), 0);
});

test('blocked site data does not stop the live stream', async () => {
  const blockedStorage = () => {
    throw new DOMException('Access is denied', 'SecurityError');
  };
  const hostConfig = createHostConfig([answer({api: 'mock', backendDomain: 'first.example.com'})], blockedStorage);

  await hostConfig.load();
  assert.equal(await hostConfig.requestLiveStreamURL(streamSignal()), firstLiveStreamURL);
});

test('a server error is reported; other HTTP errors and invalid content throw', async () => {
  assert.deepEqual(await createHostConfig([answerStatus(502)]).load(), {config: null, serverErrorStatus: 502});
  await assert.rejects(createHostConfig([answerStatus(403)]).load(), /HTTP 403/);
  await assert.rejects(createHostConfig([() => Promise.resolve(new Response('<html>'))]).load(), /Invalid config.json/);
});
