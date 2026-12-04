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
const validateStopCollection = ajv.compile(readContractJSON('transport-stops-v2.schema.json'));
const validateTransitDocument = ajv.compile(readContractJSON('transit-routes-v2.schema.json'));
const validateMergeReport = ajv.compile(readContractJSON('editor-merge-report.schema.json'));
const validateChangesetV3 = ajv.compile(readContractJSON('editor-changeset-v3.schema.json'));
const patchMergeCases = readContractJSON('fixtures/patch-merge-cases.json');

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const fingerprint = value => sha256(JSON.stringify(value));
const emptyCanonicalFilenames = [
  'administrative.geojson',
  'bridges.geojson',
  'buildings.geojson',
  'canyon-rims.geojson',
  'green-areas.geojson',
  'places.geojson',
  'railways.geojson',
  'relief.geojson',
  'roads.geojson',
  'settlements.geojson'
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
  assert.equal(validateChangesetV3(changeset), true, JSON.stringify(validateChangesetV3.errors));
  return changeset;
}

function buildStopFeature(overrides = {}) {
  const entityId = overrides.entityId ?? 'epodgorica:17';
  const sourceMemberships = overrides.sourceMemberships ?? [{sourceEntityId: entityId, sourceEntityVersion: `sha256:${sha256(entityId)}`}];
  const properties = {
    entityId,
    entityVersion: overrides.entityVersion ?? `sha256:${sha256(`${entityId}:version`)}`,
    entityPart: overrides.entityPart ?? 0,
    sourceMemberships
  };
  if (overrides.name !== undefined) {
    properties.name = overrides.name;
  }
  if (overrides['name:en'] !== undefined) {
    properties['name:en'] = overrides['name:en'];
  }
  return {
    type: 'Feature',
    geometry: overrides.geometry ?? {type: 'Point', coordinates: [19.26, 42.44]},
    properties
  };
}

function emptyCanonicalCollection() {
  return {type: 'FeatureCollection', entitySchemaVersion: 2, features: []};
}

