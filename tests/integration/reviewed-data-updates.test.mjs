import nodeTest from 'node:test';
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
const entityLineageSchema = readContractJSON('entity-lineage.schema.json');
ajv.addSchema(entityLineageSchema);
const validateEntityLineage = ajv.compile(entityLineageSchema);
const validateSourceCollection = ajv.compile(readContractJSON('source-entities-v2.schema.json'));
const validateTransitDocument = ajv.compile(readContractJSON('transit-routes-v2.schema.json'));
const validateMergeReport = ajv.compile(readContractJSON('editor-merge-report.schema.json'));
const validateChangesetV3 = ajv.compile(readContractJSON('editor-changeset-v3.schema.json'));
const registeredTests = [];

function test(name, run) {
  registeredTests.push({name, run});
}

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const fingerprint = feature => sha256(JSON.stringify(feature));

// Match each fixture's declared schema rule before asking Data to reject it.
function assertRejectedBySchema(validate, document, expectedKeyword, caseName) {
  assert.equal(validate(document), false, `${caseName} should fail its published schema`);
  const hasExpectedKeyword = validate.errors.some(({keyword}) => keyword === expectedKeyword);
  assert.equal(hasExpectedKeyword, true, `${caseName} should fail with ${expectedKeyword}`);
}

// Creates a minimal pending bundle directory with the given source files.
function createPendingBundle(testContext, sources) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-map-pending-bundle-'));
  testContext.after(() => fs.rmSync(root, {recursive: true, force: true}));
  fs.mkdirSync(pendingSourcesDirectory(root), {recursive: true});
  for (const [filename, content] of Object.entries(sources)) {
    fs.writeFileSync(stagedSourcePath(root, filename), JSON.stringify(content, null, 2) + '\n');
  }
  return root;
}

function pendingSourcesDirectory(pendingRoot) {
  const placeholderPath = stagedSourcePath(pendingRoot, 'placeholder.json');
  return path.dirname(placeholderPath);
}

// Creates a version-3 changeset with the given operations.
function createChangeset(options) {
  const bases = {};
  for (const filename of new Set(options.operations.map(op => op.filename))) {
    bases[filename] = options.baseHashes[filename] ?? '1'.repeat(64);
  }
  const changeset = {
    version: 3,
    id: options.id ?? 'test-changeset',
    createdAt: options.createdAt ?? new Date().toISOString(),
    author: options.author ?? 'Test Author',
    reason: options.reason ?? 'Test reason',
    bases,
    operations: options.operations,
    fieldItems: options.fieldItems ?? []
  };
  const isValidChangeset = validateChangesetV3(changeset);
  assert.equal(isValidChangeset, true, `changeset should match v3 schema: ${JSON.stringify(validateChangesetV3.errors)}`);
  return changeset;
}

// Builds a valid entity identity for a feature in a v6 collection.
function buildEntityIdentity(overrides = {}) {
  const entityId = overrides.entityId ?? 'local:550e8400-e29b-41d4-a716-446655440000';
  const entityVersion = overrides.entityVersion ?? `sha256:${'a'.repeat(64)}`;
  const sourceMemberships = overrides.sourceMemberships ?? (
    entityId.startsWith('epodgorica:')
      ? [{sourceEntityId: entityId, sourceEntityVersion: entityVersion}]
      : []
  );
  return {
    entityId,
    entityVersion,
    entityPart: overrides.entityPart ?? 0,
    sourceMemberships
  };
}

// Builds a transport-stops.geojson feature with v2 schema (no stopId, optional name).
function buildStopFeature(overrides = {}) {
  const entityId = overrides.entityId ?? 'epodgorica:17';
  const properties = buildEntityIdentity({entityId, ...overrides});
  if (!overrides.isUnnamed) {
    properties.name = overrides.name ?? 'Test Stop';
    properties['name:en'] = overrides.nameEn ?? 'Test Stop';
  }
  return {
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.26, 42.44]},
    properties
  };
}

