import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {applyPendingChangeset} from '../tools/pending-bundle.mjs';
import {replayPendingCorrections} from '../tools/replay-pending-corrections.mjs';
import {
  validateLineageCollection,
  validatePendingBundle,
  validateTransitDocument
} from '../tools/validate-pending-data.mjs';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
const contractsDirectory = path.join(repositoryRoot, 'packages/contracts');
const fixtureDirectory = path.join(repositoryRoot, 'data/tests/fixtures/pending-v6');
const ledgerFilename = 'editor-corrections.json';

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

function pendingDirectory(t) {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-map-pending-'));
  t.after(() => fs.rmSync(temporaryRoot, {recursive: true, force: true}));
  const directory = path.join(temporaryRoot, 'pending');
  fs.cpSync(fixtureDirectory, directory, {recursive: true});
  return directory;
}

function readDocument(directory, filename) {
  return JSON.parse(fs.readFileSync(path.join(directory, filename), 'utf8'));
}

function readBytes(directory, filename) {
  const file = path.join(directory, filename);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}

function directoryBytes(directory) {
  return new Map(fs.readdirSync(directory).map(filename => [filename, readBytes(directory, filename)]));
}

function writeDocument(directory, filename, document) {
  fs.writeFileSync(path.join(directory, filename), `${JSON.stringify(document, null, 2)}\n`);
}

function makeChangeset(directory, operations, id = 'test-changeset') {
  const filenames = [...new Set(operations.map(({filename}) => filename))];
  const bases = Object.fromEntries(filenames.map(filename => [filename, sha256(readBytes(directory, filename))]));
  return {
    version: 3,
    id,
    createdAt: '2026-12-02T00:00:00Z',
    author: 'Test editor',
    reason: 'Focused pending model test',
    bases,
    operations
  };
}

function modifyOperation(filename, before, after, reference = {entityId: before.properties?.entityId ?? before.entityId}) {
  return {
    filename,
    operation: 'modify',
    reference,
    beforeFingerprint: sha256(JSON.stringify(before)),
    before,
    after
  };
}

function addTransitOperation(localId, recordKind, after) {
  return {
    filename: 'transit-routes.json',
    operation: 'add',
    reference: {localId, recordKind},
    beforeFingerprint: null,
    before: null,
    after
  };
}

function placeById(directory, entityId = 'node/100') {
  return readDocument(directory, 'places.geojson').features.find(feature => feature.properties.entityId === entityId);
}

function ledgerBytes(directory) {
  return readBytes(directory, ledgerFilename);
}

const schemaErrorPatterns = new Map([
  ['additionalProperties', /additional properties/i],
  ['const', /equal to constant/i],
  ['minimum', /must be >=/],
  ['pattern', /match pattern/i],
  ['required', /required property/i],
  ['type', /must be/i],
  ['uniqueItems', /duplicate items/i]
]);

function assertContractSchemaFailure(name, validate, expectedError) {
  const expectedPattern = schemaErrorPatterns.get(expectedError);
  assert.ok(expectedPattern, `No assertion pattern for contract keyword ${expectedError}`);
  assert.throws(validate, expectedPattern, name);
}

test('a tiny pending-v6 bundle passes the published lineage and transit schemas', t => {
  const directory = pendingDirectory(t);
  assert.deepEqual(validatePendingBundle(directory, {contractsDirectory}), {stops: 2});
});

test('published schemas reject invalid stop bounds, unknown stop properties and invalid transit structure', t => {
  const directory = pendingDirectory(t);
  const stops = readDocument(directory, 'transport-stops.geojson');
  const routes = readDocument(directory, 'transit-routes.json');

  stops.features[0].geometry.coordinates[1] = 1000;
  writeDocument(directory, 'transport-stops.geojson', stops);
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /44\.1/);

  stops.features[0].geometry.coordinates[1] = 42.43;
  stops.features[0].properties.servingLines = ['6'];
  writeDocument(directory, 'transport-stops.geojson', stops);
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /additional properties/);

  delete stops.features[0].properties.servingLines;
  delete stops.features[0].properties.entityId;
  writeDocument(directory, 'transport-stops.geojson', stops);
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /required/);

  stops.features[0].properties.entityId = 'epodgorica:17';
  const duplicateStop = structuredClone(stops.features[0]);
  duplicateStop.properties.name = 'Second name for same stop';
  stops.features.push(duplicateStop);
  writeDocument(directory, 'transport-stops.geojson', stops);
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /duplicate canonical stop entityId/);
  stops.features.pop();
  writeDocument(directory, 'transport-stops.geojson', stops);
  routes.lines[0].network = 'flying_boat';
  writeDocument(directory, 'transit-routes.json', routes);
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /allowed values/);
});

