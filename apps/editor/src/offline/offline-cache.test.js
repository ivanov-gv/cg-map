import test from 'node:test';
import assert from 'node:assert/strict';
import {byteRangeResponse, cacheNamesOf, obsoleteCacheNamesOf, parseByteRange} from './offline-cache.js';

test('byte ranges follow HTTP, and an unsatisfiable one is refused', () => {
  assert.deepEqual(parseByteRange('bytes=0-3', 10), [0, 3]);
  assert.deepEqual(parseByteRange('bytes=4-', 10), [4, 9]);
  assert.deepEqual(parseByteRange('bytes=8-100', 10), [8, 9]);
  assert.deepEqual(parseByteRange('bytes=-3', 10), [7, 9]);
  assert.deepEqual(parseByteRange('bytes=-100', 10), [0, 9]);
  assert.equal(parseByteRange('bytes=10-', 10), null);
  assert.equal(parseByteRange('bytes=-0', 10), null);
  assert.equal(parseByteRange('bytes=-', 10), null);
  assert.equal(parseByteRange('items=0-1', 10), null);
});

test('a tile read returns only its bytes from the stored archive', async () => {
  const stored = () => new Response(new Blob(['0123456789'], {type: 'application/octet-stream'}));
  const partial = await byteRangeResponse(stored(), 'bytes=2-4');
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('Content-Range'), 'bytes 2-4/10');
  assert.equal(partial.headers.get('Content-Length'), '3');
  assert.equal(await partial.text(), '234');
  const whole = await byteRangeResponse(stored(), null);
  assert.equal(whole.status, 200);
  assert.equal(await whole.text(), '0123456789');
  const refused = await byteRangeResponse(stored(), 'bytes=50-');
  assert.equal(refused.status, 416);
  assert.equal(refused.headers.get('Content-Range'), 'bytes */10');
});

test('the shell cache belongs to a release and the map cache to its bytes', () => {
  assert.deepEqual(cacheNamesOf('release-two', {sha256: 'map-hash'}), {
    shell: 'editor-shell-release-two',
    archive: 'editor-archive-map-hash'
  });
});

test('cleanup keeps the current caches and leaves another app alone', () => {
  const names = [
    'editor-shell-release-one',
    'editor-archive-map-one',
    'editor-shell-release-two',
    'editor-archive-map-two',
    'other-app-cache',
    ''
  ];
  assert.deepEqual(obsoleteCacheNamesOf(names, 'release-two', {sha256: 'map-two'}), [
    'editor-shell-release-one',
    'editor-archive-map-one'
  ]);
});
