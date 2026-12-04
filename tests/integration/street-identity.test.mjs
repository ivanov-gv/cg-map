import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  canonicalFilenamesV6,
  createChangeset,
  createPendingBundle,
  emptyCanonicalCollection,
  fingerprint,
  pendingSourcesDirectory,
  readPendingSource,
  snapshotSourceBytes,
  sha256,
  validatePendingBundle,
  applyPendingChangeset,
  replayPendingCorrections,
  contractsDirectory,
  stagedSourcePath
} from './pending-bundle-fixtures.mjs';

/** Shared test village settlement used by multiple tests. */
const testVillage = {
  type: 'Feature',
  geometry: {type: 'Point', coordinates: [19.26, 42.44]},
  properties: {
    entityId: 'node/123',
    entityVersion: `sha256:${sha256('settlement-123')}`,
    sourceMemberships: [],
    kind: 'settlement',
    name: 'Test Village',
    place: 'village'
  }
};

/** Builds a settlement FeatureCollection. */
function buildSettlement(feature) {
  return {type: 'FeatureCollection', entitySchemaVersion: 2, features: [feature]};
}

/** Builds a building FeatureCollection. */
function buildBuilding(feature) {
  return {type: 'FeatureCollection', entitySchemaVersion: 2, features: [feature]};
}

/** Creates a street feature with given id and name. */
function makeStreet(entityId, name, settlementEntityId) {
  return {
    type: 'Feature',
    geometry: null,
    properties: {
      entityId,
      entityVersion: `sha256:${sha256(entityId)}`,
      sourceMemberships: [],
      kind: 'street',
      name,
      ...(settlementEntityId ? {settlementEntityId} : {})
    }
  };
}

/** Creates a building feature bound to a street entity. */
function makeBuilding(entityId, streetEntityId) {
  return {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [19.261, 42.441],
        [19.262, 42.441],
        [19.262, 42.442],
        [19.261, 42.442],
        [19.261, 42.441]
      ]]
    },
    properties: {
      entityId,
      entityVersion: `sha256:${sha256(entityId)}`,
      sourceMemberships: [],
      kind: 'building',
      building: 'house',
      'addr:streetEntityId': streetEntityId
    }
  };
}

/**
 * Builds a complete v6 pending source set with the given roads.
 * Includes minimal valid transit (1 stop, 1 line) so the 13-document bundle passes schema.
 */
function buildPendingSources(roads) {
  const sources = Object.fromEntries(
    canonicalFilenamesV6.map(filename => [filename, emptyCanonicalCollection()])
  );
  sources['surface.geojson'] = {
    ...emptyCanonicalCollection(),
    coverageExtent: [19.26, 42.44, 19.27, 42.45],
    features: [{
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [[
          [19.26, 42.44],
          [19.27, 42.44],
          [19.27, 42.45],
          [19.26, 42.45],
          [19.26, 42.44]
        ]]
      },
      properties: {
        entityId: 'local:66666666-6666-4666-8666-666666666666',
        entityVersion: `sha256:${sha256('surface-fixture')}`,
        sourceMemberships: [],
        kind: 'land'
      }
    }]
  };
  sources['roads.geojson'] = roads;
  sources['transport-stops.geojson'] = {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [{
      type: 'Feature',
      geometry: {type: 'Point', coordinates: [19.26, 42.44]},
      properties: {
        entityId: 'epodgorica:test-stop',
        entityVersion: `sha256:${sha256('test-stop')}`,
        sourceMemberships: [{sourceEntityId: 'epodgorica:test-stop', sourceEntityVersion: `sha256:${sha256('test-stop')}`}],
        name: 'Test Stop',
        'name:en': 'Test Stop'
      }
    }]
  };
  const stopId = 'epodgorica:test-stop';
  sources['transit-routes.json'] = {
    version: 2,
    retrievedAt: '2026-12-03T00:00:00Z',
    source: 'ePodgorica',
    lines: [{
      entityId: 'local:11111111-1111-4111-8111-111111111111',
      entityVersion: `sha256:${'b'.repeat(64)}`,
      sourceMemberships: [],
      number: '6',
      name: 'Line 6',
      network: 'bus',
      colour: '#123456'
    }],
    directions: [{
      entityId: 'relation/100',
      entityVersion: 12,
      sourceMemberships: [{sourceEntityId: 'relation/100', sourceEntityVersion: 12}],
      lineEntityId: 'local:11111111-1111-4111-8111-111111111111',
      headsign: 'Centre'
    }],
    variants: [{
      entityId: 'local:22222222-2222-4222-8222-222222222222',
      entityVersion: `sha256:${'c'.repeat(64)}`,
      sourceMemberships: [],
      directionEntityId: 'relation/100',
      stops: [stopId, stopId]
    }],
    timingProfiles: [{
      entityId: 'local:33333333-3333-4333-8333-333333333333',
      entityVersion: `sha256:${'d'.repeat(64)}`,
      sourceMemberships: [],
      variantEntityId: 'local:22222222-2222-4222-8222-222222222222',
      offsets: [0, 120],
      provenance: {source: 'ePodgorica', sampleTrip: 'sample-6-AB'}
    }]
  };
  return sources;
}