// Other layers stay empty so every scenario exercises the full canonical v6 document set without borrowing live data.
function buildPendingSources(stopCollection, transitDocument) {
  const sources = Object.fromEntries(
    emptyCanonicalFilenames.map(filename => [filename, emptyCanonicalCollection()])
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
  sources['transit-routes.json'] = transitDocument;
  sources['transport-stops.geojson'] = stopCollection;
  return sources;
}

function buildTransitDocument(stopEntityIds, overrides = {}) {
  const lineId = overrides.lineEntityId ?? 'local:11111111-1111-4111-8111-111111111111';
  const directionId = overrides.directionEntityId ?? 'relation/100';
  const variantId = overrides.variantEntityId ?? 'local:22222222-2222-4222-8222-222222222222';
  const timingId = overrides.timingEntityId ?? 'local:33333333-3333-4333-8333-333333333333';
  const stops = stopEntityIds.length === 1
    ? [stopEntityIds[0], stopEntityIds[0]]
    : [stopEntityIds[0], stopEntityIds[1], stopEntityIds[0]];
  return {
    version: 2,
    retrievedAt: '2026-12-03T00:00:00Z',
    source: 'ePodgorica',
    lines: [{
      entityId: lineId,
      entityVersion: `sha256:${'b'.repeat(64)}`,
      sourceMemberships: overrides.lineSourceMemberships ?? [],
      number: '6',
      name: 'Line 6',
      network: 'bus',
      colour: '#123456',
      ...overrides.line
    }],
    directions: [{
      entityId: directionId,
      entityVersion: 12,
      sourceMemberships: overrides.directionSourceMemberships ?? [{sourceEntityId: directionId, sourceEntityVersion: 12}],
      lineEntityId: lineId,
      headsign: 'Centre',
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

function assertReportMatchesSchema(report) {
  assert.equal(validateMergeReport(report), true, JSON.stringify(validateMergeReport.errors));
}

function reportWarning(report, code) {
  const warning = report.warnings.find(candidate => candidate.code === code);
  assert.ok(warning, `expected ${code} warning, got ${JSON.stringify(report.warnings)}`);
  return warning;
}

function assertWarningSemantics(warning, fixtureName) {
  const expectedWarning = patchMergeCases.validReports
    .find(reportCase => reportCase.name === fixtureName)
    ?.report.warnings[0];
  assert.ok(expectedWarning, `missing fixture report ${fixtureName}`);
  assert.equal(warning.code, expectedWarning.code);
  assert.deepEqual(warning.facts, expectedWarning.facts);
  assert.equal(warning.blocking, expectedWarning.blocking);
}

test('local edits merge independent facts, preserve lineage, and keep a conflicting local edit atomic', async testContext => {
  const stopA = buildStopFeature({entityId: 'epodgorica:17', name: 'Stop A', 'name:en': 'Stop A'});
  const stopB = buildStopFeature({entityId: 'epodgorica:18', name: 'Stop B', 'name:en': 'Stop B'});
  const transitDocument = buildTransitDocument([stopA.properties.entityId, stopB.properties.entityId]);
  const stopCollection = {type: 'FeatureCollection', entitySchemaVersion: 2, features: [stopA, stopB]};
  const pendingRoot = createPendingBundle(testContext, buildPendingSources(stopCollection, transitDocument));
  const sourcesDirectory = pendingSourcesDirectory(pendingRoot);

  const independentEdits = createChangeset({
    pendingRoot,
    id: 'independent-edits',
    operations: [
      {
        filename: 'transport-stops.geojson',
        operation: 'modify',
        reference: {entityId: stopA.properties.entityId, entityPart: stopA.properties.entityPart},
        beforeFingerprint: fingerprint(stopA),
        before: stopA,
        after: {...stopA, properties: {...stopA.properties, name: 'Renamed Stop A'}}
      },
      {
        filename: 'transit-routes.json',
        operation: 'modify',
        reference: {entityId: transitDocument.directions[0].entityId},
        beforeFingerprint: fingerprint(transitDocument.directions[0]),
        before: transitDocument.directions[0],
        after: {...transitDocument.directions[0], headsign: 'New Centre'}
      }
    ]
  });

  const independentResult = applyPendingChangeset(independentEdits, sourcesDirectory, {
    mode: 'local',
    contractsDirectory
  });

  assertReportMatchesSchema(independentResult.report);
  assert.equal(independentResult.report.conflicts.length, 0);
  assert.equal(independentResult.report.warnings.length, 0);
  assert.equal(independentResult.report.applied.length, 2);
  assert.deepEqual(
    independentResult.report.applied.find(entry => entry.entityId === stopA.properties.entityId)?.facts,
    ['name']
  );
  assert.deepEqual(
    independentResult.report.applied.find(entry => entry.entityId === transitDocument.directions[0].entityId)?.facts,
    ['headsign']
  );

  const stopsAfterIndependentEdits = readPendingSource(pendingRoot, 'transport-stops.geojson');
  const renamedStop = stopsAfterIndependentEdits.features.find(feature => feature.properties.entityId === stopA.properties.entityId);
  assert.equal(renamedStop.properties.name, 'Renamed Stop A');
  assert.deepEqual(renamedStop.properties.sourceMemberships, stopA.properties.sourceMemberships);
  assert.match(renamedStop.properties.entityVersion, /^sha256:[0-9a-f]{64}$/);

  const transitAfterIndependentEdits = readPendingSource(pendingRoot, 'transit-routes.json');
  const editedDirection = transitAfterIndependentEdits.directions.find(direction => direction.entityId === transitDocument.directions[0].entityId);
  assert.equal(editedDirection.headsign, 'New Centre');
  assert.deepEqual(editedDirection.sourceMemberships, transitDocument.directions[0].sourceMemberships);

  validatePendingBundle(sourcesDirectory, {contractsDirectory});
  const bytesBeforeConflict = snapshotSourceBytes(pendingRoot);

  const conflictingEdit = createChangeset({
    pendingRoot,
    id: 'conflicting-local-edit',
    operations: [{
      filename: 'transport-stops.geojson',
      operation: 'modify',
      reference: {entityId: stopA.properties.entityId, entityPart: stopA.properties.entityPart},
      beforeFingerprint: fingerprint(stopA),
      before: stopA,
      after: {...stopA, properties: {...stopA.properties, name: 'Competing Name'}}
    }]
  });

  let conflictError;
  assert.throws(
    () => applyPendingChangeset(conflictingEdit, sourcesDirectory, {mode: 'local', contractsDirectory}),
    error => {
      conflictError = error;
      assert.match(error.message, /competing edits need review/);
      assert.ok(error.report, 'conflict should expose a structured report');
      assertReportMatchesSchema(error.report);
      assert.equal(error.report.conflicts.length, 1);
      const conflict = error.report.conflicts[0];
      assert.equal(conflict.filename, 'transport-stops.geojson');
      assert.equal(conflict.entityId, stopA.properties.entityId);
      assert.equal(conflict.fact, 'name');
      assert.deepEqual(conflict.changesets, ['conflicting-local-edit', 'pending-sources']);
      return true;
    }
  );
  assert.ok(conflictError);

  const bytesAfterConflict = snapshotSourceBytes(pendingRoot);
  assert.deepEqual(bytesAfterConflict, bytesBeforeConflict);
  const stopAfterConflict = readPendingSource(pendingRoot, 'transport-stops.geojson')
    .features.find(feature => feature.properties.entityId === stopA.properties.entityId);
  assert.equal(stopAfterConflict.properties.name, 'Renamed Stop A');
});

test('replay keeps reviewed facts over upstream changes and deletions and preserves stable line identity across reorder', async testContext => {
  const stopA = buildStopFeature({entityId: 'epodgorica:17', name: 'Stop A', 'name:en': 'Stop A'});
  const stopB = buildStopFeature({entityId: 'epodgorica:18', name: 'Stop B', 'name:en': 'Stop B'});
  const transitDocument = buildTransitDocument([stopA.properties.entityId, stopB.properties.entityId]);
  const stopCollection = {type: 'FeatureCollection', entitySchemaVersion: 2, features: [stopA, stopB]};
  const pendingRoot = createPendingBundle(testContext, buildPendingSources(stopCollection, transitDocument));
  const sourcesDirectory = pendingSourcesDirectory(pendingRoot);

  const recordedEdits = createChangeset({
    pendingRoot,
    id: 'recorded-edits',
    operations: [
      {
        filename: 'transport-stops.geojson',
        operation: 'modify',
        reference: {entityId: stopA.properties.entityId, entityPart: stopA.properties.entityPart},
        beforeFingerprint: fingerprint(stopA),
        before: stopA,
        after: {...stopA, properties: {...stopA.properties, name: 'Corrected Stop A'}}
      },
      {
        filename: 'transit-routes.json',
        operation: 'modify',
        reference: {entityId: transitDocument.lines[0].entityId},
        beforeFingerprint: fingerprint(transitDocument.lines[0]),
        before: transitDocument.lines[0],
        after: {...transitDocument.lines[0], name: 'Corrected Line 6'}
      }
    ]
  });

  const recordedResult = applyPendingChangeset(recordedEdits, sourcesDirectory, {
    mode: 'local',
    contractsDirectory,
    recordCorrections: true
  });
  assertReportMatchesSchema(recordedResult.report);
  validatePendingBundle(sourcesDirectory, {contractsDirectory});

  // Refresh upstream: stop A is removed, line name changes, variants keep only stop B.
  fs.writeFileSync(
    stagedSourcePath(pendingRoot, 'transport-stops.geojson'),
    JSON.stringify({
      type: 'FeatureCollection',
      entitySchemaVersion: 2,
      features: [{...stopB, properties: {...stopB.properties, name: 'Upstream Stop B'}}]
    }, null, 2) + '\n'
  );
  fs.writeFileSync(
    stagedSourcePath(pendingRoot, 'transit-routes.json'),
    JSON.stringify(
      buildTransitDocument([stopB.properties.entityId], {line: {name: 'Upstream Line 6'}}),
      null,
      2
    ) + '\n'
  );

  const replayResult = replayPendingCorrections(sourcesDirectory, {contractsDirectory});
  assertReportMatchesSchema(replayResult.report);
  validatePendingBundle(sourcesDirectory, {contractsDirectory});

  const upstreamChangeWarning = reportWarning(replayResult.report, 'editorWinsOverUpstreamChange');
  assertWarningSemantics(upstreamChangeWarning, 'a local edit wins over an upstream change');
  assert.equal(upstreamChangeWarning.entityId, transitDocument.lines[0].entityId);

  const deletionWarning = reportWarning(replayResult.report, 'editorWinsOverUpstreamDeletion');
  assertWarningSemantics(deletionWarning, 'a local edit wins over an upstream deletion');
  assert.equal(deletionWarning.entityId, stopA.properties.entityId);

  const replayedStops = readPendingSource(pendingRoot, 'transport-stops.geojson');
  const restoredStop = replayedStops.features.find(feature => feature.properties.entityId === stopA.properties.entityId);
  assert.ok(restoredStop, 'reviewed stop should be restored after upstream deletion');
  assert.equal(restoredStop.properties.name, 'Corrected Stop A');
  assert.deepEqual(restoredStop.properties.sourceMemberships, stopA.properties.sourceMemberships);

  const replayedTransit = readPendingSource(pendingRoot, 'transit-routes.json');
  const replayedLine = replayedTransit.lines.find(line => line.entityId === transitDocument.lines[0].entityId);
  assert.equal(replayedLine.name, 'Corrected Line 6');

  // Move the edited line to index 1 so replay finds it by entityId, not array index.
  const reorderedTransit = buildTransitDocument(
    [stopA.properties.entityId, stopB.properties.entityId],
    {line: {name: 'Upstream Line 6'}}
  );
  const foreignLine = {
    entityId: 'local:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    entityVersion: `sha256:${'1'.repeat(64)}`,
    sourceMemberships: [],
    number: 'X',
    name: 'Unrelated Line',
    network: 'bus'
  };
  reorderedTransit.lines = [foreignLine, reorderedTransit.lines[0]];
  reorderedTransit.directions = [
    {...reorderedTransit.directions[0], entityId: 'relation/101', entityVersion: 13, headsign: 'Other', sourceMemberships: [{sourceEntityId: 'relation/101', sourceEntityVersion: 13}]},
    {...reorderedTransit.directions[0], entityId: 'relation/100', headsign: 'Centre'}
  ];
  reorderedTransit.variants = [
    {
      ...reorderedTransit.variants[0],
      entityId: 'local:22222222-2222-4222-8222-222222222223',
      entityVersion: `sha256:${'e'.repeat(64)}`,
      directionEntityId: 'relation/101',
      stops: [stopA.properties.entityId, stopB.properties.entityId, stopA.properties.entityId]
    },
    {
      ...reorderedTransit.variants[0],
      entityId: 'local:22222222-2222-4222-8222-222222222222',
      directionEntityId: 'relation/100',
      stops: [stopA.properties.entityId, stopB.properties.entityId, stopA.properties.entityId]
    }
  ];
  reorderedTransit.timingProfiles = [
    {
      ...reorderedTransit.timingProfiles[0],
      entityId: 'local:33333333-3333-4333-8333-333333333334',
      entityVersion: `sha256:${'f'.repeat(64)}`,
      variantEntityId: 'local:22222222-2222-4222-8222-222222222223',
      offsets: [0, 120, 240]
    },
    {
      ...reorderedTransit.timingProfiles[0],
      entityId: 'local:33333333-3333-4333-8333-333333333333',
      variantEntityId: 'local:22222222-2222-4222-8222-222222222222',
      offsets: [0, 120, 240]
    }
  ];
  fs.writeFileSync(stagedSourcePath(pendingRoot, 'transit-routes.json'), JSON.stringify(reorderedTransit, null, 2) + '\n');

  const replayAfterReorder = replayPendingCorrections(sourcesDirectory, {contractsDirectory});
  assertReportMatchesSchema(replayAfterReorder.report);
  validatePendingBundle(sourcesDirectory, {contractsDirectory});

  const transitAfterReorder = readPendingSource(pendingRoot, 'transit-routes.json');
  assert.equal(transitAfterReorder.lines[0].entityId, foreignLine.entityId);
  assert.equal(transitAfterReorder.lines[0].name, 'Unrelated Line');
  const renamedLine = transitAfterReorder.lines.find(line => line.entityId === transitDocument.lines[0].entityId);
  assert.equal(transitAfterReorder.lines[1].entityId, transitDocument.lines[0].entityId);
  assert.equal(renamedLine.name, 'Corrected Line 6');
  assert.equal(transitAfterReorder.variants[0].stops[0], stopA.properties.entityId);
  assert.equal(validateTransitDocument(transitAfterReorder), true, JSON.stringify(validateTransitDocument.errors));
});

test('canonical stops and typed transit inserts stay valid while producer rejects schema-bounded invalid data', async testContext => {
  const unnamedStop = buildStopFeature({entityId: 'epodgorica:17'});
  const transitDocument = buildTransitDocument([unnamedStop.properties.entityId]);
  const stopCollection = {type: 'FeatureCollection', entitySchemaVersion: 2, features: [unnamedStop]};
  const pendingRoot = createPendingBundle(testContext, buildPendingSources(stopCollection, transitDocument));
  const sourcesDirectory = pendingSourcesDirectory(pendingRoot);

  const localStopId = 'local:550e8400-e29b-41d4-a716-446655440000';
  const localDirectionId = 'local:44444444-4444-4444-8444-444444444444';
  const addedStop = {
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.27, 42.45]},
    properties: {
      name: 'New Stop',
      'name:en': 'New Stop',
      entityId: localStopId
    }
  };
  const addedDirection = {
    entityId: localDirectionId,
    entityVersion: `sha256:${'e'.repeat(64)}`,
    sourceMemberships: [],
    lineEntityId: transitDocument.lines[0].entityId,
    headsign: 'Airport'
  };

  const addChangeset = createChangeset({
    pendingRoot,
    id: 'add-stop-and-direction',
    operations: [
      {
        filename: 'transport-stops.geojson',
        operation: 'add',
        reference: {localId: localStopId},
        beforeFingerprint: null,
        before: null,
        after: addedStop
      },
      {
        filename: 'transit-routes.json',
        operation: 'add',
        reference: {localId: localDirectionId, recordKind: 'direction'},
        beforeFingerprint: null,
        before: null,
        after: addedDirection
      }
    ]
  });

  const addResult = applyPendingChangeset(addChangeset, sourcesDirectory, {mode: 'local', contractsDirectory});
  assertReportMatchesSchema(addResult.report);
  assert.equal(addResult.report.conflicts.length, 0);

  const stopsAfterAdd = readPendingSource(pendingRoot, 'transport-stops.geojson');
  const createdStop = stopsAfterAdd.features.find(feature => feature.properties.entityId === localStopId);
  assert.ok(createdStop);
  assert.equal(createdStop.properties.name, 'New Stop');
  assert.match(createdStop.properties.entityVersion, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(createdStop.properties.sourceMemberships, []);
  assert.equal('stopId' in createdStop.properties, false);

  const preservedUnnamedStop = stopsAfterAdd.features.find(feature => feature.properties.entityId === unnamedStop.properties.entityId);
  assert.equal('name' in preservedUnnamedStop.properties, false);
  assert.equal('name:en' in preservedUnnamedStop.properties, false);
  assert.equal('stopId' in preservedUnnamedStop.properties, false);

  const transitAfterAdd = readPendingSource(pendingRoot, 'transit-routes.json');
  assert.ok(transitAfterAdd.directions.some(direction => direction.entityId === localDirectionId));
  validatePendingBundle(sourcesDirectory, {contractsDirectory});

  // Bounded producer/contract rejection: valid control passes, invalid documents are rejected by schema and by Data.
  const validStops = readPendingSource(pendingRoot, 'transport-stops.geojson');
  const validTransit = readPendingSource(pendingRoot, 'transit-routes.json');
  assert.equal(validateStopCollection(validStops), true, JSON.stringify(validateStopCollection.errors));
  assert.equal(validateTransitDocument(validTransit), true, JSON.stringify(validateTransitDocument.errors));

  const createdDirection = validTransit.directions.find(direction => direction.entityId === localDirectionId);
  assert.ok(createdDirection);
  const bytesBeforeRetiredEdits = snapshotSourceBytes(pendingRoot);
  for (const retiredField of ['fromMunicipality', 'toMunicipality']) {
    const retiredFieldChangeset = createChangeset({
      pendingRoot,
      id: `reject-${retiredField}`,
      operations: [{
        filename: 'transit-routes.json',
        operation: 'modify',
        reference: {entityId: createdDirection.entityId},
        beforeFingerprint: fingerprint(createdDirection),
        before: createdDirection,
        after: {...createdDirection, [retiredField]: 'ME-16'}
      }]
    });
    assert.throws(
      () => applyPendingChangeset(retiredFieldChangeset, sourcesDirectory, {mode: 'local', contractsDirectory}),
      new RegExp(`${retiredField} is not editable for direction`)
    );
  }
  assert.deepEqual(snapshotSourceBytes(pendingRoot), bytesBeforeRetiredEdits);

  const latitudeOutOfBounds = structuredClone(validStops);
  latitudeOutOfBounds.features[0].geometry.coordinates = [19.26, 1000];
  assert.equal(validateStopCollection(latitudeOutOfBounds), false);
  assert.ok(
    validateStopCollection.errors.some(error => error.keyword === 'maximum'),
    JSON.stringify(validateStopCollection.errors)
  );
  const latitudeBundle = createPendingBundle(testContext, buildPendingSources(latitudeOutOfBounds, validTransit));
  assert.throws(
    () => validatePendingBundle(pendingSourcesDirectory(latitudeBundle), {contractsDirectory}),
    /canonical bundle v6: \/transport-stops\.geojson\/features\/0\/geometry\/coordinates\/1 must be <= 44\.1/i
  );

  const invalidNetwork = structuredClone(validTransit);
  invalidNetwork.lines[0].network = 'flying_boat';
  assert.equal(validateTransitDocument(invalidNetwork), false);
  assert.ok(
    validateTransitDocument.errors.some(error => error.keyword === 'enum'),
    JSON.stringify(validateTransitDocument.errors)
  );
  const networkBundle = createPendingBundle(testContext, buildPendingSources(validStops, invalidNetwork));
  assert.throws(
    () => validatePendingBundle(pendingSourcesDirectory(networkBundle), {contractsDirectory}),
    /canonical bundle v6: \/transit-routes\.json\/lines\/0\/network must be equal to one of the allowed values/i
  );
});
