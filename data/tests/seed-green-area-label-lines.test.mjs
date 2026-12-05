import assert from 'node:assert/strict';
import test from 'node:test';

import {createGreenAreaLabelLineSeed} from '../tools/seed-green-area-label-lines.mjs';

test('label seed derives lines from canonical green and protected-area owners', () => {
  const greenAreasCollection = {
    features: [{
      properties: {entityId: 'way/1', kind: 'park', name: 'Test Park'},
      geometry: {
        type: 'Polygon',
        coordinates: [[
          [19.2, 42.4], [19.24, 42.4], [19.24, 42.42],
          [19.2, 42.42], [19.2, 42.4]
        ]]
      }
    }, {
      properties: {entityId: 'way/2', kind: 'protected-area', name: 'Test Park'},
      geometry: {
        type: 'Polygon',
        coordinates: [[
          [19.2, 42.4], [19.24, 42.4], [19.24, 42.42],
          [19.2, 42.42], [19.2, 42.4]
        ]]
      }
    }, {
      properties: {entityId: 'way/3', kind: 'protected-area', name: 'Test Reserve'},
      geometry: {
        type: 'Polygon',
        coordinates: [[
          [19.2, 42.4], [19.24, 42.4], [19.24, 42.42],
          [19.2, 42.42], [19.2, 42.4]
        ]]
      }
    }]
  };

  const seed = createGreenAreaLabelLineSeed({
    greenAreasCollection,
    greenKinds: ['park'],
    stageDocumentHash: 'a'.repeat(64)
  });

  assert.deepEqual(
    seed.ownerPlacements.map(placement => placement.entityId),
    ['way/1', 'way/3']
  );
  assert.equal(seed.ownerPlacements[0].labelLine.length, 2);
  assert.deepEqual(seed.derivedFrom, {
    rule: 'greenAreaLabelLines from data/tools/green-area-labels.mjs',
    greenKinds: ['park'],
    stageDocument: {
      file: 'green-areas.geojson',
      sha256: 'a'.repeat(64)
    }
  });
});

test('label seed refuses duplicate canonical owners with one identity', () => {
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
      greenAreasCollection: {features: [ownerFeature, ownerFeature]},
      greenKinds: ['park'],
      stageDocumentHash: 'b'.repeat(64)
    }),
    /multiple canonical owners share one identity/
  );
});

test('label seed clips a canonical long-axis line to its owner geometry', () => {
  const greenAreasCollection = {
    features: [{
      properties: {entityId: 'way/1', kind: 'park', name: 'Concave Park'},
      geometry: {
        type: 'Polygon',
        coordinates: [[
          [0, 0], [6, 0], [6, 4], [4, 4], [4, 1],
          [2, 1], [2, 4], [0, 4], [0, 0]
        ]]
      }
    }]
  };

  const seed = createGreenAreaLabelLineSeed({
    greenAreasCollection,
    greenKinds: ['park'],
    stageDocumentHash: 'd'.repeat(64)
  });

  const labelLine = seed.ownerPlacements[0].labelLine;
  assert.equal(labelLine[0][1], 2);
  assert.equal(labelLine[1][1], 2);
  const lineStaysInLeftArm = labelLine[0][0] >= 0 && labelLine[1][0] <= 2;
  const lineStaysInRightArm = labelLine[0][0] >= 4 - 1e-9 && labelLine[1][0] <= 6;
  assert.ok(lineStaysInLeftArm || lineStaysInRightArm);
});

test('label seed rejects a named owner that has no usable long axis', () => {
  const greenAreasCollection = {
    features: [{
      properties: {entityId: 'way/1', kind: 'park', name: 'Degenerate Park'},
      geometry: {
        type: 'Polygon',
        coordinates: [[[19.2, 42.4], [19.2, 42.4], [19.2, 42.4]]]
      }
    }]
  };

  assert.throws(
    () => createGreenAreaLabelLineSeed({
      greenAreasCollection,
      greenKinds: ['park'],
      stageDocumentHash: 'c'.repeat(64)
    }),
    /no long-axis line lies inside its canonical owner/
  );
});