// Builds a transit-routes.json document with v2 schema.
function buildTransitDocument(stopEntityIds, overrides = {}) {
  const lineId = 'local:11111111-1111-4111-8111-111111111111';
  const directionId = 'relation/100';
  const variantId = 'local:22222222-2222-4222-8222-222222222222';
  const timingId = 'local:33333333-3333-4333-8333-333333333333';

  // Repeat a single stop so each transit variant meets its two-stop minimum.
  let stops = [];
  if (stopEntityIds.length === 1) {
    stops = [stopEntityIds[0], stopEntityIds[0]];
  } else if (stopEntityIds.length >= 2) {
    stops = [stopEntityIds[0], stopEntityIds[1], stopEntityIds[0]];
  }

  return {
    version: 2,
    retrievedAt: '2026-12-02T00:00:00Z',
    source: 'ePodgorica',
    lines: [{
      entityId: lineId,
      entityVersion: `sha256:${'b'.repeat(64)}`,
      sourceMemberships: [],
      number: '6',
      name: 'Line 6',
      network: 'bus',
      colour: '#123456',
      ...overrides.line
    }],
    directions: [{
      entityId: directionId,
      entityVersion: 12,
      sourceMemberships: [{sourceEntityId: 'relation/100', sourceEntityVersion: 12}],
      lineEntityId: lineId,
      headsign: 'Centre',
      fromMunicipality: 'ME-16',
      toMunicipality: 'ME-16',
      ...overrides.direction
    }],
    variants: [{
      entityId: variantId,
      entityVersion: `sha256:${'c'.repeat(64)}`,
      sourceMemberships: [],
      directionEntityId: directionId,
      stops,
      ...overrides.variant
    }],
    timingProfiles: [{
      entityId: timingId,
      entityVersion: `sha256:${'d'.repeat(64)}`,
      sourceMemberships: [],
      variantEntityId: variantId,
      offsets: stops.map((_, index) => index * 120),
      provenance: {source: 'ePodgorica', sampleTrip: 'sample-6-AB'},
      ...overrides.timingProfile
    }]
  };
}

// Reads the base hash of a file in the pending directory.
function baseHash(pendingRoot, filename) {
  const file = stagedSourcePath(pendingRoot, filename);
  return sha256(fs.readFileSync(file));
}

test('applyPendingChangeset merges independent edits across different objects', async testContext => {
  const stopA = buildStopFeature({entityId: 'epodgorica:17', name: 'Stop A'});
  const stopB = buildStopFeature({entityId: 'epodgorica:18', name: 'Stop B'});
  const stopEntityIds = [stopA.properties.entityId, stopB.properties.entityId];
  const transitDoc = buildTransitDocument(stopEntityIds);

  const pendingRoot = createPendingBundle(testContext, {
    'transport-stops.geojson': {type: 'FeatureCollection', entitySchemaVersion: 2, features: [stopA, stopB]},
    'transit-routes.json': transitDoc
  });

  const changeset = createChangeset({
    id: 'independent-edits',
    baseHashes: {
      'transport-stops.geojson': baseHash(pendingRoot, 'transport-stops.geojson'),
      'transit-routes.json': baseHash(pendingRoot, 'transit-routes.json')
    },
    operations: [
      {
        filename: 'transport-stops.geojson',
        operation: 'modify',
        reference: {entityId: 'epodgorica:17', entityPart: stopA.properties.entityPart},
        beforeFingerprint: fingerprint(stopA),
        before: stopA,
        after: {...stopA, properties: {...stopA.properties, name: 'Renamed Stop A'}}
      },
      {
        filename: 'transit-routes.json',
        operation: 'modify',
        reference: {entityId: 'relation/100'},
        beforeFingerprint: fingerprint(transitDoc.directions[0]),
        before: transitDoc.directions[0],
        after: {...transitDoc.directions[0], headsign: 'New Centre'}
      }
    ]
  });

  const result = applyPendingChangeset(changeset, pendingSourcesDirectory(pendingRoot), {
    mode: 'local',
    contractsDirectory: contractsDirectory
  });

  assert.equal(result.files.length, 2);
  assert.equal(result.report.version, 1);
  assert.equal(result.report.applied.length, 2);
  assert.deepEqual(result.report.applied[0].facts, ['name']);
  assert.deepEqual(result.report.applied[1].facts, ['headsign']);
  assert.deepEqual(result.report.conflicts, []);
  assert.deepEqual(result.report.warnings, []);

  assert.equal(validateMergeReport(result.report), true);

  // Verify sourceMemberships preserved
  const writtenStops = JSON.parse(fs.readFileSync(stagedSourcePath(pendingRoot, 'transport-stops.geojson')));
  const stopAWritten = writtenStops.features.find(f => f.properties.entityId === 'epodgorica:17');
  assert.deepEqual(stopAWritten.properties.sourceMemberships, stopA.properties.sourceMemberships);
  validatePendingBundle(pendingSourcesDirectory(pendingRoot), {
    contractsDirectory: contractsDirectory
  });
});

