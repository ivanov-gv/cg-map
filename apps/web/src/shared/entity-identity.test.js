import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createCanonicalEntityResolver, parseVisibilityConfig} from '@ivanov-gv/map-core';
import {pinnedDataRoot} from '../../tests/pinned-data.mjs';

const readContract = name => JSON.parse(readFileSync(new URL(import.meta.resolve(`@ivanov-gv/map-contracts/${name}`))));
const catalog = JSON.parse(readFileSync(`${pinnedDataRoot}/artifacts/map-catalog.json`));
const policy = JSON.parse(readFileSync(`${pinnedDataRoot}/sources/place-visibility-policy.json`));
const resolver = createCanonicalEntityResolver(catalog, parseVisibilityConfig(readContract('place-visibility.json'), policy));

test('the canonical resolver keeps the real pinned POI identity and facts', () => {
  const museum = resolver.resolve('node/12222399801');
  assert.equal(museum.entityId, 'node/12222399801');
  assert.equal(museum.facts.name, 'Prirodnjački Muzej Crne Gore');
  assert.deepEqual(museum.iconPoint, [19.2623706, 42.4340432]);
});
