import test from 'node:test';
import assert from 'node:assert/strict';
import {projectCanonicalTileLayers} from '../tools/canonical-tile-layers.mjs';
import {canonicalDocuments} from './fixtures/canonical-documents.mjs';

test('canonical railway tile projection preserves source bridge tags', () => {
  const documents = canonicalDocuments();
  const sourceRailway = documents.get('railways.geojson').features[0];
  Object.assign(sourceRailway.properties, {
    bridge: 'viaduct',
    tunnel: 'no',
    layer: '1'
  });

  const railways = projectCanonicalTileLayers(documents).get('railways');
  const projectedRailway = railways.features.find(
    feature => feature.properties.entityId === 'way/10001'
  );

  assert.deepEqual(projectedRailway.properties, {
    entityId: 'way/10001',
    kind: 'rail',
    name: 'Railway',
    ref: 'R-1',
    bridge: 'viaduct',
    tunnel: 'no',
    layer: '1'
  });
});