test('applyPendingChangeset reports same-fact conflicts and preserves pending state', testContext => {
  const stop = buildStopFeature({entityId: 'epodgorica:17', name: 'Stop A'});
  const stopEntityIds = [stop.properties.entityId];
  const transitDoc = buildTransitDocument(stopEntityIds);

  const pendingRoot = createPendingBundle(testContext, {
    'transport-stops.geojson': {type: 'FeatureCollection', entitySchemaVersion: 2, features: [stop]},
    'transit-routes.json': transitDoc
  });

  // First changeset changes the name
  const changeset1 = createChangeset({
    id: 'edit-name',
    baseHashes: {
      'transport-stops.geojson': baseHash(pendingRoot, 'transport-stops.geojson'),
      'transit-routes.json': baseHash(pendingRoot, 'transit-routes.json')
    },
    operations: [{
      filename: 'transport-stops.geojson',
      operation: 'modify',
      reference: {entityId: 'epodgorica:17', entityPart: stop.properties.entityPart},
      beforeFingerprint: fingerprint(stop),
      before: stop,
      after: {...stop, properties: {...stop.properties, name: 'First Edit'}}
    }]
  });

  applyPendingChangeset(changeset1, pendingSourcesDirectory(pendingRoot), {
    mode: 'local',
    contractsDirectory: contractsDirectory
  });

  const sourcesDirectory = pendingSourcesDirectory(pendingRoot);
  const pendingSourceFilenames = fs.readdirSync(sourcesDirectory);
  const sourceHashesBeforeConflict = {};
  for (const filename of pendingSourceFilenames) {
    sourceHashesBeforeConflict[filename] = sha256(fs.readFileSync(path.join(sourcesDirectory, filename)));
  }

  // Second changeset tries to change the same fact to a different value
  // but references the original before state (not the updated state)
  const changeset2 = createChangeset({
    id: 'edit-name-conflict',
    baseHashes: {
      'transport-stops.geojson': baseHash(pendingRoot, 'transport-stops.geojson'),
      'transit-routes.json': baseHash(pendingRoot, 'transit-routes.json')
    },
    operations: [{
      filename: 'transport-stops.geojson',
      operation: 'modify',
      reference: {entityId: 'epodgorica:17', entityPart: stop.properties.entityPart},
      beforeFingerprint: fingerprint(stop),  // Still references original
      before: stop,
      after: {...stop, properties: {...stop.properties, name: 'Second Edit'}}
    }]
  });

  // In local mode, this should conflict because the same fact was changed by two local edits.
  let conflict;
  try {
    applyPendingChangeset(changeset2, sourcesDirectory, {
      mode: 'local',
      contractsDirectory: contractsDirectory
    });
  } catch (error) {
    conflict = error;
  }

  assert.ok(conflict, 'same-fact local edits should conflict');
  assert.match(conflict.message, /competing edits need review/);
  assert.equal(conflict.report.conflicts.length, 1);
  assert.equal(conflict.report.conflicts[0].fact, 'name');
  assert.deepEqual(conflict.report.conflicts[0].changesets, ['edit-name-conflict', 'pending-sources']);
  assert.equal(validateMergeReport(conflict.report), true);

  // The rejected edit must leave every pending source file byte-for-byte unchanged.
  const sourceHashesAfterConflict = {};
  for (const filename of pendingSourceFilenames) {
    sourceHashesAfterConflict[filename] = sha256(fs.readFileSync(path.join(sourcesDirectory, filename)));
  }
  assert.deepEqual(sourceHashesAfterConflict, sourceHashesBeforeConflict);

  const preservedStops = JSON.parse(fs.readFileSync(path.join(sourcesDirectory, 'transport-stops.geojson')));
  const preservedStop = preservedStops.features.find(f => f.properties.entityId === 'epodgorica:17');
  assert.equal(preservedStop.properties.name, 'First Edit');
  validatePendingBundle(sourcesDirectory, {
    contractsDirectory: contractsDirectory
  });
});

