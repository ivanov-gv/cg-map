import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {pinnedContractsRoot} from '../../../tests/pinned-contracts.mjs';
import {createBehaviorContext} from './layer-behaviors.js';
import {rulesForBundleVersion} from './layer-rules.js';
import {surfaceEditProblem} from './surface-edits.js';

const surfaceFile = 'surface.geojson';
const contracts = JSON.parse(readFileSync(path.join(pinnedContractsRoot, 'editor-layers.json'), 'utf8'));
const editingRules = rulesForBundleVersion(contracts, 5);
const areaGeometry = {
  type: 'Polygon',
  coordinates: [[[19.25, 42.44], [19.251, 42.44], [19.251, 42.441], [19.25, 42.44]]]
};
const lineGeometry = {type: 'LineString', coordinates: [[19.25, 42.44], [19.251, 42.441]]};

function surfaceFeature(entityId, kind, geometry, properties = {}) {
  return {
    type: 'Feature',
    properties: {entityId, kind, ...properties},
    geometry
  };
}

function entryOf(feature) {
  return {key: feature.properties.entityId, feature};
}

function contextOf(surface, rules = editingRules) {
  return createBehaviorContext({
    rules,
    bundleVersion: 5,
    levels: new Set(),
    entriesOf: filename => (filename === surfaceFile ? surface : [])
  });
}

test('surface validation follows version 5 geometry and river link contract rules', () => {
  const canalLine = surfaceFeature('way/2', 'canal', lineGeometry);
  const streamArea = surfaceFeature('way/1', 'stream', areaGeometry, {riverEntityId: 'way/2'});
  const defaultContext = contextOf([entryOf(canalLine)]);
  assert.equal(surfaceEditProblem({feature: streamArea}, defaultContext), null);

  const streamWithoutAreaRules = structuredClone(editingRules);
  streamWithoutAreaRules.layers[surfaceFile].geometriesForKinds.stream.area = [];
  assert.match(
    surfaceEditProblem({feature: streamArea}, contextOf([entryOf(canalLine)], streamWithoutAreaRules)),
    /stream needs a line/
  );

  const lineLinkRules = structuredClone(editingRules);
  lineLinkRules.layers[surfaceFile].properties.riverEntityId.allowedGeometryRole = 'line';
  const streamLine = surfaceFeature('way/3', 'stream', lineGeometry, {riverEntityId: 'way/2'});
  assert.equal(surfaceEditProblem({feature: streamLine}, contextOf([entryOf(canalLine)], lineLinkRules)), null);
  assert.match(
    surfaceEditProblem({feature: streamArea}, contextOf([entryOf(canalLine)], lineLinkRules)),
    /river link belongs on a line/
  );

  const withoutCanalReferences = structuredClone(editingRules);
  withoutCanalReferences.layers[surfaceFile].properties.riverEntityId.referenceKinds.line = ['river', 'stream'];
  assert.match(
    surfaceEditProblem({feature: streamArea}, contextOf([entryOf(canalLine)], withoutCanalReferences)),
    /river link must name a waterway in this file/
  );
});