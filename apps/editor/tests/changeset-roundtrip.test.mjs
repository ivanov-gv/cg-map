import test from 'node:test';
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {applyPendingChangeset} from '@ivanov-gv/map-data/tools/pending-bundle.mjs';
import {validateEditorChangeset} from '@ivanov-gv/map-data/tools/validate-pending-data.mjs';
import {buildChangeset} from '../src/editing/changeset.js';
import {createMapDataClient} from '../src/data-client/map-data.js';
import {EditSession} from '../src/editing/edit-session.js';
import {pinnedContractsRoot} from './pinned-contracts.mjs';
import {pinnedDataRoot} from './pinned-data.mjs';
import {operationProblem} from '../src/layers/shared/layer-rules.js';

const editorRoot = fileURLToPath(new URL('../', import.meta.url));
const repositoryRoot = path.resolve(editorRoot, '../..');
let editorBundle;

function artifactRequest(url) {
  const filename = fileURLToPath(url);
  if (!fileSystem.existsSync(filename)) return {ok: false, status: 404};
  return {
    ok: true,
    status: 200,
    json: async () => JSON.parse(fileSystem.readFileSync(filename, 'utf8')),
    arrayBuffer: async () => fileSystem.readFileSync(filename)
  };
}

async function readEditorBundle() {
  if (editorBundle) return editorBundle;
  const artifactDirectory = path.join(repositoryRoot, 'dist/editor');
  const baseURL = pathToFileURL(`${artifactDirectory}${path.sep}`).href;
  const client = createMapDataClient({baseURL, request: artifactRequest});
  const {manifest, collections, rules} = await client.loadEditorBundle();
  const sources = new Map(manifest.layers.map(metadata => [
    metadata.filename,
    {metadata, collection: collections.get(metadata.filename)}
  ]));
  editorBundle = {sources, rules, manifest};
  return editorBundle;
}

function operationFor(filename, operation, feature, after) {
  return {
    filename,
    operation,
    reference: {entityId: feature.properties.entityId},
    before: feature,
    after
  };
}

test('a saved building with visibility override 99 is refused by name without changing the map', async () => {
  const {sources, rules} = await readEditorBundle();
  const levels = new Set([1, 2, 3, 4, 5]);
  const buildings = sources.get('buildings.geojson').collection.features;
  const buildingIndex = buildings.findIndex(({properties}) =>
    properties.kind === 'building' && properties.visibilityOverride === undefined
  );
  assert.notEqual(buildingIndex, -1);

  const originalBuilding = buildings[buildingIndex];
  const session = new EditSession(sources);
  const invalidBuilding = {...originalBuilding, properties: {...originalBuilding.properties, visibilityOverride: 99}};
  session.recordEdit('buildings.geojson', String(buildingIndex), invalidBuilding);
  const envelope = {
    id: 'editor-invalid-visibility-test',
    createdAt: '2026-12-01T10:00:00.000Z',
    author: 'Editor test',
    reason: 'Refuse an invalid visibility override'
  };

  await assert.rejects(
    buildChangeset(session, sources, envelope, rules, levels),
    error => error.message.includes('visibilityOverride')
  );
  assert.equal(session.workingFeature('buildings.geojson', String(buildingIndex)).properties.visibilityOverride, 99);
  assert.deepEqual(buildings[buildingIndex], originalBuilding);
});

test('an empty place name is rejected by the pinned property rule', async () => {
  const {sources, rules} = await readEditorBundle();
  const levels = new Set([1, 2, 3, 4, 5]);
  const places = sources.get('places.geojson').collection.features;
  const place = places.find(({properties}) => typeof properties.name === 'string' && properties.name.length > 0);
  assert.ok(place);
  const after = {...place, properties: {...place.properties, name: ''}};
  assert.equal(operationProblem(operationFor('places.geojson', 'modify', place, after), rules, levels), 'name must be nonempty text');
});

test('v3 add, modify and delete operations apply to a scratch copy of pinned sources', async t => {
  const {sources, rules, manifest} = await readEditorBundle();
  const levels = new Set([1, 2, 3, 4, 5]);
  const places = sources.get('places.geojson').collection.features;
  const modifyIndex = places.findIndex(feature => {
    if (typeof feature.properties.name !== 'string' || feature.properties.name.length === 0) return false;
    const after = {...feature, properties: {...feature.properties, name: `${feature.properties.name} reviewed`}};
    return operationProblem(operationFor('places.geojson', 'modify', feature, after), rules, levels) === null;
  });
  const deleteIndex = places.findIndex((feature, index) =>
    index !== modifyIndex && operationProblem(
      operationFor('places.geojson', 'delete', feature, null),
      rules,
      levels
    ) === null
  );
  assert.notEqual(modifyIndex, -1);
  assert.notEqual(deleteIndex, -1);

  const envelope = {
    id: 'editor-roundtrip-test',
    createdAt: '2026-12-01T10:00:00.000Z',
    author: 'Editor test',
    reason: 'Changeset round-trip'
  };
  const session = new EditSession(sources);
  const existingPlace = places[modifyIndex];
  const editedPlace = {
    ...existingPlace,
    properties: {...existingPlace.properties, name: `${existingPlace.properties.name} reviewed`}
  };
  session.recordEdit('places.geojson', String(modifyIndex), editedPlace);
  session.recordEdit('places.geojson', String(deleteIndex), null);

  const localId = `local:${randomUUID()}`;
  const addedPlace = {
    type: 'Feature',
    properties: {
      id: localId,
      source: rules.localPlaceSource,
      kind: 'place',
      name: 'Local test cafe',
      amenity: 'cafe'
    },
    geometry: existingPlace.geometry
  };
  session.recordEdit('places.geojson', localId, addedPlace);

  const changeset = await buildChangeset(session, sources, envelope, rules, levels);
  assert.deepEqual(changeset.operations.map(({operation}) => operation).sort(), ['add', 'delete', 'modify']);
  const addedOperation = changeset.operations.find(({operation}) => operation === 'add');
  assert.equal(addedOperation.reference.localId, localId);
  assert.equal('id' in addedOperation.after.properties, false);
  assert.equal('source' in addedOperation.after.properties, false);
  validateEditorChangeset(changeset, {contractsDirectory: pinnedContractsRoot});

  const scratchRoot = fileSystem.mkdtempSync(path.join(os.tmpdir(), 'editor-changeset-roundtrip-'));
  const scratchSources = path.join(scratchRoot, 'sources');
  fileSystem.mkdirSync(scratchSources, {recursive: true});
  for (const {filename} of manifest.layers) {
    fileSystem.copyFileSync(path.join(pinnedDataRoot, 'sources', filename), path.join(scratchSources, filename));
  }
  t.after(() => fileSystem.rmSync(scratchRoot, {recursive: true, force: true}));

  const result = applyPendingChangeset(changeset, scratchSources, {
    contractsDirectory: pinnedContractsRoot,
    recordCorrections: false
  });
  assert.deepEqual(result.files, ['places.geojson']);
  const savedPlaces = JSON.parse(fileSystem.readFileSync(path.join(scratchSources, 'places.geojson'), 'utf8'));
  const savedByEntityId = new Map(savedPlaces.features.map(feature => [feature.properties.entityId, feature]));
  assert.equal(savedByEntityId.get(existingPlace.properties.entityId).properties.name, editedPlace.properties.name);
  assert.equal(savedByEntityId.has(places[deleteIndex].properties.entityId), false);
  assert.equal(savedByEntityId.get(localId).properties.name, 'Local test cafe');
});