test('applyPendingChangeset in upstream mode emits warning when editor wins over upstream change', async testContext => {
  const stop = buildStopFeature({entityId: 'epodgorica:17', name: 'Stop A'});
  const stopEntityIds = [stop.properties.entityId];
  const transitDoc = buildTransitDocument(stopEntityIds);

  const pendingRoot = createPendingBundle(testContext, {
    'transport-stops.geojson': {type: 'FeatureCollection', entitySchemaVersion: 2, features: [stop]},
    'transit-routes.json': transitDoc
  });

  const changeset = createChangeset({
    id: 'editor-edit',
    baseHashes: {
      'transport-stops.geojson': baseHash(pendingRoot, 'transport-stops.geojson'),
      'transit-routes.json': baseHash(pendingRoot, 'transit-routes.json')
    },
    operations: [{
      filename: 'transport-stops.geojson',
      operation: 'modify',
      reference: {entityId: 'epodgorica:17', entityPart: stop.properties.entityPart},
      beforeFingerprint: fingerprint(stop),
      before: stop,
      after: {...stop, properties: {...stop.properties, name: 'Editor Value'}}
    }]
  });

  // Simulate upstream change by modifying the file directly (without going through changeset)
  const upstreamStop = {...stop, properties: {...stop.properties, name: 'Upstream Value'}};
  fs.writeFileSync(
    stagedSourcePath(pendingRoot, 'transport-stops.geojson'),
    JSON.stringify({type: 'FeatureCollection', entitySchemaVersion: 2, features: [upstreamStop]}, null, 2) + '\n'
  );

  // Apply in upstream mode - editor value should win with a warning
  const result = applyPendingChangeset(changeset, pendingSourcesDirectory(pendingRoot), {
    mode: 'upstream',
    contractsDirectory: contractsDirectory
  });

  assert.equal(result.report.applied.length, 1);
  assert.deepEqual(result.report.applied[0].facts, ['name']);
  assert.equal(result.report.warnings.length, 1);
  assert.equal(result.report.warnings[0].code, 'editorWinsOverUpstreamChange');
  assert.deepEqual(result.report.warnings[0].facts, ['name']);
  assert.equal(result.report.warnings[0].blocking, false);

  // Validate the report against the schema
  assert.equal(validateMergeReport(result.report), true);
  validatePendingBundle(pendingSourcesDirectory(pendingRoot), {
    contractsDirectory: contractsDirectory
  });

  // Verify editor value won
  const writtenStops = JSON.parse(fs.readFileSync(stagedSourcePath(pendingRoot, 'transport-stops.geojson')));
  const stopWritten = writtenStops.features.find(f => f.properties.entityId === 'epodgorica:17');
  assert.equal(stopWritten.properties.name, 'Editor Value');

  // Verify sourceMemberships preserved through the edit
  assert.deepEqual(stopWritten.properties.sourceMemberships, stop.properties.sourceMemberships);
});