test('lineage checks reject unsorted or duplicate source identities and inconsistent split parts', t => {
  const directory = pendingDirectory(t);
  const places = readDocument(directory, 'places.geojson');
  const feature = places.features[0];

  feature.properties.entityId = 'local:55555555-5555-4555-8555-555555555555';
  feature.properties.entityVersion = 'sha256:5555555555555555555555555555555555555555555555555555555555555555';
  feature.properties.sourceMemberships = [
    {sourceEntityId: 'way/11', sourceEntityVersion: 4},
    {sourceEntityId: 'way/10', sourceEntityVersion: 3}
  ];
  writeDocument(directory, 'places.geojson', places);
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /sorted by sourceEntityId/);

  feature.properties.sourceMemberships = [
    {sourceEntityId: 'way/10', sourceEntityVersion: 3},
    {sourceEntityId: 'way/10', sourceEntityVersion: 4}
  ];
  writeDocument(directory, 'places.geojson', places);
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /duplicate sourceEntityId/);

  feature.properties.entityId = 'way/100';
  feature.properties.entityVersion = 4;
  feature.properties.entityPart = 0;
  feature.properties.sourceMemberships = [{sourceEntityId: 'way/100', sourceEntityVersion: 4}];
  const secondPart = structuredClone(feature);
  secondPart.properties.entityPart = 1;
  secondPart.properties.sourceMemberships = [{sourceEntityId: 'way/101', sourceEntityVersion: 4}];
  places.features.push(secondPart);
  writeDocument(directory, 'places.geojson', places);
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /split entity source memberships differ/);
});

test('shared lineage and transit fixtures exercise the Data producer validators', () => {
  const lineageCases = readDocument(contractsDirectory, 'fixtures/entity-lineage-cases.json');
  const baseCollection = lineageCases.validCollections[0].collection;
  for (const {name, properties} of lineageCases.valid) {
    const collection = structuredClone(baseCollection);
    collection.features[0].properties = properties;
    assert.doesNotThrow(() => validateLineageCollection(collection, {contractsDirectory}), name);
  }
  for (const {name, properties, expectedError} of lineageCases.invalid) {
    const collection = structuredClone(baseCollection);
    collection.features[0].properties = properties;
    assertContractSchemaFailure(name, () => validateLineageCollection(collection, {contractsDirectory}), expectedError);
  }
  for (const {name, rule, properties} of lineageCases.invalidRules) {
    const collection = structuredClone(baseCollection);
    collection.features[0].properties = properties;
    const ruleErrors = new Map([
      ['uniqueSourceIdentity', /duplicate sourceEntityId/],
      ['sortedMemberships', /sourceMemberships must be sorted/]
    ]);
    assert.throws(
      () => validateLineageCollection(collection, {contractsDirectory}),
      ruleErrors.get(rule),
      name
    );
  }

  const transitCases = readDocument(contractsDirectory, 'fixtures/transit-route-cases.json');
  const stopIds = new Set(transitCases.knownStopEntityIds);
  for (const {name, document} of transitCases.validDocuments) {
    assert.doesNotThrow(() => validateTransitDocument(document, {contractsDirectory, stopIds}), name);
  }
  for (const {name, document, expectedError} of transitCases.invalidDocuments) {
    assertContractSchemaFailure(
      name,
      () => validateTransitDocument(document, {contractsDirectory, stopIds}),
      expectedError
    );
  }
  const ruleErrors = new Map([
    ['duplicateEntityId', /duplicate entityId/],
    ['unresolvedLineReference', /line reference .*does not resolve to that kind/],
    ['unresolvedDirectionReference', /direction reference .*does not resolve to that kind/],
    ['unresolvedStopReference', /stop epodgorica:999 does not exist/],
    ['offsetCountMismatch', /offsets must align with the variant stop occurrences/],
    ['offsetStartNotZero', /offsets must start at zero/],
    ['offsetDecreases', /offsets must never decrease/]
  ]);
  for (const {name, rule, document: fixtureDocument} of transitCases.ruleViolations) {
    const document = structuredClone(fixtureDocument);
    if (rule === 'offsetDecreases') {
      // The shared example also has a count mismatch; repeat a valid stop to isolate the ordering violation.
      const timing = document.timingProfiles[0];
      const variant = document.variants.find(({entityId}) => entityId === timing.variantEntityId);
      while (variant.stops.length < timing.offsets.length) variant.stops.push(variant.stops.at(-1));
    }
    assert.throws(
      () => validateTransitDocument(document, {contractsDirectory, stopIds}),
      ruleErrors.get(rule),
      name
    );
  }
});