test('pending bundle with scoped street, unscoped street, address-only street and bound building validates', testContext => {
  const scopedStreet = makeStreet('local:550e8400-e29b-41d4-a716-446655440001', 'Main Street', 'node/123');
  const unscopedStreet = makeStreet('local:550e8400-e29b-41d4-a716-446655440002', 'Country Road');
  const addressOnlyStreet = makeStreet('local:550e8400-e29b-41d4-a716-446655440003', 'Address Only Street');
  const building = makeBuilding('local:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', addressOnlyStreet.properties.entityId);

  const roads = {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [scopedStreet, unscopedStreet, addressOnlyStreet]
  };

  const sources = buildPendingSources(roads);
  sources['settlements.geojson'] = buildSettlement(testVillage);
  sources['buildings.geojson'] = buildBuilding(building);

  const pendingRoot = createPendingBundle(testContext, sources);
  const sourcesDirectory = pendingSourcesDirectory(pendingRoot);

  validatePendingBundle(sourcesDirectory, {contractsDirectory});
});

test('producer rejects duplicate scoped street name', testContext => {
  const streets = {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [
      makeStreet('local:550e8400-e29b-41d4-a716-446655440004', 'Main Street', 'node/123'),
      makeStreet('local:550e8400-e29b-41d4-a716-446655440005', 'Main Street', 'node/123')
    ]
  };

  const sources = buildPendingSources(streets);
  sources['settlements.geojson'] = buildSettlement(testVillage);

  const pendingRoot = createPendingBundle(testContext, sources);
  const sourcesDirectory = pendingSourcesDirectory(pendingRoot);
  const bytesBefore = snapshotSourceBytes(pendingRoot);

  assert.throws(
    () => validatePendingBundle(sourcesDirectory, {contractsDirectory}),
    error => {
      assert.match(error.message, /^duplicate-scoped-street-name: streets /);
      assert.match(error.message, / share folded name "main street" in settlement node\/123$/);
      return true;
    }
  );

  assert.deepEqual(snapshotSourceBytes(pendingRoot), bytesBefore);
});

test('producer rejects duplicate unscoped street name', testContext => {
  const streets = {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [
      makeStreet('local:550e8400-e29b-41d4-a716-446655440006', 'Country Road'),
      makeStreet('local:550e8400-e29b-41d4-a716-446655440007', 'Country Road')
    ]
  };

  const sources = buildPendingSources(streets);
  const pendingRoot = createPendingBundle(testContext, sources);
  const sourcesDirectory = pendingSourcesDirectory(pendingRoot);
  const bytesBefore = snapshotSourceBytes(pendingRoot);

  assert.throws(
    () => validatePendingBundle(sourcesDirectory, {contractsDirectory}),
    error => {
      assert.match(error.message, /^duplicate-unscoped-street-name: streets /);
      assert.match(error.message, / share folded name "country road" outside every settlement$/);
      return true;
    }
  );

  assert.deepEqual(snapshotSourceBytes(pendingRoot), bytesBefore);
});

test('producer rejects blank street name', testContext => {
  const streets = {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [
      makeStreet('local:550e8400-e29b-41d4-a716-446655440008', '')
    ]
  };

  const sources = buildPendingSources(streets);
  const pendingRoot = createPendingBundle(testContext, sources);
  const sourcesDirectory = pendingSourcesDirectory(pendingRoot);
  const bytesBefore = snapshotSourceBytes(pendingRoot);

  assert.throws(
    () => validatePendingBundle(sourcesDirectory, {contractsDirectory}),
    error => {
      assert.match(error.message, /^blank-street-name: street local:550e8400-e29b-41d4-a716-446655440008 has no name$/);
      return true;
    }
  );

  assert.deepEqual(snapshotSourceBytes(pendingRoot), bytesBefore);
});