test('replayPendingCorrections reapplies ledger corrections over refreshed sources', async testContext => {
  const stopA = buildStopFeature({entityId: 'epodgorica:17', name: 'Stop A'});
  const stopB = buildStopFeature({entityId: 'epodgorica:18', name: 'Stop B'});
  const stopEntityIds = [stopA.properties.entityId, stopB.properties.entityId];
  const transitDoc = buildTransitDocument(stopEntityIds);

  const pendingRoot = createPendingBundle(testContext, {
    'transport-stops.geojson': {type: 'FeatureCollection', entitySchemaVersion: 2, features: [stopA, stopB]},
    'transit-routes.json': transitDoc
  });

  // Apply an initial changeset that gets recorded in the ledger
  const initialChangeset = createChangeset({
    id: 'initial-edit',
    baseHashes: {
      'transport-stops.geojson': baseHash(pendingRoot, 'transport-stops.geojson'),
      'transit-routes.json': baseHash(pendingRoot, 'transit-routes.json')
    },
    operations: [
      {
        filename: 'transport-stops.geojson',
        operation: 'modify',
        reference: {entityId: 'epodgorica:17', entityPart: stopA.properties.entityPart},
        beforeFingerprint: fingerprint(stopA),
        before: stopA,
        after: {...stopA, properties: {...stopA.properties, name: 'Corrected Name'}}
      },
      {
        filename: 'transit-routes.json',
        operation: 'modify',
        reference: {entityId: 'local:11111111-1111-4111-8111-111111111111'},
        beforeFingerprint: fingerprint(transitDoc.lines[0]),
        before: transitDoc.lines[0],
        after: {...transitDoc.lines[0], name: 'Corrected Line'}
      }
    ]
  });

  applyPendingChangeset(initialChangeset, pendingSourcesDirectory(pendingRoot), {
    mode: 'local',
    contractsDirectory: contractsDirectory,
    recordCorrections: true
  });

  // Simulate a data refresh that changes the line and removes the corrected stop.
  const refreshedStops = [
    {...stopB, properties: {...stopB.properties, name: 'Upstream Name B'}}
  ];
  const refreshedTransit = buildTransitDocument([stopB.properties.entityId], {line: {name: 'Upstream Line'}});

  fs.writeFileSync(
    stagedSourcePath(pendingRoot, 'transport-stops.geojson'),
    JSON.stringify({type: 'FeatureCollection', entitySchemaVersion: 2, features: refreshedStops}, null, 2) + '\n'
  );
  fs.writeFileSync(
    stagedSourcePath(pendingRoot, 'transit-routes.json'),
    JSON.stringify(refreshedTransit, null, 2) + '\n'
  );

  // Replay corrections - should apply with warnings
  const replayResult = replayPendingCorrections(pendingSourcesDirectory(pendingRoot), {
    contractsDirectory: contractsDirectory
  });

  assert.equal(validateMergeReport(replayResult.report), true);
  validatePendingBundle(pendingSourcesDirectory(pendingRoot), {
    contractsDirectory: contractsDirectory
  });

  assert.equal(replayResult.operations, 2);
  assert.equal(replayResult.report.warnings.length, 2);
  assert.ok(replayResult.report.warnings.some(w => w.code === 'editorWinsOverUpstreamChange'));
  const deletionWarning = replayResult.report.warnings.find(w => w.code === 'editorWinsOverUpstreamDeletion');
  assert.ok(deletionWarning, `expected a deletion warning, got ${JSON.stringify(replayResult.report.warnings)}`);
  assert.deepEqual(deletionWarning.facts, ['name']);

  // Verify corrected values won
  const replayedStops = JSON.parse(fs.readFileSync(stagedSourcePath(pendingRoot, 'transport-stops.geojson')));
  const replayedStop = replayedStops.features.find(f => f.properties.entityId === 'epodgorica:17');
  assert.equal(replayedStop.properties.name, 'Corrected Name');

  const replayedTransit = JSON.parse(fs.readFileSync(stagedSourcePath(pendingRoot, 'transit-routes.json')));
  const replayedLine = replayedTransit.lines[0];
  assert.equal(replayedLine.name, 'Corrected Line');

  // Verify sourceMemberships preserved through replay
  assert.deepEqual(replayedStop.properties.sourceMemberships, stopA.properties.sourceMemberships);
});

