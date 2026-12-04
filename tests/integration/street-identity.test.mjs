import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import {dataToolURL, stagedSourcePath} from '../data-root.mjs';
import {contractsDirectory, readContractJSON} from '../contracts-root.mjs';

const {applyPendingChangeset} = await import(dataToolURL('pending-bundle.mjs'));
const {replayPendingCorrections} = await import(dataToolURL('replay-pending-corrections.mjs'));
const {validatePendingBundle} = await import(dataToolURL('validate-pending-data.mjs'));

const ajv = new Ajv2020({strict: false, formats: {'date-time': /^\d{4}-\d{2}-\d{2}T/}});
ajv.addSchema(readContractJSON('entity-lineage.schema.json'));

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const fingerprint = value => sha256(JSON.stringify(value));

const canonicalFilenames = [
  'administrative.geojson',
  'bridges.geojson',
  'buildings.geojson',
  'canyon-rims.geojson',
  'green-areas.geojson',
  'places.geojson',
  'railways.geojson',
  'relief.geojson',
  'roads.geojson',
  'settlements.geojson',
  'surface.geojson',
  'transit-routes.json',
  'transport-stops.geojson'
];

function pendingSourcesDirectory(pendingRoot) {
  return path.dirname(stagedSourcePath(pendingRoot, 'placeholder.json'));
}

function createPendingBundle(testContext, sources) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-map-pending-bundle-'));
  testContext.after(() => fs.rmSync(root, {recursive: true, force: true}));
  fs.mkdirSync(pendingSourcesDirectory(root), {recursive: true});
  for (const [filename, content] of Object.entries(sources)) {
    fs.writeFileSync(stagedSourcePath(root, filename), JSON.stringify(content, null, 2) + '\n');
  }
  return root;
}

function readPendingSource(pendingRoot, filename) {
  return JSON.parse(fs.readFileSync(stagedSourcePath(pendingRoot, filename), 'utf8'));
}

function snapshotSourceBytes(pendingRoot) {
  const directory = pendingSourcesDirectory(pendingRoot);
  return Object.fromEntries(
    fs.readdirSync(directory).sort().map(filename => [filename, fs.readFileSync(path.join(directory, filename))])
  );
}

function baseHash(pendingRoot, filename) {
  return sha256(fs.readFileSync(stagedSourcePath(pendingRoot, filename)));
}

function createChangeset(options) {
  const bases = {};
  const baseHashes = options.baseHashes ?? {};
  for (const filename of new Set(options.operations.map(operation => operation.filename))) {
    bases[filename] = baseHashes[filename] ?? baseHash(options.pendingRoot, filename);
  }
  const changeset = {
    version: 3,
    id: options.id ?? 'test-changeset',
    createdAt: options.createdAt ?? '2026-12-03T00:00:00Z',
    author: options.author ?? 'Test Author',
    reason: options.reason ?? 'Test reason',
    bases,
    operations: options.operations,
    fieldItems: options.fieldItems ?? []
  };
  const validateChangesetV3 = ajv.compile(readContractJSON('editor-changeset-v3.schema.json'));
  assert.equal(validateChangesetV3(changeset), true, JSON.stringify(validateChangesetV3.errors));
  return changeset;
}

function emptyCanonicalCollection() {
  return {type: 'FeatureCollection', entitySchemaVersion: 2, features: []};
}

