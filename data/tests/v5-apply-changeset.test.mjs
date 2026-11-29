import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readContract} from '../tools/contracts.mjs';
import {applyVersion5Changeset} from '../tools/v5/apply-changeset.mjs';
import {checkVersion5Files, loadVersion5Files} from '../tools/v5/checks.mjs';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const contractsDirectory = path.join(repositoryRoot, 'packages/contracts');
const fixturesDirectory = path.join(repositoryRoot, 'data/tests/fixtures/v5-checks');
const python = process.env.PYTHON || 'python3';
const reviewedAt = '2026-11-29T10:00:00.000Z';
const streetId = 'local:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const filenames = [
  'surface.geojson', 'roads.geojson', 'bridges.geojson', 'railways.geojson', 'buildings.geojson',
  'places.geojson', 'settlements.geojson', 'relief.geojson', 'canyon-rims.geojson',
  'transport-stops.geojson', 'transit-network.json', 'transit-routes.json'
];
const assignedIds = [
  'local:11111111-1111-4111-8111-111111111111',
  'local:22222222-2222-4222-8222-222222222222',
  'local:33333333-3333-4333-8333-333333333333',
  'local:44444444-4444-4444-8444-444444444444',
  'local:55555555-5555-4555-8555-555555555555',
  'local:66666666-6666-4666-8666-666666666666'
];
const [riverId, buildingId, placeId, viaRoadId, restrictionId, rimId] = assignedIds;
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const fingerprint = value => sha256(JSON.stringify(value));
const filePath = (root, filename) => path.join(root, filename);

function temporaryDirectory(testContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-map-v5-changeset-'));
  testContext.after(() => fs.rmSync(root, {recursive: true, force: true}));
  for (const filename of filenames) fs.copyFileSync(path.join(fixturesDirectory, filename), filePath(root, filename));
  return root;
}

function snapshot(root) {
  return new Map(filenames.map(filename => [filename, fs.readFileSync(filePath(root, filename))]));
}

function assertUnchanged(root, before) {
  for (const [filename, bytes] of before) assert.deepEqual(fs.readFileSync(filePath(root, filename)), bytes);
}

function readFile(root, filename) {
  return JSON.parse(fs.readFileSync(filePath(root, filename), 'utf8'));
}

function feature(root, filename, entityId) {
  const found = readFile(root, filename).features.find(item => item.properties.entityId === entityId);
  assert.ok(found, `${filename} has no ${entityId}`);
  return found;
}

function changeset(root, operations, extra = {}) {
  return {
    version: 2,
    id: 'v5-test-changeset',
    createdAt: reviewedAt,
    author: 'Test Editor',
    reason: 'Test round trip',
    bases: Object.fromEntries(filenames.map(filename =>
      [filename, sha256(fs.readFileSync(filePath(root, filename)))])),
    operations,
    ...extra
  };
}

function add(filename, localId, properties, geometry) {
  return {
    filename,
    operation: 'add',
    reference: {localId},
    beforeFingerprint: null,
    before: null,
    after: {type: 'Feature', properties, geometry}
  };
}

function edit(root, filename, entityId, change) {
  const before = feature(root, filename, entityId);
  const after = structuredClone(before);
  change(after);
  return {
    filename,
    operation: 'modify',
    reference: {entityId},
    beforeFingerprint: fingerprint(before),
    before,
    after
  };
}

function remove(root, filename, entityId) {
  const before = feature(root, filename, entityId);
  return {
    filename,
    operation: 'delete',
    reference: {entityId},
    beforeFingerprint: fingerprint(before),
    before,
    after: null
  };
}

function importOptions() {
  let next = 0;
  return {
    contractsDirectory,
    python,
    newEntityId: () => assignedIds[next++]
  };
}

function roundTripOperations(root) {
  return [
    add('surface.geojson', riverId, {kind: 'river'}, {
      type: 'LineString', coordinates: [[19.198, 42.398], [19.198, 42.399]]
    }),
    add('buildings.geojson', buildingId, {
      kind: 'building', building: 'yes', name: 'New house'
    }, {
      type: 'Polygon',
      coordinates: [[[19.206, 42.402], [19.208, 42.402], [19.208, 42.404], [19.206, 42.404], [19.206, 42.402]]]
    }),
    add('places.geojson', placeId, {
      kind: 'cafe', name: 'New cafe', buildingEntityId: buildingId, 'addr:streetEntityId': streetId
    }, {type: 'Point', coordinates: [19.207, 42.403]}),
    add('roads.geojson', viaRoadId, {
      kind: 'residential', pathClass: 'city', 'streetEntityId': streetId, startNode: 'node/3', endNode: 'node/5'
    }, {type: 'LineString', coordinates: [[19.208, 42.402], [19.21, 42.402]]}),
    add('roads.geojson', restrictionId, {
      kind: 'restriction', restriction: 'no_u_turn', from: 'way/1', to: 'way/3', viaWays: [viaRoadId]
    }, {type: 'Point', coordinates: [19.21, 42.402]}),
    add('canyon-rims.geojson', rimId, {
      height: 20, width: 10, bank: 'right', riverEntityId: riverId
    }, {type: 'LineString', coordinates: [[19.202, 42.3995], [19.206, 42.3995]]}),
    edit(root, 'buildings.geojson', 'way/30', feature => {
      feature.properties.name = 'Renamed house';
    }),
    remove(root, 'places.geojson', 'node/40')
  ];
}