test('stable route rename survives direction reorder and canonical stop reference', async testContext => {
  const stopA = buildStopFeature({entityId: 'epodgorica:17', name: 'Stop A'});
  const stopB = buildStopFeature({entityId: 'epodgorica:18', name: 'Stop B'});
  const stopEntityIds = [stopA.properties.entityId, stopB.properties.entityId];
  const transitDoc = buildTransitDocument(stopEntityIds);

  const pendingRoot = createPendingBundle(testContext, {
    'transport-stops.geojson': {type: 'FeatureCollection', entitySchemaVersion: 2, features: [stopA, stopB]},
    'transit-routes.json': transitDoc
  });

  // Apply a changeset that renames a line
  const changeset = createChangeset({
    id: 'route-rename',
    baseHashes: {
      'transport-stops.geojson': baseHash(pendingRoot, 'transport-stops.geojson'),
      'transit-routes.json': baseHash(pendingRoot, 'transit-routes.json')
    },
    operations: [{
      filename: 'transit-routes.json',
      operation: 'modify',
      reference: {entityId: 'local:11111111-1111-4111-8111-111111111111'},
      beforeFingerprint: fingerprint(transitDoc.lines[0]),
      before: transitDoc.lines[0],
      after: {...transitDoc.lines[0], name: 'Renamed Line', number: '7'}
    }]
  });

  applyPendingChangeset(changeset, pendingSourcesDirectory(pendingRoot), {
    mode: 'local',
    contractsDirectory: contractsDirectory
  });

  // Simulate a refresh that reorders directions (but line identity stays the same)
  const refreshedTransit = buildTransitDocument(stopEntityIds);
  // Add a new direction and reorder
  refreshedTransit.directions = [
    {...refreshedTransit.directions[0], entityId: 'relation/101', headsign: 'New Direction'},
    {...refreshedTransit.directions[0], entityId: 'relation/100', headsign: 'Centre'}
  ];
  refreshedTransit.variants = [
    {...refreshedTransit.variants[0], entityId: 'local:22222222-2222-4222-8222-222222222223', directionEntityId: 'relation/101'},
    {...refreshedTransit.variants[0], entityId: 'local:22222222-2222-4222-8222-222222222222', directionEntityId: 'relation/100'}
  ];
  // Timing offsets follow each variant's stop count and stop order.
  refreshedTransit.timingProfiles = [
    {...refreshedTransit.timingProfiles[0], entityId: 'local:33333333-3333-4333-8333-333333333334', variantEntityId: 'local:22222222-2222-4222-8222-222222222223', offsets: [0, 120, 240]},
    {...refreshedTransit.timingProfiles[0], entityId: 'local:33333333-3333-4333-8333-333333333333', variantEntityId: 'local:22222222-2222-4222-8222-222222222222', offsets: [0, 120, 240]}
  ];

  fs.writeFileSync(
    stagedSourcePath(pendingRoot, 'transit-routes.json'),
    JSON.stringify(refreshedTransit, null, 2) + '\n'
  );

  // Replay the correction - the line rename should survive the reorder
  const replayResult = replayPendingCorrections(pendingSourcesDirectory(pendingRoot), {
    contractsDirectory: contractsDirectory
  });

  assert.deepEqual(replayResult.report.warnings, []);
  assert.equal(validateMergeReport(replayResult.report), true);

  const replayedTransit = JSON.parse(fs.readFileSync(stagedSourcePath(pendingRoot, 'transit-routes.json')));
  const renamedLine = replayedTransit.lines.find(l => l.entityId === 'local:11111111-1111-4111-8111-111111111111');
  assert.equal(renamedLine.name, 'Renamed Line');
  assert.equal(renamedLine.number, '7');

  // Verify canonical stop reference (no copied names/coords in patterns)
  const stopRef = replayedTransit.variants[0].stops[0];
  assert.equal(typeof stopRef, 'string');
  assert.ok(stopRef.startsWith('epodgorica:'));

  assert.equal(validateTransitDocument(replayedTransit), true);
  validatePendingBundle(pendingSourcesDirectory(pendingRoot), {
    contractsDirectory: contractsDirectory
  });
});

test('applyPendingChangeset preserves sourceMemberships and upstream versions through edits', async testContext => {
  // Create a stop with both feed and OSM sources
  const stop = buildStopFeature({
    entityId: 'epodgorica:17',
    name: 'Joint Stop',
    sourceMemberships: [
      {sourceEntityId: 'epodgorica:17', sourceEntityVersion: `sha256:${'f'.repeat(64)}`},
      {sourceEntityId: 'node/123', sourceEntityVersion: 4}
    ]
  });
  const stopEntityIds = [stop.properties.entityId];
  const transitDoc = buildTransitDocument(stopEntityIds);

  const pendingRoot = createPendingBundle(testContext, {
    'transport-stops.geojson': {type: 'FeatureCollection', entitySchemaVersion: 2, features: [stop]},
    'transit-routes.json': transitDoc
  });

  const changeset = createChangeset({
    id: 'preserve-lineage',
    baseHashes: {
      'transport-stops.geojson': baseHash(pendingRoot, 'transport-stops.geojson'),
      'transit-routes.json': baseHash(pendingRoot, 'transit-routes.json')
    },
    operations: [{
      filename: 'transport-stops.geojson',
      operation: 'modify',
      reference: {entityId: 'epodgorica:17', entityPart: stop.properties.entityPart},
      beforeFingerprint: fingerprint(stop),
      before: stop,
      after: {...stop, properties: {...stop.properties, name: 'Renamed Joint Stop'}}
    }]
  });

  const result = applyPendingChangeset(changeset, pendingSourcesDirectory(pendingRoot), {
    mode: 'local',
    contractsDirectory: contractsDirectory
  });
  assert.equal(validateMergeReport(result.report), true);

  const writtenStops = JSON.parse(fs.readFileSync(stagedSourcePath(pendingRoot, 'transport-stops.geojson')));
  const stopWritten = writtenStops.features[0];

  // entityVersion should be a new content hash (local edit)
  assert.ok(stopWritten.properties.entityVersion.startsWith('sha256:'));
  assert.notEqual(stopWritten.properties.entityVersion, stop.properties.entityVersion);

  // sourceMemberships must be preserved exactly (sorted, deduplicated, with upstream versions)
  assert.deepEqual(stopWritten.properties.sourceMemberships, stop.properties.sourceMemberships);

  assert.equal(validateEntityLineage(stopWritten.properties), true);
  assert.equal(validateSourceCollection(writtenStops), true);
  validatePendingBundle(pendingSourcesDirectory(pendingRoot), {
    contractsDirectory: contractsDirectory
  });
});

