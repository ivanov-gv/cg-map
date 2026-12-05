import assert from 'node:assert/strict';
import test from 'node:test';

import {createGreenAreaLabelLineSeed} from '../tools/seed-green-area-label-lines.mjs';

test('label seed keeps the line with its named green-area source identity', () => {
  const landCollection = {
    features: [{
      properties: {entityId: 'way/1', kind: 'park', name: 'Test Park'},
      geometry: {
        type: 'Polygon',
        coordinates: [[
          [19.2, 42.4], [19.24, 42.4], [19.24, 42.42],
          [19.2, 42.42], [19.2, 42.4]
        ]]
      }
    }]
  };
  const protectedAreasCollection = {
    features: [{
      properties: {entityId: 'way/2', name: 'Test Park'},
      geometry: landCollection.features[0].geometry
    }]
  };

  const seed = createGreenAreaLabelLineSeed({
    landCollection,
    protectedAreasCollection,
    greenKinds: ['park'],
    sourceHashes: [
      ['land.geojson', 'land-hash'],
      ['protected-areas.geojson', 'protected-hash']
    ]
  });

  assert.deepEqual(seed.ownerPlacements.map(placement => placement.entityId), ['way/1']);
  assert.equal(seed.ownerPlacements[0].labelLine.length, 2);
  assert.deepEqual(seed.derivedFrom.sourceHashes, {
    'land.geojson': 'land-hash',
    'protected-areas.geojson': 'protected-hash'
  });
});

test('label seed refuses multiple part-lines for one owner identity', () => {
  const ownerFeature = {
    properties: {entityId: 'way/1', kind: 'park', name: 'Test Park'},
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [19.2, 42.4], [19.24, 42.4], [19.24, 42.42],
        [19.2, 42.42], [19.2, 42.4]
      ]]
    }
  };

  assert.throws(
    () => createGreenAreaLabelLineSeed({
      landCollection: {features: [ownerFeature, ownerFeature]},
      protectedAreasCollection: {features: []},
      greenKinds: ['park'],
      sourceHashes: [['land.geojson', 'land-hash']]
    }),
    /multiple label lines for one owner identity/
  );
});