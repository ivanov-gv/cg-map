import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import {
  buildPendingSources,
  buildTransitDocument,
  createChangeset,
  createPendingBundle,
  fingerprint,
  pendingSourcesDirectory,
  readPendingSource,
  snapshotSourceBytes,
  sha256,
  validatePendingBundle,
  applyPendingChangeset,
  replayPendingCorrections,
  contractsDirectory,
  readContractJSON,
  stagedSourcePath
} from './pending-bundle-fixtures.mjs';

const ajv = new Ajv2020({strict: false, formats: {'date-time': /^\d{4}-\d{2}-\d{2}T/}});
ajv.addSchema(readContractJSON('entity-lineage.schema.json'));
ajv.addSchema(readContractJSON('poi-roles.schema.json'));
const validatePlacesCollection = ajv.compile(readContractJSON('places-v2.schema.json'));
const validateTransitDocument = ajv.compile(readContractJSON('transit-routes-v2.schema.json'));
const validateMergeReport = ajv.compile(readContractJSON('editor-merge-report.schema.json'));
const patchMergeCases = readContractJSON('fixtures/patch-merge-cases.json');

function buildBusStopPlace(overrides = {}) {
  const entityId = overrides.entityId ?? 'epodgorica:17';
  const sourceMemberships = overrides.sourceMemberships ?? [{sourceEntityId: entityId, sourceEntityVersion: `sha256:${sha256(entityId)}`}];
  const properties = {
    entityId,
    entityVersion: overrides.entityVersion ?? `sha256:${sha256(`${entityId}:version`)}`,
    entityPart: overrides.entityPart ?? 0,
    sourceMemberships,
    kind: 'place',
    highway: 'bus_stop'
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
  const stopA = buildBusStopPlace({entityId: 'epodgorica:17', name: 'Stop A', 'name:en': 'Stop A'});
  const stopB = buildBusStopPlace({entityId: 'epodgorica:18', name: 'Stop B', 'name:en': 'Stop B'});
  const transitDocument = buildTransitDocument([stopA.properties.entityId, stopB.properties.entityId]);
  const placesCollection = {type: 'FeatureCollection', entitySchemaVersion: 2, features: [stopA, stopB]};
  const pendingRoot = createPendingBundle(testContext, buildPendingSources({placesCollection, transitDocument}));
  const sourcesDirectory = pendingSourcesDirectory(pendingRoot);

  const independentEdits = createChangeset({
    pendingRoot,
    id: 'independent-edits',
    operations: [
      {
        filename: 'places.geojson',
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

  const stopsAfterIndependentEdits = readPendingSource(pendingRoot, 'places.geojson');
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
      filename: 'places.geojson',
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
      assert.equal(conflict.filename, 'places.geojson');
      assert.equal(conflict.entityId, stopA.properties.entityId);
      assert.equal(conflict.fact, 'name');
      assert.deepEqual(conflict.changesets, ['conflicting-local-edit', 'pending-sources']);
      return true;
    }
  );
  assert.ok(conflictError);

  const bytesAfterConflict = snapshotSourceBytes(pendingRoot);
  assert.deepEqual(bytesAfterConflict, bytesBeforeConflict);
  const stopAfterConflict = readPendingSource(pendingRoot, 'places.geojson')
    .features.find(feature => feature.properties.entityId === stopA.properties.entityId);
  assert.equal(stopAfterConflict.properties.name, 'Renamed Stop A');
});

test('replay keeps reviewed facts over upstream changes and deletions and preserves stable line identity across reorder', async testContext => {
  const stopA = buildBusStopPlace({entityId: 'epodgorica:17', name: 'Stop A', 'name:en': 'Stop A'});
  const stopB = buildBusStopPlace({entityId: 'epodgorica:18', name: 'Stop B', 'name:en': 'Stop B'});
  const transitDocument = buildTransitDocument([stopA.properties.entityId, stopB.properties.entityId]);
  const placesCollection = {type: 'FeatureCollection', entitySchemaVersion: 2, features: [stopA, stopB]};
  const pendingRoot = createPendingBundle(testContext, buildPendingSources({placesCollection, transitDocument}));
  const sourcesDirectory = pendingSourcesDirectory(pendingRoot);

  const recordedEdits = createChangeset({
    pendingRoot,
    id: 'recorded-edits',
    operations: [
      {
        filename: 'places.geojson',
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
    stagedSourcePath(pendingRoot, 'places.geojson'),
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

  const replayedStops = readPendingSource(pendingRoot, 'places.geojson');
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

test('bus-stop places and typed transit inserts stay valid while producer rejects schema-bounded invalid data', async testContext => {
  const unnamedStop = buildBusStopPlace({entityId: 'epodgorica:17'});
  const transitDocument = buildTransitDocument([unnamedStop.properties.entityId]);
  const placesCollection = {type: 'FeatureCollection', entitySchemaVersion: 2, features: [unnamedStop]};
  const pendingRoot = createPendingBundle(testContext, buildPendingSources({placesCollection, transitDocument}));
  const sourcesDirectory = pendingSourcesDirectory(pendingRoot);

  const localStopId = 'local:550e8400-e29b-41d4-a716-446655440000';
  const localDirectionId = 'local:44444444-4444-4444-8444-444444444444';
  const addedStop = {
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.27, 42.45]},
    properties: {
      name: 'New Stop',
      'name:en': 'New Stop',
      entityId: localStopId,
      kind: 'place',
      highway: 'bus_stop'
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
        filename: 'places.geojson',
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

  const stopsAfterAdd = readPendingSource(pendingRoot, 'places.geojson');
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
  const validPlaces = readPendingSource(pendingRoot, 'places.geojson');
  const validTransit = readPendingSource(pendingRoot, 'transit-routes.json');
  assert.equal(validatePlacesCollection(validPlaces), true, JSON.stringify(validatePlacesCollection.errors));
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

  const latitudeOutOfBounds = structuredClone(validPlaces);
  latitudeOutOfBounds.features[0].geometry.coordinates = [19.26, 1000];
  assert.equal(validatePlacesCollection(latitudeOutOfBounds), false);
  assert.ok(
    validatePlacesCollection.errors.some(error => error.keyword === 'maximum'),
    JSON.stringify(validatePlacesCollection.errors)
  );
  const latitudeBundle = createPendingBundle(
    testContext,
    buildPendingSources({placesCollection: latitudeOutOfBounds, transitDocument: validTransit})
  );
  assert.throws(
    () => validatePendingBundle(pendingSourcesDirectory(latitudeBundle), {contractsDirectory}),
    /canonical bundle v6: \/places\.geojson\/features\/0\/geometry\/coordinates\/1 must be <= 44\.1/i
  );

  const invalidNetwork = structuredClone(validTransit);
  invalidNetwork.lines[0].network = 'flying_boat';
  assert.equal(validateTransitDocument(invalidNetwork), false);
  assert.ok(
    validateTransitDocument.errors.some(error => error.keyword === 'enum'),
    JSON.stringify(validateTransitDocument.errors)
  );
  const networkBundle = createPendingBundle(
    testContext,
    buildPendingSources({placesCollection: validPlaces, transitDocument: invalidNetwork})
  );
  assert.throws(
    () => validatePendingBundle(pendingSourcesDirectory(networkBundle), {contractsDirectory}),
    /canonical bundle v6: \/transit-routes\.json\/lines\/0\/network must be equal to one of the allowed values/i
  );
});

test('producer resolves transit stop IDs from bus-stop places', testContext => {
  const sources = buildPendingSources();
  const busStopPlace = sources['places.geojson'].features[0];
  assert.equal(busStopPlace.properties.kind, 'place');
  assert.equal(busStopPlace.properties.highway, 'bus_stop');
  assert.equal(busStopPlace.properties.sourceMemberships[0].sourceEntityId, busStopPlace.properties.entityId);

  const pendingRoot = createPendingBundle(testContext, sources);
  const sourcesDirectory = pendingSourcesDirectory(pendingRoot);
  assert.doesNotThrow(() => validatePendingBundle(sourcesDirectory, {contractsDirectory}));
});

test('producer rejects unknown transit stop IDs', testContext => {
  const sources = buildPendingSources();
  const pendingRoot = createPendingBundle(testContext, sources);
  const sourcesDirectory = pendingSourcesDirectory(pendingRoot);
  const transitDocument = readPendingSource(pendingRoot, 'transit-routes.json');
  transitDocument.variants[0].stops[1] = 'epodgorica:unknown';
  fs.writeFileSync(stagedSourcePath(pendingRoot, 'transit-routes.json'), JSON.stringify(transitDocument, null, 2) + '\n');
  assert.throws(
    () => validatePendingBundle(sourcesDirectory, {contractsDirectory}),
    /stop \d+: epodgorica:unknown does not resolve to a bus-stop place/
  );
});

test('producer rejects transit stop IDs that refer to ordinary places', testContext => {
  const sources = buildPendingSources();
  const ordinaryPlace = buildBusStopPlace({entityId: 'epodgorica:18'});
  delete ordinaryPlace.properties.highway;
  ordinaryPlace.properties.amenity = 'cafe';
  sources['places.geojson'].features.push(ordinaryPlace);
  sources['transit-routes.json'] = buildTransitDocument([ordinaryPlace.properties.entityId]);

  const pendingRoot = createPendingBundle(testContext, sources);
  const sourcesDirectory = pendingSourcesDirectory(pendingRoot);
  assert.throws(
    () => validatePendingBundle(sourcesDirectory, {contractsDirectory}),
    /stop \d+: epodgorica:18 does not resolve to a bus-stop place/
  );
});
