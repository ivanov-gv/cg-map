import test from 'node:test';
import assert from 'node:assert/strict';
import {
  focusFor,
  loadCatalog,
  loadLocateView,
  locate,
  mapAssets,
  stopsView,
  transitView,
  visibilityConfig,
  visibilityPolicy
} from './map-data.js';

const baseURL = 'https://kompas.example/app/';
const archive = {
  file: 'montenegro-0123456789abcdef.pmtiles',
  bytes: 42,
  sha256: 'a'.repeat(64)
};

test('named data views load the pinned documents and resolve the archive beneath the app base', async () => {
  const views = new Map([
    ['map-catalog.json', {entities: []}],
    ['locate-view.json', {version: 1, entities: {
      'place/1': {point: [19, 42]},
      'street/1': {point: [19.1, 42.1], bounds: [[19, 42], [19.2, 42.2]]}
    }}],
    ['map.json', {archive}],
    ['place-visibility.json', {version: 1}],
    ['place-visibility-policy.json', {version: 1}],
    ['transit-routes.json', {version: 2}],
    ['transport-stops.geojson', {type: 'FeatureCollection', features: []}]
  ]);
  const requestedFiles = [];
  const request = async url => {
    const filename = new URL(url).pathname.split('/').at(-1);
    requestedFiles.push(filename);
    return {ok: true, json: async () => views.get(filename)};
  };
  const options = {baseURL, request};

  assert.deepEqual(await loadCatalog(options), {entities: []});
  assert.deepEqual(await loadLocateView(options), views.get('locate-view.json'));
  assert.deepEqual(locate('place/1'), {point: [19, 42]});
  assert.equal(locate('missing'), null);
  assert.deepEqual(focusFor('place/1'), {center: [19, 42], zoom: 17});
  assert.deepEqual(focusFor('street/1'), {bounds: [[19, 42], [19.2, 42.2]], padding: 48, maxZoom: 17});
  assert.equal(focusFor('missing'), null);
  assert.deepEqual(await visibilityConfig(options), {version: 1});
  assert.deepEqual(await visibilityPolicy(options), {version: 1});
  assert.deepEqual(await mapAssets(options), {
    archive,
    archiveURL: `${baseURL}data/${archive.file}`
  });
  assert.deepEqual(await stopsView(options), {
    type: 'FeatureCollection',
    features: []
  });
  assert.deepEqual(await transitView(options), {
    routes: {version: 2},
    stops: {type: 'FeatureCollection', features: []}
  });
  assert.deepEqual(requestedFiles, [
    'map-catalog.json',
    'locate-view.json',
    'place-visibility.json',
    'place-visibility-policy.json',
    'map.json',
    'transport-stops.geojson',
    'transit-routes.json',
    'transport-stops.geojson'
  ]);
});

test('data views keep HTTP and malformed archive failures visible', async () => {
  const unavailableRequest = async () => ({ok: false, status: 503});
  await assert.rejects(loadCatalog({request: unavailableRequest}), /Map catalog: HTTP 503/);
  await assert.rejects(loadLocateView({request: unavailableRequest}), /Locate view: HTTP 503/);
  await assert.rejects(transitView({request: unavailableRequest}), /Bus route data could not load/);

  const invalidArchiveRequest = async () => ({ok: true, json: async () => ({archive: {file: '../outside'}})});
  await assert.rejects(mapAssets({request: invalidArchiveRequest}), /Map metadata is incomplete/);
});