test('an add, modify and delete round trip assigns identities and keeps every file valid', testContext => {
  const root = temporaryDirectory(testContext);
  const fieldItems = [{id: 'local:77777777-7777-4777-8777-777777777777', type: 'note', createdAt: reviewedAt,
    layer: 'places.geojson', note: 'finish in the editor'}];
  const summary = applyVersion5Changeset(changeset(root, roundTripOperations(root), {fieldItems}), root, importOptions());

  assert.equal(summary.operations, 8);
  assert.equal(summary.fieldItems, 1);
  assert.deepEqual(summary.addedEntityIds, assignedIds);
  assert.deepEqual(summary.files, [
    'surface.geojson', 'buildings.geojson', 'places.geojson', 'roads.geojson', 'canyon-rims.geojson'
  ]);

  assert.equal(feature(root, 'surface.geojson', riverId).properties.kind, 'river');
  const building = feature(root, 'buildings.geojson', buildingId);
  assert.equal(building.properties.name, 'New house');
  assert.match(building.properties.entityVersion, /^sha256:[a-f0-9]{64}$/u);
  assert.equal(feature(root, 'buildings.geojson', 'way/30').properties.name, 'Renamed house');
  assert.match(feature(root, 'buildings.geojson', 'way/30').properties.entityVersion, /^sha256:[a-f0-9]{64}$/u);

  const places = readFile(root, 'places.geojson').features;
  assert.equal(places.some(item => item.properties.entityId === 'node/40'), false);
  const newPlace = feature(root, 'places.geojson', placeId);
  assert.equal(newPlace.properties.buildingEntityId, buildingId);
  assert.deepEqual(feature(root, 'roads.geojson', restrictionId).properties.viaWays, [viaRoadId]);

  const rim = feature(root, 'canyon-rims.geojson', rimId).properties;
  assert.equal(rim.kind, 'rim');
  assert.equal(rim.method, 'editor-drawn');
  assert.equal(rim.riverEntityId, riverId);
  assert.match(rim.entityVersion, /^sha256:[a-f0-9]{64}$/u);

  const written = filenames.map(filename => fs.readFileSync(filePath(root, filename), 'utf8')).join('');
  assert.equal(written.includes('finish in the editor'), false);

  const rules = readContract(contractsDirectory, 'editor-layers.json').bundleRules['5'];
  assert.deepEqual(checkVersion5Files(loadVersion5Files(root, rules), {
    contractsDirectory, python, requireAllFiles: true
  }), []);
});

test('a changed base, a missing base and a forbidden operation are each refused by name', testContext => {
  const root = temporaryDirectory(testContext);
  const cases = [
    ['differs from the base', draft => {
      fs.writeFileSync(filePath(draft.root, 'bridges.geojson'), '{"changed":true}\n');
    }],
    ['has no base hash', draft => {
      delete draft.changeset.bases['railways.geojson'];
    }],
    ['a new rim must not claim kind', draft => {
      draft.changeset.operations[0].after.properties.kind = 'rim';
    }],
    ['stopId is add-only', draft => {
      draft.changeset.operations[0] = edit(draft.root, 'transport-stops.geojson', 'epodgorica:1', feature => {
        feature.properties.stopId = 'changed';
      });
    }]
  ];

  for (const [expected, prepare] of cases) {
    const draftRoot = temporaryDirectory(testContext);
    const draft = {root: draftRoot, changeset: changeset(draftRoot, [
      add('canyon-rims.geojson', rimId, {
        kind: 'rim', height: 20, riverEntityId: 'way/10'
      }, {type: 'LineString', coordinates: [[19.202, 42.3995], [19.206, 42.3995]]})
    ])};
    prepare(draft);
    const before = snapshot(draftRoot);
    assert.throws(() => applyVersion5Changeset(draft.changeset, draftRoot, importOptions()),
      new RegExp(expected, 'u'), expected);
    assertUnchanged(draftRoot, before);
  }
  assertUnchanged(root, snapshot(root));
});

test('a failed final check restores every reviewed file', testContext => {
  const root = temporaryDirectory(testContext);
  const before = snapshot(root);
  const draft = changeset(root, [edit(root, 'places.geojson', 'node/40', feature => {
    feature.properties.name = 'Not applied';
  })]);

  assert.throws(() => applyVersion5Changeset(draft, root, {
    ...importOptions(),
    checkFinalFiles: () => {
      throw new Error('injected final check failure');
    }
  }), /reviewed files restored: injected final check failure/u);
  assertUnchanged(root, before);
});

test('the importer never writes into data/sources', testContext => {
  const root = temporaryDirectory(testContext);
  const draft = changeset(root, [edit(root, 'places.geojson', 'node/40', feature => {
    feature.properties.name = 'Not applied';
  })]);
  assert.throws(() => applyVersion5Changeset(draft, path.join(repositoryRoot, 'data/sources'), importOptions()),
    /the importer writes a pending version-5 directory, not data\/sources/u);
});