test('pending validation refuses unsupported versions and files rather than skipping them', t => {
  const directory = pendingDirectory(t);
  const places = readDocument(directory, 'places.geojson');
  places.entitySchemaVersion = 1;
  writeDocument(directory, 'places.geojson', places);
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /entitySchemaVersion/);

  places.entitySchemaVersion = 2;
  writeDocument(directory, 'places.geojson', places);
  writeDocument(directory, 'retired-layer.geojson', {type: 'FeatureCollection', entitySchemaVersion: 2, features: []});
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /not part of the pending v6 model/);
});

test('a correction ledger is validated as a published pending document', t => {
  const directory = pendingDirectory(t);
  writeDocument(directory, ledgerFilename, {version: 1, corrections: [], ignored: true});
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /additional properties/);
});

test('transit semantic checks enforce unique IDs, references and timing alignment', t => {
  const directory = pendingDirectory(t);
  const routes = readDocument(directory, 'transit-routes.json');

  routes.directions[0].entityId = routes.directions[1].entityId;
  writeDocument(directory, 'transit-routes.json', routes);
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /duplicate entityId/);

  routes.directions[0].entityId = 'relation/200';
  routes.directions[0].lineEntityId = 'relation/999';
  writeDocument(directory, 'transit-routes.json', routes);
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /line reference relation\/999 does not resolve uniquely/);

  routes.directions[0].lineEntityId = routes.lines[0].entityId;
  routes.variants[0].stops[1] = 'epodgorica:999';
  writeDocument(directory, 'transit-routes.json', routes);
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /stop epodgorica:999 does not exist/);

  routes.variants[0].stops[1] = 'epodgorica:18';
  routes.timingProfiles[0].offsets = [0, 240];
  writeDocument(directory, 'transit-routes.json', routes);
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /offsets must align with the variant stop occurrences/);

  routes.timingProfiles[0].offsets = [0, 240, 120];
  writeDocument(directory, 'transit-routes.json', routes);
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /offsets must never decrease/);
});

test('route loops and genuine turn points remain valid ordered occurrences', t => {
  const directory = pendingDirectory(t);
  const routes = readDocument(directory, 'transit-routes.json');
  routes.variants[0].stops = ['epodgorica:17', {turn: [19.255, 42.435]}, 'epodgorica:18', 'epodgorica:17'];
  routes.timingProfiles[0].offsets = [0, 120, 240, 360];
  writeDocument(directory, 'transit-routes.json', routes);
  assert.deepEqual(validatePendingBundle(directory, {contractsDirectory}), {stops: 2});
});

test('independent facts merge despite unrelated file whitespace drift', t => {
  const directory = pendingDirectory(t);
  const before = placeById(directory);
  const first = {...before, properties: {...before.properties, name: 'Reviewed cafe'}};
  const nameChangeset = makeChangeset(directory, [modifyOperation('places.geojson', before, first)], 'name-edit');
  const second = {...before, properties: {...before.properties, phone: '+382 20 999 999'}};
  const phoneChangeset = makeChangeset(directory, [modifyOperation('places.geojson', before, second)], 'phone-edit');
  const railwayBytes = Buffer.from(' { "type": "FeatureCollection", "entitySchemaVersion": 2, "features": [] } \n');
  fs.writeFileSync(path.join(directory, 'railways.geojson'), railwayBytes);

  applyPendingChangeset(nameChangeset, directory, {contractsDirectory});
  const result = applyPendingChangeset(phoneChangeset, directory, {contractsDirectory});
  const mergedPlace = placeById(directory);

  assert.deepEqual(result.report.conflicts, []);
  assert.equal(mergedPlace.properties.name, 'Reviewed cafe');
  assert.equal(mergedPlace.properties.phone, '+382 20 999 999');
  assert.ok(mergedPlace.properties.entityVersion.startsWith('sha256:'));
  assert.deepEqual(mergedPlace.properties.sourceMemberships, before.properties.sourceMemberships);
  assert.deepEqual(readBytes(directory, 'railways.geojson'), railwayBytes);
});