test('producer rejects street settlementEntityId naming a settlement-area', testContext => {
  const settlementPoint = {
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.265, 42.445]},
    properties: {
      entityId: 'node/714',
      entityVersion: `sha256:${sha256('settlement-point')}`,
      sourceMemberships: [],
      kind: 'settlement',
      name: 'Referenced Settlement',
      place: 'village'
    }
  };

  const settlementArea = {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [19.26, 42.44],
        [19.27, 42.44],
        [19.27, 42.45],
        [19.26, 42.45],
        [19.26, 42.44]
      ]]
    },
    properties: {
      entityId: 'relation/715',
      entityVersion: `sha256:${sha256('settlement-area')}`,
      sourceMemberships: [],
      kind: 'settlement-area',
      settlementEntityId: 'node/714'
    }
  };

  const streets = {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [
      makeStreet('local:550e8400-e29b-41d4-a716-446655440009', 'Main Street', 'relation/715')
    ]
  };

  const sources = buildPendingSources(streets);
  sources['settlements.geojson'] = {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [settlementPoint, settlementArea]
  };

  const pendingRoot = createPendingBundle(testContext, sources);
  const sourcesDirectory = pendingSourcesDirectory(pendingRoot);
  const bytesBefore = snapshotSourceBytes(pendingRoot);

  assert.throws(
    () => validatePendingBundle(sourcesDirectory, {contractsDirectory}),
    error => {
      assert.match(error.message, /^roads\.geojson\.features\[0\]\.properties\.settlementEntityId: reference relation\/715 has an unsupported kind$/);
      return true;
    }
  );

  assert.deepEqual(snapshotSourceBytes(pendingRoot), bytesBefore);
});

test('producer rejects settlementEntityId on a non-street road', testContext => {
  const streets = {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [
      {
        type: 'Feature',
        geometry: {type: 'LineString', coordinates: [[19.261, 42.441], [19.262, 42.442]]},
        properties: {
          entityId: 'local:550e8400-e29b-41d4-a716-446655440010',
          entityVersion: `sha256:${sha256('street-7')}`,
          sourceMemberships: [],
          kind: 'footway',
          settlementEntityId: 'node/123'
        }
      }
    ]
  };

  const sources = buildPendingSources(streets);
  sources['settlements.geojson'] = buildSettlement(testVillage);

  const pendingRoot = createPendingBundle(testContext, sources);
  const sourcesDirectory = pendingSourcesDirectory(pendingRoot);
  const bytesBefore = snapshotSourceBytes(pendingRoot);

  // Schema validation rejects this: settlementEntityId requires kind=street (const in schema).
  assert.throws(
    () => validatePendingBundle(sourcesDirectory, {contractsDirectory}),
    error => {
      assert.match(error.message, /^canonical bundle v6: \/roads\.geojson\/features\/0\/properties\/kind must be equal to constant$/);
      return true;
    }
  );

  assert.deepEqual(snapshotSourceBytes(pendingRoot), bytesBefore);
});