function buildPendingSources(roads) {
  const sources = Object.fromEntries(
    canonicalFilenames.map(filename => [filename, emptyCanonicalCollection()])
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

function buildSettlement(feature) {
  return {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [feature]
  };
}

function buildBuilding(feature) {
  return {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [feature]
  };
}

test('pending bundle with scoped street, unscoped street, address-only street and bound building validates', async testContext => {
  const settlement = {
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

  const scopedStreet = {
    type: 'Feature',
    geometry: null,
    properties: {
      entityId: 'local:550e8400-e29b-41d4-a716-446655440001',
      entityVersion: `sha256:${sha256('scoped-street')}`,
      sourceMemberships: [],
      kind: 'street',
      name: 'Main Street',
      settlementEntityId: 'node/123'
    }
  };

  const unscopedStreet = {
    type: 'Feature',
    geometry: null,
    properties: {
      entityId: 'local:550e8400-e29b-41d4-a716-446655440002',
      entityVersion: `sha256:${sha256('unscoped-street')}`,
      sourceMemberships: [],
      kind: 'street',
      name: 'Country Road'
    }
  };

  const addressOnlyStreet = {
    type: 'Feature',
    geometry: null,
    properties: {
      entityId: 'local:550e8400-e29b-41d4-a716-446655440003',
      entityVersion: `sha256:${sha256('address-only-street')}`,
      sourceMemberships: [],
      kind: 'street',
      name: 'Address Only Street'
    }
  };

  const building = {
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
      entityId: 'local:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      entityVersion: `sha256:${sha256('building-fixture')}`,
      sourceMemberships: [],
      kind: 'building',
      building: 'house',
      'addr:streetEntityId': 'local:550e8400-e29b-41d4-a716-446655440003'
    }
  };

  const roads = {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [scopedStreet, unscopedStreet, addressOnlyStreet]
  };

  const sources = buildPendingSources(roads);
  sources['settlements.geojson'] = buildSettlement(settlement);
  sources['buildings.geojson'] = buildBuilding(building);

  const pendingRoot = createPendingBundle(testContext, sources);
  const sourcesDirectory = pendingSourcesDirectory(pendingRoot);

  // This should not throw
  validatePendingBundle(sourcesDirectory, {contractsDirectory});
});

test('producer rejects duplicate scoped street name', async testContext => {
  const settlement = {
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

  const streets = {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [
      {
        type: 'Feature',
        geometry: null,
        properties: {
          entityId: 'local:550e8400-e29b-41d4-a716-446655440004',
          entityVersion: `sha256:${sha256('street-1')}`,
          sourceMemberships: [],
          kind: 'street',
          name: 'Main Street',
          settlementEntityId: 'node/123'
        }
      },
      {
        type: 'Feature',
        geometry: null,
        properties: {
          entityId: 'local:550e8400-e29b-41d4-a716-446655440005',
          entityVersion: `sha256:${sha256('street-2')}`,
          sourceMemberships: [],
          kind: 'street',
          name: 'Main Street',
          settlementEntityId: 'node/123'
        }
      }
    ]
  };

  const sources = buildPendingSources(streets);
  sources['settlements.geojson'] = buildSettlement(settlement);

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

  // Source bytes unchanged after rejection
  assert.deepEqual(snapshotSourceBytes(pendingRoot), bytesBefore);
});

test('producer rejects duplicate unscoped street name', async testContext => {
  const streets = {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [
      {
        type: 'Feature',
        geometry: null,
        properties: {
          entityId: 'local:550e8400-e29b-41d4-a716-446655440006',
          entityVersion: `sha256:${sha256('street-3')}`,
          sourceMemberships: [],
          kind: 'street',
          name: 'Country Road'
        }
      },
      {
        type: 'Feature',
        geometry: null,
        properties: {
          entityId: 'local:550e8400-e29b-41d4-a716-446655440007',
          entityVersion: `sha256:${sha256('street-4')}`,
          sourceMemberships: [],
          kind: 'street',
          name: 'Country Road'
        }
      }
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

test('producer rejects blank street name', async testContext => {
  const streets = {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [
      {
        type: 'Feature',
        geometry: null,
        properties: {
          entityId: 'local:550e8400-e29b-41d4-a716-446655440008',
          entityVersion: `sha256:${sha256('street-5')}`,
          sourceMemberships: [],
          kind: 'street',
          name: ''
        }
      }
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

test('producer rejects street settlementEntityId naming a settlement-area', async testContext => {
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
      {
        type: 'Feature',
        geometry: null,
        properties: {
          entityId: 'local:550e8400-e29b-41d4-a716-446655440009',
          entityVersion: `sha256:${sha256('street-6')}`,
          sourceMemberships: [],
          kind: 'street',
          name: 'Main Street',
          settlementEntityId: 'relation/715'
        }
      }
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

test('producer rejects settlementEntityId on a non-street road', async testContext => {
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

  const settlement = {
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

  const sources = buildPendingSources(streets);
  sources['settlements.geojson'] = buildSettlement(settlement);

  const pendingRoot = createPendingBundle(testContext, sources);
  const sourcesDirectory = pendingSourcesDirectory(pendingRoot);
  const bytesBefore = snapshotSourceBytes(pendingRoot);

  // Schema validation rejects this before producer check: settlementEntityId requires kind=street
  assert.throws(
    () => validatePendingBundle(sourcesDirectory, {contractsDirectory}),
    error => {
      assert.match(error.message, /canonical bundle v6: \/roads\.geojson\/features\/0\/properties\/kind must be equal to constant/);
      return true;
    }
  );

  assert.deepEqual(snapshotSourceBytes(pendingRoot), bytesBefore);
});

test('local edit on bound building and replay keeps addr:streetEntityId and address-only street', async testContext => {
  const settlement = {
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

  const scopedStreet = {
    type: 'Feature',
    geometry: null,
    properties: {
      entityId: 'local:550e8400-e29b-41d4-a716-446655440011',
      entityVersion: `sha256:${sha256('scoped-street-2')}`,
      sourceMemberships: [],
      kind: 'street',
      name: 'Main Street',
      settlementEntityId: 'node/123'
    }
  };

  const unscopedStreet = {
    type: 'Feature',
    geometry: null,
    properties: {
      entityId: 'local:550e8400-e29b-41d4-a716-446655440012',
      entityVersion: `sha256:${sha256('unscoped-street-2')}`,
      sourceMemberships: [],
      kind: 'street',
      name: 'Country Road'
    }
  };

  const addressOnlyStreet = {
    type: 'Feature',
    geometry: null,
    properties: {
      entityId: 'local:550e8400-e29b-41d4-a716-446655440013',
      entityVersion: `sha256:${sha256('address-only-street-2')}`,
      sourceMemberships: [],
      kind: 'street',
      name: 'Address Only Street'
    }
  };

  const building = {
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
      entityId: 'local:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      entityVersion: `sha256:${sha256('building-fixture-2')}`,
      sourceMemberships: [],
      kind: 'building',
      building: 'house',
      'addr:streetEntityId': 'local:550e8400-e29b-41d4-a716-446655440013'
    }
  };

  const roads = {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [scopedStreet, unscopedStreet, addressOnlyStreet]
  };

  const sources = buildPendingSources(roads);
  sources['settlements.geojson'] = buildSettlement(settlement);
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

  // Verify the edit was applied
  const buildingAfterEdit = readPendingSource(pendingRoot, 'buildings.geojson').features[0];
  assert.equal(buildingAfterEdit.properties['building:levels'], '2');
  assert.equal(buildingAfterEdit.properties['addr:streetEntityId'], addressOnlyStreet.properties.entityId);

  // Refresh upstream: change the scoped street name, remove the unscoped street
  const refreshedScopedStreet = {
    ...scopedStreet,
    properties: {...scopedStreet.properties, name: 'Renamed Main Street'}
  };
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

  // Verify replay succeeded
  assert.equal(replayResult.report.conflicts.length, 0);

  // Verify the building still has addr:streetEntityId pointing to the address-only street
  const buildingAfterReplay = readPendingSource(pendingRoot, 'buildings.geojson').features[0];
  assert.equal(buildingAfterReplay.properties['addr:streetEntityId'], addressOnlyStreet.properties.entityId);
  assert.equal(buildingAfterReplay.properties['building:levels'], '2');

  // Verify the address-only street still exists with its name only on the street record
  const roadsAfterReplay = readPendingSource(pendingRoot, 'roads.geojson');
  const addressStreetAfterReplay = roadsAfterReplay.features.find(f => f.properties.entityId === addressOnlyStreet.properties.entityId);
  assert.ok(addressStreetAfterReplay, 'address-only street should be preserved');
  assert.equal(addressStreetAfterReplay.properties.name, 'Address Only Street');

  // Verify the scoped street was updated with upstream name
  const scopedStreetAfterReplay = roadsAfterReplay.features.find(f => f.properties.entityId === scopedStreet.properties.entityId);
  assert.ok(scopedStreetAfterReplay, 'scoped street should be preserved');
  assert.equal(scopedStreetAfterReplay.properties.name, 'Renamed Main Street');

  // Verify the unscoped street was removed (upstream deletion, no local edit to preserve it)
  const unscopedStreetAfterReplay = roadsAfterReplay.features.find(f => f.properties.entityId === unscopedStreet.properties.entityId);
  assert.ok(!unscopedStreetAfterReplay, 'unscoped street should be removed by upstream');

  // Validate the final bundle
  validatePendingBundle(sourcesDirectory, {contractsDirectory});
});