test('a competing local fact conflict leaves source and correction ledger bytes unchanged', t => {
  const directory = pendingDirectory(t);
  const before = placeById(directory);
  const firstEdit = {...before, properties: {...before.properties, name: 'First review'}};
  applyPendingChangeset(
    makeChangeset(directory, [modifyOperation('places.geojson', before, firstEdit)], 'first-review'),
    directory,
    {contractsDirectory}
  );

  const originalFiles = directoryBytes(directory);
  const competingEdit = {...before, properties: {...before.properties, name: 'Second review'}};
  const changeset = makeChangeset(
    directory,
    [modifyOperation('places.geojson', before, competingEdit)],
    'second-review'
  );
  assert.throws(() => applyPendingChangeset(changeset, directory, {contractsDirectory}), error => {
    assert.match(error.message, /competing edits need review/);
    assert.deepEqual(error.report.conflicts.map(({fact}) => fact), ['name']);
    return true;
  });
  assert.deepEqual(directoryBytes(directory), originalFiles);
});

test('an upstream fact wins no conflicts: the reviewed fact replays with a schema-valid warning', t => {
  const directory = pendingDirectory(t);
  const before = placeById(directory);
  const reviewed = {...before, properties: {...before.properties, name: 'Reviewed cafe'}};
  applyPendingChangeset(
    makeChangeset(directory, [modifyOperation('places.geojson', before, reviewed)], 'reviewed-name'),
    directory,
    {contractsDirectory}
  );
  const originalLedger = ledgerBytes(directory);

  const upstreamDocument = readDocument(directory, 'places.geojson');
  upstreamDocument.features[0].properties.name = 'Upstream cafe';
  upstreamDocument.features[0].properties.entityVersion = `sha256:${'c'.repeat(64)}`;
  upstreamDocument.features[0].properties.sourceMemberships = [
    {sourceEntityId: 'node/100', sourceEntityVersion: 9}
  ];
  writeDocument(directory, 'places.geojson', upstreamDocument);
  const replay = replayPendingCorrections(directory, {contractsDirectory});

  assert.equal(placeById(directory).properties.name, 'Reviewed cafe');
  assert.deepEqual(placeById(directory).properties.sourceMemberships, upstreamDocument.features[0].properties.sourceMemberships);
  assert.equal(replay.report.warnings[0].code, 'editorWinsOverUpstreamChange');
  assert.deepEqual(replay.report.warnings[0].facts, ['name']);
  assert.equal(replay.report.warnings[0].blocking, false);
  assert.deepEqual(ledgerBytes(directory), originalLedger);
  assert.deepEqual(validatePendingBundle(directory, {contractsDirectory}), {stops: 2});
});

test('replay restores an upstream-deleted edit and keeps local deletions deleted', t => {
  const restoredDirectory = pendingDirectory(t);
  const before = placeById(restoredDirectory);
  const reviewed = {...before, properties: {...before.properties, name: 'Reviewed cafe'}};
  applyPendingChangeset(
    makeChangeset(restoredDirectory, [modifyOperation('places.geojson', before, reviewed)], 'restore-review'),
    restoredDirectory,
    {contractsDirectory}
  );
  const places = readDocument(restoredDirectory, 'places.geojson');
  places.features = places.features.filter(feature => feature.properties.entityId !== before.properties.entityId);
  writeDocument(restoredDirectory, 'places.geojson', places);

  const restored = replayPendingCorrections(restoredDirectory, {contractsDirectory});
  assert.equal(placeById(restoredDirectory).properties.name, 'Reviewed cafe');
  assert.equal(restored.report.warnings[0].code, 'upstreamObjectMissing');
  assert.equal(restored.report.warnings[0].blocking, false);

  const deletedDirectory = pendingDirectory(t);
  const deleted = placeById(deletedDirectory);
  const deleteOperation = {
    filename: 'places.geojson',
    operation: 'delete',
    reference: {entityId: deleted.properties.entityId},
    beforeFingerprint: sha256(JSON.stringify(deleted)),
    before: deleted,
    after: null
  };
  applyPendingChangeset(makeChangeset(deletedDirectory, [deleteOperation], 'delete-place'), deletedDirectory, {
    contractsDirectory
  });
  const replay = replayPendingCorrections(deletedDirectory, {contractsDirectory});
  assert.equal(placeById(deletedDirectory), undefined);
  assert.deepEqual(replay.report.warnings, []);
});