test('semantic-invalid entity lineage cases are rejected by Data API', async testContext => {
  const fixture = readContractJSON('fixtures/entity-lineage-cases.json');

  for (const {name, properties, expectedError} of fixture.invalid) {
    const pendingRoot = createPendingBundle(testContext, {
      'transport-stops.geojson': {
        type: 'FeatureCollection',
        entitySchemaVersion: 2,
        features: [{
          type: 'Feature',
          geometry: {type: 'Point', coordinates: [19.26, 42.44]},
          properties
        }]
      },
      'transit-routes.json': buildTransitDocument(['epodgorica:99'])
    });

    const sourcesDirectory = pendingSourcesDirectory(pendingRoot);
    const stopsPath = path.join(sourcesDirectory, 'transport-stops.geojson');
    const stops = JSON.parse(fs.readFileSync(stopsPath, 'utf8'));
    stops.features.push(buildStopFeature({entityId: 'epodgorica:99'}));
    fs.writeFileSync(stopsPath, JSON.stringify(stops, null, 2) + '\n');

    assertRejectedBySchema(validateSourceCollection, stops, expectedError, name);
    assert.throws(
      () => validatePendingBundle(sourcesDirectory, {
        contractsDirectory: contractsDirectory
      }),
      Error,
      `should reject ${name}`
    );
  }

  for (const {name, rule, properties} of fixture.invalidRules) {
    const pendingRoot = createPendingBundle(testContext, {
      'transport-stops.geojson': {
        type: 'FeatureCollection',
        entitySchemaVersion: 2,
        features: [{
          type: 'Feature',
          geometry: {type: 'Point', coordinates: [19.26, 42.44]},
          properties
        }]
      },
      'transit-routes.json': buildTransitDocument(['epodgorica:99'])
    });

    const sourcesDirectory = pendingSourcesDirectory(pendingRoot);
    const stopsPath = path.join(sourcesDirectory, 'transport-stops.geojson');
    const stops = JSON.parse(fs.readFileSync(stopsPath, 'utf8'));
    stops.features.push(buildStopFeature({entityId: 'epodgorica:99'}));
    fs.writeFileSync(stopsPath, JSON.stringify(stops, null, 2) + '\n');

    assert.equal(validateSourceCollection(stops), true, `${name} should pass its published schema`);
    assert.throws(
      () => validatePendingBundle(sourcesDirectory, {
        contractsDirectory: contractsDirectory
      }),
      undefined,
      `should reject ${name} (${rule})`
    );
  }
});

test('semantic-invalid transit route cases are rejected by Data API', async testContext => {
  const fixture = readContractJSON('fixtures/transit-route-cases.json');

  for (const {name, document, expectedError} of fixture.invalidDocuments) {
    const pendingRoot = createPendingBundle(testContext, {
      'transport-stops.geojson': {
        type: 'FeatureCollection',
        entitySchemaVersion: 2,
        features: fixture.knownStopEntityIds.map(id => buildStopFeature({entityId: id}))
      },
      'transit-routes.json': document
    });
    assertRejectedBySchema(validateTransitDocument, document, expectedError, name);
    assert.throws(
      () => validatePendingBundle(pendingSourcesDirectory(pendingRoot), {
        contractsDirectory: contractsDirectory
      }),
      Error,
      `should reject ${name}`
    );
  }

  for (const {name, rule, document} of fixture.ruleViolations) {
    const pendingRoot = createPendingBundle(testContext, {
      'transport-stops.geojson': {
        type: 'FeatureCollection',
        entitySchemaVersion: 2,
        features: fixture.knownStopEntityIds.map(id => buildStopFeature({entityId: id}))
      },
      'transit-routes.json': document
    });
    assert.equal(validateTransitDocument(document), true, `${name} should pass its published schema`);
    assert.throws(
      () => validatePendingBundle(pendingSourcesDirectory(pendingRoot), {
        contractsDirectory: contractsDirectory
      }),
      undefined,
      `should reject ${name} (${rule})`
    );
  }
});