test('local edit on bound building and replay keeps addr:streetEntityId and address-only street', async testContext => {
  // Build the same valid bundle as test 1
  const scopedStreet = makeStreet('local:550e8400-e29b-41d4-a716-446655440011', 'Main Street', 'node/123');
  const unscopedStreet = makeStreet('local:550e8400-e29b-41d4-a716-446655440012', 'Country Road');
  const addressOnlyStreet = makeStreet('local:550e8400-e29b-41d4-a716-446655440013', 'Address Only Street');
  const building = makeBuilding('local:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', addressOnlyStreet.properties.entityId);

  const roads = {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [scopedStreet, unscopedStreet, addressOnlyStreet]
  };

  const sources = buildPendingSources(roads);
  sources['settlements.geojson'] = buildSettlement(testVillage);
  sources['buildings.geojson'] = buildBuilding(building);

  const pendingRoot = createPendingBundle(testContext, sources);
  const sourcesDirectory = pendingSourcesDirectory(pendingRoot);

  // Validate initial bundle
  validatePendingBundle(sourcesDirectory, {contractsDirectory});

  // Local edit: change an unrelated fact on the building (building:levels)
  const buildingBefore = readPendingSource(pendingRoot, 'buildings.geojson').features[0];
  const editChangeset = createChangeset({
    pendingRoot,
    id: 'edit-building-levels',
    operations: [{
      filename: 'buildings.geojson',
      operation: 'modify',
      reference: {entityId: building.properties.entityId, entityPart: building.properties.entityPart},
      beforeFingerprint: fingerprint(buildingBefore),
      before: buildingBefore,
      after: {...buildingBefore, properties: {...buildingBefore.properties, 'building:levels': '2'}}
    }]
  });

  const editResult = applyPendingChangeset(editChangeset, sourcesDirectory, {mode: 'local', contractsDirectory});
  assert.equal(editResult.report.conflicts.length, 0);
  assert.equal(editResult.report.applied.length, 1);

  // Verify the edit was applied and building has no addr:street (name only on street record)
  const buildingAfterEdit = readPendingSource(pendingRoot, 'buildings.geojson').features[0];
  assert.equal(buildingAfterEdit.properties['building:levels'], '2');
  assert.equal(buildingAfterEdit.properties['addr:streetEntityId'], addressOnlyStreet.properties.entityId);
  assert.ok(!('addr:street' in buildingAfterEdit.properties), 'building must not carry addr:street copy');

  // Refresh upstream: upstream building has NO local edit (no building:levels) but KEEPS addr:streetEntityId.
  // Upstream roads: scoped street renamed, unscoped street removed, address-only street kept.
  const upstreamBuilding = {...buildingBefore, properties: {...buildingBefore.properties}};
  fs.writeFileSync(
    stagedSourcePath(pendingRoot, 'buildings.geojson'),
    JSON.stringify(buildBuilding(upstreamBuilding), null, 2) + '\n'
  );

  const refreshedScopedStreet = {...scopedStreet, properties: {...scopedStreet.properties, name: 'Renamed Main Street'}};
  const refreshedRoads = {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [refreshedScopedStreet, addressOnlyStreet]
  };
  fs.writeFileSync(
    stagedSourcePath(pendingRoot, 'roads.geojson'),
    JSON.stringify(refreshedRoads, null, 2) + '\n'
  );

  // Replay corrections
  const replayResult = replayPendingCorrections(sourcesDirectory, {contractsDirectory});

  // Replay should apply 1 operation: restore the local building:levels edit
  assert.equal(replayResult.report.conflicts.length, 0);
  assert.equal(replayResult.report.applied.length, 1);
  assert.equal(replayResult.report.applied[0].entityId, building.properties.entityId);
  assert.deepEqual(replayResult.report.applied[0].facts, ['building:levels']);

  // Verify the building still has addr:streetEntityId pointing to the address-only street
  const buildingAfterReplay = readPendingSource(pendingRoot, 'buildings.geojson').features[0];
  assert.equal(buildingAfterReplay.properties['addr:streetEntityId'], addressOnlyStreet.properties.entityId);
  assert.equal(buildingAfterReplay.properties['building:levels'], '2');
  assert.ok(!('addr:street' in buildingAfterReplay.properties), 'building must not carry addr:street copy after replay');

  // Verify the address-only street still exists with its name only on the street record
  const roadsAfterReplay = readPendingSource(pendingRoot, 'roads.geojson');
  const addressStreetAfterReplay = roadsAfterReplay.features.find(feature => feature.properties.entityId === addressOnlyStreet.properties.entityId);
  assert.ok(addressStreetAfterReplay, 'address-only street should be preserved');
  assert.equal(addressStreetAfterReplay.properties.name, 'Address Only Street');

  // Verify the scoped street was updated with upstream name
  const scopedStreetAfterReplay = roadsAfterReplay.features.find(feature => feature.properties.entityId === scopedStreet.properties.entityId);
  assert.ok(scopedStreetAfterReplay, 'scoped street should be preserved');
  assert.equal(scopedStreetAfterReplay.properties.name, 'Renamed Main Street');

  // Verify the unscoped street was removed (upstream deletion, no local edit to preserve it)
  const unscopedStreetAfterReplay = roadsAfterReplay.features.find(feature => feature.properties.entityId === unscopedStreet.properties.entityId);
  assert.ok(!unscopedStreetAfterReplay, 'unscoped street should be removed by upstream');

  // Validate the final bundle
  validatePendingBundle(sourcesDirectory, {contractsDirectory});
});