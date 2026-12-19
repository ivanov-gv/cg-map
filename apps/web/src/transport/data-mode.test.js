import test from 'node:test';
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import {basemapURL, dataEndpoints, resolveDataMode, resolveLiveStreamURL} from './data-mode.js';

const configuredBackendDomain = 'live.example.com';

test('the host config chooses the data mode and ?api= overrides it', () => {
  assert.equal(resolveDataMode('', {api: 'server'}), 'server');
  assert.equal(resolveDataMode('', {api: 'mock'}), 'mock');
  assert.equal(resolveDataMode('?api=mock', {api: 'server'}), 'mock');
  assert.equal(resolveDataMode('?x=1&api=server', {api: 'mock'}), 'server');
  assert.equal(resolveDataMode('', null), 'mock');
  assert.throws(() => resolveDataMode('?api=live', {api: 'server'}), /Unknown data mode/);
  assert.throws(() => resolveDataMode('', {api: 'live'}), /Invalid config.json/);
  assert.throws(() => resolveDataMode('', {}), /Invalid config.json/);
});

test('the host config builds the live stream URL from its backend domain', () => {
  assert.equal(
    resolveLiveStreamURL({backendDomain: configuredBackendDomain}),
    'https://live.example.com/cgmap.live.v1.LiveService/Watch'
  );
});

test('an uppercase backend domain resolves to a lowercase URL', () => {
  assert.equal(
    resolveLiveStreamURL({backendDomain: 'API.example.com'}),
    'https://api.example.com/cgmap.live.v1.LiveService/Watch'
  );
});

test('a trailing-dot backend domain remains in the live stream URL', () => {
  assert.equal(
    resolveLiveStreamURL({backendDomain: 'live.example.com.'}),
    'https://live.example.com./cgmap.live.v1.LiveService/Watch'
  );
});

test('a missing host config disables the live stream', () => {
  assert.equal(resolveLiveStreamURL(null), null);
});

test('a missing backend domain disables the live stream', () => {
  assert.equal(resolveLiveStreamURL({}), null);
});

test('a null backend domain disables the live stream', () => {
  assert.equal(resolveLiveStreamURL({backendDomain: null}), null);
});

test('a backend domain with a scheme disables the live stream', () => {
  assert.equal(resolveLiveStreamURL({backendDomain: 'https://x'}), null);
});

test('a backend domain with a path disables the live stream', () => {
  assert.equal(resolveLiveStreamURL({backendDomain: 'x/y'}), null);
});

test('a backend domain with a port disables the live stream', () => {
  assert.equal(resolveLiveStreamURL({backendDomain: 'x:8443'}), null);
});

test('a backend domain with whitespace disables the live stream', () => {
  assert.equal(resolveLiveStreamURL({backendDomain: 'x y'}), null);
});

test('server mode uses a relative API URL; mock mode reads the archive directly', () => {
  const server = dataEndpoints('server', 'https://maps.example.com/cg-map/');
  assert.deepEqual(server, {layers: 'https://maps.example.com/cg-map/api/v1/layers'});
  assert.deepEqual(dataEndpoints('mock', 'https://ivanov-gv.github.io/cg-map/'), {
    layers: null
  });
  const archive = 'https://maps.example.com/data/montenegro-0123456789abcdef.pmtiles';
  assert.equal(basemapURL(server, archive, false), server.layers);
  assert.equal(
    basemapURL(server, archive, true),
    'pmtiles://' + archive,
    'a verified offline download is used even with the server'
  );
  assert.equal(basemapURL(dataEndpoints('mock', 'https://x/'), archive, false), 'pmtiles://' + archive);
});

test('the static artifact config selects mock data', () => {
  assert.deepEqual(JSON.parse(fileSystem.readFileSync(new URL('../../public/config.json', import.meta.url))), {
    api: 'mock',
    backendDomain: 'api-staging-cg-map-vzfi.encr.app'
  });
});