test('stable transit identities survive reordering and explicit recordKind inserts into an empty array', t => {
  const directory = pendingDirectory(t);
  const routes = readDocument(directory, 'transit-routes.json');
  const variant = routes.variants[0];
  const after = {...variant, stops: ['epodgorica:18', 'epodgorica:17', 'epodgorica:18']};
  const operation = modifyOperation('transit-routes.json', variant, after);
  const changeset = makeChangeset(directory, [operation], 'variant-edit');
  routes.directions.reverse();
  routes.variants.reverse();
  writeDocument(directory, 'transit-routes.json', routes);
  applyPendingChangeset(changeset, directory, {contractsDirectory});
  const reordered = readDocument(directory, 'transit-routes.json');
  assert.deepEqual(reordered.variants.find(({entityId}) => entityId === variant.entityId).stops, after.stops);
  assert.equal(reordered.directions[0].entityId, 'relation/201');

  const emptyLines = readDocument(directory, 'transit-routes.json');
  const originalLine = emptyLines.lines[0];
  emptyLines.lines = [];
  writeDocument(directory, 'transit-routes.json', emptyLines);
  const localId = originalLine.entityId;
  const addedLine = {...originalLine, name: 'Inserted first line'};
  const add = makeChangeset(directory, [addTransitOperation(localId, 'line', addedLine)], 'first-line');
  applyPendingChangeset(add, directory, {contractsDirectory});
  assert.equal(readDocument(directory, 'transit-routes.json').lines[0].name, 'Inserted first line');
});

test('read-only timing records and identity metadata cannot be edited', t => {
  const directory = pendingDirectory(t);
  const routes = readDocument(directory, 'transit-routes.json');
  const timing = routes.timingProfiles[0];
  const changedTiming = {...timing, offsets: [0, 130, 240]};
  const timingChangeset = makeChangeset(
    directory,
    [modifyOperation('transit-routes.json', timing, changedTiming)],
    'timing-edit'
  );
  assert.throws(() => applyPendingChangeset(timingChangeset, directory, {contractsDirectory}), /modify is not allowed/);

  const before = placeById(directory);
  const forged = {...before, properties: {...before.properties, sourceMemberships: []}};
  const metadataChangeset = makeChangeset(
    directory,
    [modifyOperation('places.geojson', before, forged)],
    'metadata-edit'
  );
  assert.throws(
    () => applyPendingChangeset(metadataChangeset, directory, {contractsDirectory, mode: 'upstream'}),
    /sourceMemberships is not editable/
  );

  const added = {
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.3, 42.4]},
    properties: {
      kind: 'cafe',
      name: 'New cafe',
      entityId: 'local:66666666-6666-4666-8666-666666666666',
      entityVersion: 'sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
      sourceMemberships: [{sourceEntityId: 'node/1', sourceEntityVersion: 1}]
    }
  };
  const add = {
    filename: 'places.geojson',
    operation: 'add',
    reference: {localId: added.properties.entityId},
    beforeFingerprint: null,
    before: null,
    after: added
  };
  assert.throws(() => applyPendingChangeset(makeChangeset(directory, [add]), directory, {contractsDirectory}),
    /new object sourceMemberships must be empty/);
});

test('invalid final data is refused before changes are accepted and staging failures roll back every byte', t => {
  const directory = pendingDirectory(t);
  const routes = readDocument(directory, 'transit-routes.json');
  const variant = routes.variants[0];
  const after = {...variant, stops: ['epodgorica:17', 'epodgorica:999']};
  const invalid = makeChangeset(directory, [modifyOperation('transit-routes.json', variant, after)], 'missing-stop');
  const sourceBefore = readBytes(directory, 'transit-routes.json');
  assert.throws(() => applyPendingChangeset(invalid, directory, {contractsDirectory}), /stop epodgorica:999 does not exist/);
  assert.deepEqual(readBytes(directory, 'transit-routes.json'), sourceBefore);
  assert.equal(ledgerBytes(directory), null);

  const place = placeById(directory);
  const edited = {...place, properties: {...place.properties, name: 'Rollback cafe'}};
  const rollbackChangeset = makeChangeset(
    directory,
    [modifyOperation('places.geojson', place, edited)],
    'rollback-test'
  );
  const originalFiles = directoryBytes(directory);
  assert.throws(
    () => applyPendingChangeset(rollbackChangeset, directory, {
      contractsDirectory,
      checkFinalData: () => { throw new Error('injected final-check failure'); }
    }),
    /reviewed files restored: injected final-check failure/
  );
  assert.deepEqual(directoryBytes(directory), originalFiles);
});