test('applyPendingChangeset with add operation assigns identity and preserves sourceMemberships', async testContext => {
  const existingStop = buildStopFeature({entityId: 'epodgorica:17', isUnnamed: true});
  const transitDocument = buildTransitDocument([existingStop.properties.entityId]);
  const pendingRoot = createPendingBundle(testContext, {
    'transport-stops.geojson': {type: 'FeatureCollection', entitySchemaVersion: 2, features: [existingStop]},
    'transit-routes.json': transitDocument
  });

  const localId = 'local:550e8400-e29b-41d4-a716-446655440000';
  const directionLocalId = 'local:44444444-4444-4444-8444-444444444444';
  const newStop = {
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.26, 42.44]},
    properties: {
      name: 'New Stop',
      'name:en': 'New Stop',
      entityId: localId
    }
  };
  const newDirection = {
    entityId: directionLocalId,
    entityVersion: `sha256:${'e'.repeat(64)}`,
    sourceMemberships: [],
    lineEntityId: transitDocument.lines[0].entityId,
    headsign: 'Airport',
    fromMunicipality: 'ME-16',
    toMunicipality: 'ME-16'
  };

  const changeset = createChangeset({
    id: 'add-stop-and-direction',
    baseHashes: {
      'transport-stops.geojson': baseHash(pendingRoot, 'transport-stops.geojson'),
      'transit-routes.json': baseHash(pendingRoot, 'transit-routes.json')
    },
    operations: [
      {
        filename: 'transport-stops.geojson',
        operation: 'add',
        reference: {localId},
        beforeFingerprint: null,
        before: null,
        after: newStop
      },
      {
        filename: 'transit-routes.json',
        operation: 'add',
        reference: {localId: directionLocalId, recordKind: 'direction'},
        beforeFingerprint: null,
        before: null,
        after: newDirection
      }
    ]
  });

  const result = applyPendingChangeset(changeset, pendingSourcesDirectory(pendingRoot), {
    mode: 'local',
    contractsDirectory: contractsDirectory
  });

  assert.equal(result.files.length, 2);
  assert.equal(result.report.applied.length, 2);
  assert.ok(result.report.applied.some(({entityId, facts}) => entityId === localId && facts.includes('name')));
  assert.ok(result.report.applied.some(({entityId}) => entityId === directionLocalId));
  assert.equal(validateMergeReport(result.report), true);

  const writtenStops = JSON.parse(fs.readFileSync(stagedSourcePath(pendingRoot, 'transport-stops.geojson')));
  const addedStop = writtenStops.features.find(f => f.properties.entityId === localId);

  assert.ok(addedStop);
  assert.equal(addedStop.properties.name, 'New Stop');
  assert.equal(addedStop.properties.entityId, localId);
  assert.ok(addedStop.properties.entityVersion.startsWith('sha256:'));
  assert.deepEqual(addedStop.properties.sourceMemberships, []);
  assert.equal('stopId' in addedStop.properties, false);

  const unnamedStop = writtenStops.features.find(f => f.properties.entityId === 'epodgorica:17');
  assert.equal('name' in unnamedStop.properties, false);
  assert.equal('name:en' in unnamedStop.properties, false);
  assert.equal('stopId' in unnamedStop.properties, false);

  const writtenTransit = JSON.parse(fs.readFileSync(stagedSourcePath(pendingRoot, 'transit-routes.json')));
  assert.ok(writtenTransit.directions.some(({entityId}) => entityId === directionLocalId));
  validatePendingBundle(pendingSourcesDirectory(pendingRoot), {
    contractsDirectory: contractsDirectory
  });
});

const scenarioGroups = [
  {name: 'Local v3 edits preserve independent facts and source lineage', testIndexes: [0, 5, 8]},
  {name: 'Conflicts are atomic before upstream changes and deletions are replayed', testIndexes: [1, 2, 3]},
  {name: 'Canonical transit identity and shared validation reject invalid data', testIndexes: [4, 6, 7]}
];

const registeredTestIndexes = scenarioGroups.flatMap(({testIndexes}) => testIndexes);
assert.equal(new Set(registeredTestIndexes).size, registeredTests.length, 'every boundary case should run once');

for (const {name, testIndexes} of scenarioGroups) {
  nodeTest(name, async scenarioContext => {
    for (const testIndex of testIndexes) {
      const currentTest = registeredTests[testIndex];
      assert.ok(currentTest, `missing boundary case at index ${testIndex}`);
      await scenarioContext.test(currentTest.name, currentTest.run);
    }
  });
}