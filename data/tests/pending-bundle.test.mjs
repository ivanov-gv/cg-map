import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {applyPendingChangeset} from '../tools/pending-bundle.mjs';
import {replayPendingCorrections} from '../tools/replay-pending-corrections.mjs';
import {
  pendingModel,
  validateCanonicalDocuments,
  validateEditorChangeset,
  validateLineageCollection,
  validatePendingBundle,
  validateTransitDocument
} from '../tools/validate-pending-data.mjs';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
const dataRoot = path.join(repositoryRoot, 'data');
const contractsDirectory = path.join(dataRoot, 'node_modules/@ivanov-gv/map-contracts');
const fixtureDirectory = path.join(dataRoot, 'tests/fixtures/pending-v6');
const ledgerFilename = 'editor-corrections.json';

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

function pendingDirectory(t) {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-map-pending-'));
  t.after(() => fs.rmSync(temporaryRoot, {recursive: true, force: true}));
  const directory = path.join(temporaryRoot, 'pending');
  fs.cpSync(fixtureDirectory, directory, {recursive: true});
  return directory;
}

function contractsDirectoryCopy(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-map-contracts-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  fs.cpSync(contractsDirectory, directory, {recursive: true});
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

function updateCanonicalFileRegistries(directory, canonicalFilenames) {
  const canonicalFilenameSet = new Set(canonicalFilenames);
  const canonicalBundleSchema = readDocument(directory, 'canonical-bundle.schema.json');
  for (const filename of Object.keys(canonicalBundleSchema.properties)) {
    if (!canonicalFilenameSet.has(filename)) delete canonicalBundleSchema.properties[filename];
  }
  for (const filename of canonicalFilenames) {
    if (!Object.hasOwn(canonicalBundleSchema.properties, filename)) {
      canonicalBundleSchema.properties[filename] = canonicalBundleSchema.properties['places.geojson'];
    }
  }
  canonicalBundleSchema.required = canonicalFilenames;
  writeDocument(directory, 'canonical-bundle.schema.json', canonicalBundleSchema);

  const editorBundleSchema = readDocument(directory, 'editor-bundle.schema.json');
  const versionSix = editorBundleSchema.oneOf.find(branch => branch.properties.version.const === 6);
  versionSix.properties.layers.items.properties.filename.enum = canonicalFilenames;
  writeDocument(directory, 'editor-bundle.schema.json', editorBundleSchema);

  const editorLayers = readDocument(directory, 'editor-layers.json');
  const layerRules = editorLayers.bundleRules['6'].layers;
  for (const filename of Object.keys(layerRules)) {
    if (!canonicalFilenameSet.has(filename)) delete layerRules[filename];
  }
  for (const filename of canonicalFilenames) {
    if (!Object.hasOwn(layerRules, filename)) layerRules[filename] = layerRules['places.geojson'];
  }
  writeDocument(directory, 'editor-layers.json', editorLayers);
}

function canonicalDocuments(directory) {
  const filenames = pendingModel(contractsDirectory).canonicalFilenames;
  return new Map(filenames.map(filename => [filename, readDocument(directory, filename)]));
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

function changesetForTimestampValidation(directory) {
  const before = placeById(directory);
  const after = {...before, properties: {...before.properties, name: 'Valid timestamp test'}};
  return makeChangeset(
    directory,
    [modifyOperation('places.geojson', before, after)],
    'timestamp-validation'
  );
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

test('a complete pending-v6 bundle passes its canonical schemas and transit checks', t => {
  const directory = pendingDirectory(t);
  assert.deepEqual(validatePendingBundle(directory, {contractsDirectory}), {stops: 2});
});

test('canonical source schemas resolve shared role facts from the Contracts inventory', () => {
  const model = pendingModel(contractsDirectory);
  const placesSchema = model.canonicalSchemas.get('places.geojson');
  const validatePlaces = model.ajv.getSchema(placesSchema.schemaId);
  const placeDocument = {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [{
      type: 'Feature',
      geometry: {type: 'Point', coordinates: [19.25, 42.43]},
      properties: {
        entityId: 'node/9001',
        entityVersion: 1,
        sourceMemberships: [{sourceEntityId: 'node/9001', sourceEntityVersion: 1}],
        kind: 'place',
        name: 'Source-schema cafe',
        amenity: 'cafe'
      }
    }]
  };

  assert.equal(validatePlaces(placeDocument), true);

  placeDocument.features[0].properties.amenity = ['cafe'];
  assert.equal(validatePlaces(placeDocument), false);
});

test('producer rejects unknown files in the selected Contracts canonical registry', t => {
  const mismatchedContracts = contractsDirectoryCopy(t);
  const canonicalBundleSchema = readDocument(mismatchedContracts, 'canonical-bundle.schema.json');
  const canonicalFilenames = [...Object.keys(canonicalBundleSchema.properties), 'unknown.geojson'];
  updateCanonicalFileRegistries(mismatchedContracts, canonicalFilenames);

  assert.throws(
    () => pendingModel(mismatchedContracts),
    /canonical v6 filename mismatch.*unexpected unknown\.geojson/
  );
});

test('producer rejects missing files in the selected Contracts canonical registry', t => {
  const mismatchedContracts = contractsDirectoryCopy(t);
  const canonicalBundleSchema = readDocument(mismatchedContracts, 'canonical-bundle.schema.json');
  const canonicalFilenames = Object.keys(canonicalBundleSchema.properties).filter(filename => filename !== 'bridges.geojson');
  updateCanonicalFileRegistries(mismatchedContracts, canonicalFilenames);

  assert.throws(
    () => pendingModel(mismatchedContracts),
    /canonical v6 filename mismatch.*missing bridges\.geojson/
  );
});

test('producer resolves transit stop IDs from bus-stop places', t => {
  const directory = pendingDirectory(t);
  const documents = canonicalDocuments(directory);

  assert.deepEqual(
    validateCanonicalDocuments(documents, {contractsDirectory}),
    {stops: 2}
  );
});

test('producer resolves transit stop IDs only from bus-stop places', t => {
  const directory = pendingDirectory(t);
  const documents = canonicalDocuments(directory);
  const places = documents.get('places.geojson');
  const nonBusStopPlace = places.features.find(({properties}) => properties.highway !== 'bus_stop');
  const routes = documents.get('transit-routes.json');
  const variant = routes.variants.find(({stops}) => stops.some(stop => typeof stop === 'string'));
  const stopIndex = variant.stops.findIndex(stop => typeof stop === 'string');
  variant.stops[stopIndex] = nonBusStopPlace.properties.entityId;

  assert.throws(
    () => validateCanonicalDocuments(documents, {contractsDirectory}),
    error => error instanceof Error && error.message.includes(nonBusStopPlace.properties.entityId)
  );

  const legacyDocuments = canonicalDocuments(directory);
  const legacyStopId = 'epodgorica:legacy';
  const legacyRoutes = legacyDocuments.get('transit-routes.json');
  for (const routeVariant of legacyRoutes.variants) {
    routeVariant.stops = routeVariant.stops.map(stop =>
      typeof stop === 'string' ? legacyStopId : stop
    );
  }
  const legacyEntityVersion = `sha256:${'c'.repeat(64)}`;
  legacyDocuments.set('transport-stops.geojson', {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [{
      type: 'Feature',
      geometry: {type: 'Point', coordinates: [19.25, 42.43]},
      properties: {
        entityId: legacyStopId,
        entityVersion: legacyEntityVersion,
        sourceMemberships: [{sourceEntityId: legacyStopId, sourceEntityVersion: legacyEntityVersion}],
        name: 'Legacy Stop'
      }
    }]
  });
  assert.throws(
    () => validateCanonicalDocuments(legacyDocuments, {contractsDirectory}),
    /unexpected document transport-stops\.geojson/
  );
});

test('producer rejects unknown extra documents', t => {
  const directory = pendingDirectory(t);
  const documents = canonicalDocuments(directory);

  documents.set('unknown.geojson', {});
  assert.throws(
    () => validateCanonicalDocuments(documents, {contractsDirectory}),
    /unexpected document unknown\.geojson/
  );
});

test('bundle schema, manifest and v6 rules must register the same canonical files', t => {
  const directory = pendingDirectory(t);
  const mismatchedContracts = contractsDirectoryCopy(t);
  const editorLayersPath = path.join(mismatchedContracts, 'editor-layers.json');
  const editorLayers = JSON.parse(fs.readFileSync(editorLayersPath, 'utf8'));
  delete editorLayers.bundleRules['6'].layers['bridges.geojson'];
  fs.writeFileSync(editorLayersPath, `${JSON.stringify(editorLayers, null, 2)}\n`);

  assert.throws(
    () => validatePendingBundle(directory, {contractsDirectory: mismatchedContracts}),
    /editor-layers\.json bundleRules\["6"\]: canonical v6 filename mismatch/
  );
});

test('pending bundle validation requires every canonical document', t => {
  const directory = pendingDirectory(t);
  fs.rmSync(path.join(directory, 'bridges.geojson'));

  assert.throws(
    () => validatePendingBundle(directory, {contractsDirectory}),
    /missing canonical document bridges\.geojson/
  );
});

test('each canonical filename selects its own schema and rejects cached properties', t => {
  const directory = pendingDirectory(t);
  const administrative = readDocument(directory, 'administrative.geojson');
  administrative.features[0].properties.cachedCountryName = 'Montenegro';
  writeDocument(directory, 'administrative.geojson', administrative);

  assert.throws(
    () => validatePendingBundle(directory, {contractsDirectory}),
    /additional|unevaluated.*properties/i
  );
});

test('canonical boundary kinds stay with their owning documents', t => {
  const directory = pendingDirectory(t);
  const administrative = readDocument(directory, 'administrative.geojson');
  administrative.features[0].properties.kind = 'sea';
  writeDocument(directory, 'administrative.geojson', administrative);
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /allowed values/);

  administrative.features[0].properties.kind = 'country';
  writeDocument(directory, 'administrative.geojson', administrative);
  const surface = readDocument(directory, 'surface.geojson');
  surface.features[0].properties.kind = 'country';
  writeDocument(directory, 'surface.geojson', surface);
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /allowed values/);
});

test('surface river links require an area geometry role', t => {
  const directory = pendingDirectory(t);
  const surface = readDocument(directory, 'surface.geojson');
  const riverArea = surface.features[0];
  riverArea.properties.kind = 'river';
  riverArea.properties.riverEntityId = 'way/203';

  const riverLineTarget = {
    type: 'Feature',
    geometry: {type: 'LineString', coordinates: [[19.25, 42.44], [19.26, 42.44]]},
    properties: {
      entityId: 'way/203',
      entityVersion: 1,
      sourceMemberships: [{sourceEntityId: 'way/203', sourceEntityVersion: 1}],
      kind: 'river'
    }
  };
  surface.features.push(riverLineTarget);
  writeDocument(directory, 'surface.geojson', surface);

  assert.deepEqual(validatePendingBundle(directory, {contractsDirectory}), {stops: 2});

  surface.features.push({
    type: 'Feature',
    geometry: {type: 'LineString', coordinates: [[19.25, 42.445], [19.26, 42.445]]},
    properties: {
      entityId: 'way/204',
      entityVersion: 1,
      sourceMemberships: [{sourceEntityId: 'way/204', sourceEntityVersion: 1}],
      kind: 'river',
      riverEntityId: riverLineTarget.properties.entityId
    }
  });
  writeDocument(directory, 'surface.geojson', surface);

  assert.throws(
    () => validatePendingBundle(directory, {contractsDirectory}),
    /riverEntityId: geometry role line does not match allowed role area/
  );
});

test('road feature roles reject geometry owned by another kind', t => {
  const invalidRoles = [
    {kind: 'street', geometry: {type: 'Point', coordinates: [19.25, 42.43]}, properties: {name: 'Wrong point'}},
    {
      kind: 'junction',
      geometry: {type: 'LineString', coordinates: [[19.25, 42.43], [19.26, 42.44]]},
      properties: {level: 0, junctionKind: 'crossing'}
    },
    {kind: 'residential', geometry: {type: 'Point', coordinates: [19.25, 42.43]}, properties: {}},
    {
      kind: 'restriction',
      geometry: {type: 'Point', coordinates: [19.255, 42.435]},
      properties: {
        restriction: 'no_left_turn',
        from: 'way/501',
        to: 'way/502',
        viaNodes: ['node/502']
      }
    }
  ];

  for (const [index, invalidRole] of invalidRoles.entries()) {
    const directory = pendingDirectory(t);
    const roads = readDocument(directory, 'roads.geojson');
    const entityId = invalidRole.kind === 'street'
      ? `way/90${index}`
      : invalidRole.kind === 'restriction' ? `relation/90${index}` : `node/90${index}`;
    roads.features.push({
      type: 'Feature',
      geometry: invalidRole.geometry,
      properties: {
        entityId,
        entityVersion: 1,
        sourceMemberships: [{sourceEntityId: entityId, sourceEntityVersion: 1}],
        kind: invalidRole.kind,
        ...invalidRole.properties
      }
    });
    writeDocument(directory, 'roads.geojson', roads);

    assert.throws(
      () => validatePendingBundle(directory, {contractsDirectory}),
      /geometry/,
      invalidRole.kind
    );
  }
});

test('road junction facts cannot be stored on a road feature', t => {
  const directory = pendingDirectory(t);
  const roads = readDocument(directory, 'roads.geojson');
  roads.features.push({
    type: 'Feature',
    geometry: {type: 'LineString', coordinates: [[19.25, 42.43], [19.26, 42.44]]},
    properties: {
      entityId: 'way/901',
      entityVersion: 1,
      sourceMemberships: [{sourceEntityId: 'way/901', sourceEntityVersion: 1}],
      kind: 'residential',
      level: 0,
      junctionKind: 'crossing'
    }
  });
  writeDocument(directory, 'roads.geojson', roads);

  assert.throws(
    () => validatePendingBundle(directory, {contractsDirectory}),
    /kind residential does not own this fact/
  );
});

test('geometryless street and restriction records validate through the full bundle', t => {
  const directory = pendingDirectory(t);
  const roads = JSON.parse(fs.readFileSync(
    path.join(repositoryRoot, 'data/tests/fixtures/pending-v6-road-graph.geojson'),
    'utf8'
  ));
  writeDocument(directory, 'roads.geojson', roads);

  const places = readDocument(directory, 'places.geojson');
  places.features[0].properties['addr:streetEntityId'] = 'derived:fixture-street';
  writeDocument(directory, 'places.geojson', places);

  assert.deepEqual(validatePendingBundle(directory, {contractsDirectory}), {stops: 2});

  const firstRoad = roads.features.find(feature => feature.properties.entityId === 'way/501');
  firstRoad.properties.streetEntityId = 'way/999';
  writeDocument(directory, 'roads.geojson', roads);
  assert.throws(
    () => validatePendingBundle(directory, {contractsDirectory}),
    /unresolved_street/
  );
});

test('cross-file references resolve to the right owner kind without geometry joins', t => {
  const directory = pendingDirectory(t);
  assert.doesNotThrow(() => validatePendingBundle(directory, {contractsDirectory}));

  const buildings = readDocument(directory, 'buildings.geojson');
  const building = buildings.features[0];
  buildings.features.push({
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.26, 42.441]},
    properties: {
      entityId: 'node/301',
      entityVersion: 1,
      sourceMemberships: [{sourceEntityId: 'node/301', sourceEntityVersion: 1}],
      kind: 'entrance',
      entrance: 'main',
      buildingEntityId: building.properties.entityId
    }
  });
  writeDocument(directory, 'buildings.geojson', buildings);

  const places = readDocument(directory, 'places.geojson');
  places.features[0].properties.buildingEntityId = 'node/301';
  writeDocument(directory, 'places.geojson', places);
  assert.throws(
    () => validatePendingBundle(directory, {contractsDirectory}),
    /unsupported kind/
  );
});

test('bridgeEntityId must resolve to a bridge owner', t => {
  const directory = pendingDirectory(t);
  const roads = readDocument(directory, 'roads.geojson');
  roads.features.push({
    type: 'Feature',
    geometry: {type: 'LineString', coordinates: [[19.2701, 42.4301], [19.2705, 42.4305]]},
    properties: {
      entityId: 'way/9001',
      entityVersion: 1,
      sourceMemberships: [{sourceEntityId: 'way/9001', sourceEntityVersion: 1}],
      kind: 'residential',
      bridge: 'yes',
      bridgeEntityId: 'way/9002'
    }
  });
  writeDocument(directory, 'roads.geojson', roads);

  const bridges = readDocument(directory, 'bridges.geojson');
  bridges.features.push({
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [[[19.27, 42.43], [19.271, 42.43], [19.271, 42.431], [19.27, 42.431], [19.27, 42.43]]]
    },
    properties: {
      entityId: 'way/9002',
      entityVersion: 1,
      sourceMemberships: [{sourceEntityId: 'way/9002', sourceEntityVersion: 1}],
      kind: 'bridge',
      method: 'traced'
    }
  });
  writeDocument(directory, 'bridges.geojson', bridges);

  assert.deepEqual(validatePendingBundle(directory, {contractsDirectory}), {stops: 2});

  const bridgeRoad = roads.features.find(feature => feature.properties.entityId === 'way/9001');
  bridgeRoad.properties.bridgeEntityId = 'way/9999';
  writeDocument(directory, 'roads.geojson', roads);
  assert.throws(
    () => validatePendingBundle(directory, {contractsDirectory}),
    /roads\.geojson\.features\[\d+\]\.properties\.bridgeEntityId: reference way\/9999 does not exist in bridges\.geojson/
  );

  bridgeRoad.properties.bridgeEntityId = 'way/9002';
  const bridgeDeck = bridges.features.find(feature => feature.properties.entityId === 'way/9002');
  bridgeDeck.properties.kind = 'not-a-bridge';
  writeDocument(directory, 'roads.geojson', roads);
  writeDocument(directory, 'bridges.geojson', bridges);
  assert.throws(
    () => validatePendingBundle(directory, {contractsDirectory}),
    /properties\/kind must be equal to constant/
  );
});

test('cross-file references reject target IDs with ambiguous kinds', t => {
  const directory = pendingDirectory(t);
  const buildings = readDocument(directory, 'buildings.geojson');
  const building = buildings.features[0];
  building.properties.entityPart = 0;
  buildings.features.push({
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.26, 42.441]},
    properties: {
      entityId: building.properties.entityId,
      entityVersion: building.properties.entityVersion,
      entityPart: 1,
      sourceMemberships: structuredClone(building.properties.sourceMemberships),
      kind: 'entrance',
      entrance: 'main',
      buildingEntityId: building.properties.entityId
    }
  });
  writeDocument(directory, 'buildings.geojson', buildings);

  assert.throws(
    () => validatePendingBundle(directory, {contractsDirectory}),
    /ambiguous/
  );
});

test('one canonical entity ID cannot be owned by two bundle files', t => {
  const directory = pendingDirectory(t);
  const greenAreas = readDocument(directory, 'green-areas.geojson');
  greenAreas.features.push({
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [[[19.27, 42.43], [19.271, 42.43], [19.271, 42.431], [19.27, 42.431], [19.27, 42.43]]]
    },
    properties: {
      entityId: 'way/300',
      entityVersion: 1,
      sourceMemberships: [{sourceEntityId: 'way/300', sourceEntityVersion: 1}],
      kind: 'park'
    }
  });
  writeDocument(directory, 'green-areas.geojson', greenAreas);

  assert.throws(
    () => validatePendingBundle(directory, {contractsDirectory}),
    /canonical entityId way\/300 is owned by multiple files/
  );
});

test('green areas may overlap water and canyon rims need no river reference', t => {
  const directory = pendingDirectory(t);
  const rims = readDocument(directory, 'canyon-rims.geojson');
  rims.features.push({
    type: 'Feature',
    geometry: {type: 'LineString', coordinates: [[19.251, 42.431], [19.252, 42.432]]},
    properties: {
      entityId: 'way/401',
      entityVersion: 1,
      sourceMemberships: [{sourceEntityId: 'way/401', sourceEntityVersion: 1}],
      kind: 'canyon-rim',
      method: 'editor-drawn'
    }
  });
  writeDocument(directory, 'canyon-rims.geojson', rims);

  assert.doesNotThrow(() => validatePendingBundle(directory, {contractsDirectory}));
});

test('local surface coverage and building ownership geometry are validated', t => {
  const directory = pendingDirectory(t);
  const surface = readDocument(directory, 'surface.geojson');
  surface.coverageExtent = [19.25, 42.43, 19.28, 42.45];
  writeDocument(directory, 'surface.geojson', surface);
  assert.throws(
    () => validatePendingBundle(directory, {contractsDirectory}),
    /uncovered_coverage/
  );

  surface.coverageExtent = [19.25, 42.43, 19.27, 42.45];
  writeDocument(directory, 'surface.geojson', surface);
  const buildings = readDocument(directory, 'buildings.geojson');
  const building = buildings.features[0];
  buildings.features.push({
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.261, 42.441]},
    properties: {
      entityId: 'node/302',
      entityVersion: 1,
      sourceMemberships: [{sourceEntityId: 'node/302', sourceEntityVersion: 1}],
      kind: 'entrance',
      entrance: 'main',
      buildingEntityId: building.properties.entityId
    }
  });
  writeDocument(directory, 'buildings.geojson', buildings);
  assert.throws(
    () => validatePendingBundle(directory, {contractsDirectory}),
    /entrance_not_on_boundary/
  );
});

test('canonical source structure accepts repeated corners and point-touching rings that GIS finds valid', t => {
  const directory = pendingDirectory(t);
  const administrative = readDocument(directory, 'administrative.geojson');
  administrative.features[0].geometry = {
    type: 'Polygon',
    coordinates: [
      [[19.2, 42.4], [19.2, 42.4], [19.4, 42.4], [19.4, 42.6], [19.2, 42.6], [19.2, 42.4]],
      [[19.25, 42.45], [19.3, 42.45], [19.3, 42.5], [19.25, 42.5], [19.25, 42.45]],
      [[19.3, 42.5], [19.35, 42.5], [19.35, 42.55], [19.3, 42.55], [19.3, 42.5]]
    ]
  };
  writeDocument(directory, 'administrative.geojson', administrative);

  assert.deepEqual(
    validateCanonicalDocuments(canonicalDocuments(directory), {contractsDirectory}),
    {stops: 2}
  );
});

test('canonical source structure rejects open rings and invalid coordinates', t => {
  const directory = pendingDirectory(t);
  const original = readDocument(directory, 'administrative.geojson');
  const openRingCases = [
    {
      name: 'an open ring',
      coordinates: [[19.2, 42.4], [19.3, 42.4], [19.3, 42.5], [19.2, 42.5]]
    },
    {
      name: 'an invalid WGS84 coordinate',
      coordinates: [[19.2, 42.4], [19.3, 42.4], [19.3, 95], [19.2, 42.5], [19.2, 42.4]]
    }
  ];

  for (const {name, coordinates} of openRingCases) {
    const administrative = structuredClone(original);
    administrative.features[0].geometry = {type: 'Polygon', coordinates: [coordinates]};
    writeDocument(directory, 'administrative.geojson', administrative);
    assert.throws(
      () => validateCanonicalDocuments(canonicalDocuments(directory), {contractsDirectory}),
      /polygon has an open or invalid ring/,
      name
    );
  }
});

test('canonical source GIS validation rejects self-crossing rings and holes outside their shell', t => {
  const directory = pendingDirectory(t);
  const original = readDocument(directory, 'administrative.geojson');
  const invalidTopologyCases = [
    {
      name: 'a self-crossing ring',
      coordinates: [
        [[19.2, 42.4], [19.3, 42.5], [19.3, 42.4], [19.2, 42.5], [19.2, 42.4]]
      ]
    },
    {
      name: 'a hole outside its shell',
      coordinates: [
        [[19.2, 42.4], [19.4, 42.4], [19.4, 42.6], [19.2, 42.6], [19.2, 42.4]],
        [[19.5, 42.4], [19.6, 42.4], [19.6, 42.5], [19.5, 42.5], [19.5, 42.4]]
      ]
    }
  ];

  for (const {name, coordinates} of invalidTopologyCases) {
    const administrative = structuredClone(original);
    administrative.features[0].geometry = {type: 'Polygon', coordinates};
    writeDocument(directory, 'administrative.geojson', administrative);
    assert.throws(
      () => validateCanonicalDocuments(canonicalDocuments(directory), {contractsDirectory}),
      /invalid_geometry/,
      name
    );
  }
});

test('changeset timestamps require valid RFC 3339 dates, times and timezones', t => {
  const directory = pendingDirectory(t);
  const changeset = changesetForTimestampValidation(directory);

  for (const createdAt of ['2026-12-03T07:27:00Z', '2024-02-29T23:59:59.125+05:30']) {
    assert.doesNotThrow(
      () => validateEditorChangeset({...changeset, createdAt}, {contractsDirectory}),
      createdAt
    );
  }

  const invalidTimestamps = [
    '2026-02-30T12:00:00Z',
    '2026-12-03T07:27:00',
    '2026-12-03T24:00:00Z',
    '2026-12-03T07:27:00+24:00',
    '2026-12-03 07:27:00Z'
  ];
  for (const createdAt of invalidTimestamps) {
    assert.throws(
      () => validateEditorChangeset({...changeset, createdAt}, {contractsDirectory}),
      /date-time/,
      createdAt
    );
  }
});

test('changeset timestamps reject trailing line terminators', t => {
  const directory = pendingDirectory(t);
  const changeset = changesetForTimestampValidation(directory);
  const createdAt = '2026-12-03T07:27:00Z\n';

  assert.throws(
    () => validateEditorChangeset({...changeset, createdAt}, {contractsDirectory}),
    /date-time/
  );
});

test('only valid UTC leap seconds pass changeset timestamp validation', t => {
  const directory = pendingDirectory(t);
  const changeset = changesetForTimestampValidation(directory);
  const validLeapSeconds = [
    '2016-12-31T23:59:60Z',
    '2017-01-01T05:29:60+05:30'
  ];
  for (const createdAt of validLeapSeconds) {
    assert.doesNotThrow(
      () => validateEditorChangeset({...changeset, createdAt}, {contractsDirectory}),
      createdAt
    );
  }

  const invalidLeapSeconds = [
    '2026-06-30T23:59:60Z',
    '2017-01-01T05:30:60+05:30',
    '2016-12-31T23:58:60Z',
    '0072-06-30T23:59:60Z'
  ];
  for (const createdAt of invalidLeapSeconds) {
    assert.throws(
      () => validateEditorChangeset({...changeset, createdAt}, {contractsDirectory}),
      /date-time/,
      createdAt
    );
  }
});

test('published schemas reject invalid place bounds, unknown place properties and invalid transit structure', t => {
  const directory = pendingDirectory(t);
  const places = readDocument(directory, 'places.geojson');
  const busStopPlace = places.features.find(({properties}) => properties.highway === 'bus_stop');
  const routes = readDocument(directory, 'transit-routes.json');

  busStopPlace.geometry.coordinates[1] = 1000;
  writeDocument(directory, 'places.geojson', places);
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /44\.1/);

  busStopPlace.geometry.coordinates[1] = 42.43;
  busStopPlace.properties.servingLines = ['6'];
  writeDocument(directory, 'places.geojson', places);
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /unevaluated properties/);

  delete busStopPlace.properties.servingLines;
  delete busStopPlace.properties.entityId;
  writeDocument(directory, 'places.geojson', places);
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /required/);

  busStopPlace.properties.entityId = 'epodgorica:17';
  const duplicateStopPlace = structuredClone(busStopPlace);
  duplicateStopPlace.properties.name = 'Second name for same stop';
  places.features.push(duplicateStopPlace);
  writeDocument(directory, 'places.geojson', places);
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /duplicate entityId or entityPart/);
  places.features.pop();
  writeDocument(directory, 'places.geojson', places);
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
  const busStopIds = new Set(transitCases.knownStopEntityIds);
  for (const {name, document} of transitCases.validDocuments) {
    assert.doesNotThrow(() => validateTransitDocument(document, {contractsDirectory, busStopIds}), name);
  }
  for (const {name, document, expectedError} of transitCases.invalidDocuments) {
    assertContractSchemaFailure(
      name,
      () => validateTransitDocument(document, {contractsDirectory, busStopIds}),
      expectedError
    );
  }
  const ruleErrors = new Map([
    ['duplicateEntityId', /duplicate entityId/],
    ['unresolvedLineReference', /line reference .*does not resolve to that kind/],
    ['unresolvedDirectionReference', /direction reference .*does not resolve to that kind/],
    ['unresolvedStopReference', /epodgorica:999 does not resolve to a bus-stop place/],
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
      () => validateTransitDocument(document, {contractsDirectory, busStopIds}),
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
  assert.throws(() => validatePendingBundle(directory, {contractsDirectory}), /line reference relation\/999 does not resolve to that kind/);

  routes.directions[0].lineEntityId = routes.lines[0].entityId;
  routes.variants[0].stops[1] = 'epodgorica:999';
  writeDocument(directory, 'transit-routes.json', routes);
  assert.throws(
    () => validatePendingBundle(directory, {contractsDirectory}),
    /epodgorica:999 does not resolve to a bus-stop place/
  );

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
  routes.timingProfiles[0].offsets = [0, 120, 240];
  writeDocument(directory, 'transit-routes.json', routes);
  assert.deepEqual(validatePendingBundle(directory, {contractsDirectory}), {stops: 2});
});

test('timing offsets count served stop IDs and preserve timing constraints', () => {
  const transitCases = readDocument(contractsDirectory, 'fixtures/transit-route-cases.json');
  const document = structuredClone(transitCases.validDocuments[0].document);
  const busStopIds = new Set(transitCases.knownStopEntityIds);
  const timing = document.timingProfiles[0];
  const validate = () => validateTransitDocument(document, {contractsDirectory, busStopIds});

  assert.doesNotThrow(validate);

  timing.offsets = [0, 120, 240, 360];
  assert.throws(validate, /offsets must align with the variant stop occurrences/);

  timing.offsets = [0, 120];
  assert.throws(validate, /offsets must align with the variant stop occurrences/);

  timing.offsets = [30, 120, 240];
  assert.throws(validate, /offsets must start at zero/);

  timing.offsets = [0, 240, 120];
  assert.throws(validate, /offsets must never decrease/);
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
  const upstreamPlace = upstreamDocument.features.find(
    ({properties}) => properties.entityId === before.properties.entityId
  );
  upstreamPlace.properties.name = 'Upstream cafe';
  upstreamPlace.properties.entityVersion = `sha256:${'c'.repeat(64)}`;
  upstreamPlace.properties.sourceMemberships = [
    {sourceEntityId: 'node/100', sourceEntityVersion: 9}
  ];
  writeDocument(directory, 'places.geojson', upstreamDocument);
  const replay = replayPendingCorrections(directory, {contractsDirectory});

  assert.equal(placeById(directory).properties.name, 'Reviewed cafe');
  assert.deepEqual(placeById(directory).properties.sourceMemberships, upstreamPlace.properties.sourceMemberships);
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
  assert.equal(restored.report.warnings[0].code, 'editorWinsOverUpstreamDeletion');
  assert.deepEqual(restored.report.warnings[0].facts, ['name']);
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

  const repeatedDelete = makeChangeset(deletedDirectory, [deleteOperation], 'repeat-delete-place');
  const localRepeat = applyPendingChangeset(repeatedDelete, deletedDirectory, {contractsDirectory});
  assert.deepEqual(localRepeat.report.warnings, []);

  const replay = replayPendingCorrections(deletedDirectory, {contractsDirectory});
  assert.equal(placeById(deletedDirectory), undefined);
  const mergeCases = readDocument(contractsDirectory, 'fixtures/patch-merge-cases.json');
  const expectedMissingTarget = mergeCases.validReports.find(({name}) =>
    name === 'an upstream object named by a patch is missing'
  ).report;
  const expectedWarnings = expectedMissingTarget.warnings.map(warning => ({
    ...warning,
    filename: 'places.geojson',
    entityId: deleted.properties.entityId
  }));
  assert.deepEqual(replay.report, {...expectedMissingTarget, warnings: expectedWarnings});
});

test('editing one part of a split source entity updates the shared version without touching other parts', t => {
  const directory = pendingDirectory(t);
  const sourceMemberships = [{sourceEntityId: 'way/700', sourceEntityVersion: 1}];
  const baseProperties = {
    entityId: 'way/700', entityVersion: 1, sourceMemberships, kind: 'rail'
  };
  const part0 = {
    type: 'Feature',
    geometry: {type: 'LineString', coordinates: [[19.25, 42.43], [19.26, 42.43]]},
    properties: {...baseProperties, entityPart: 0, name: 'Old north'}
  };
  const part1 = {
    type: 'Feature',
    geometry: {type: 'LineString', coordinates: [[19.25, 42.44], [19.26, 42.44]]},
    properties: {...baseProperties, entityPart: 1, name: 'Old south'}
  };
  writeDocument(directory, 'railways.geojson', {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [part0, part1]
  });

  const after = structuredClone(part0);
  after.properties.name = 'Reviewed north';
  applyPendingChangeset(
    makeChangeset(directory, [
      modifyOperation('railways.geojson', part0, after, {entityId: 'way/700', entityPart: 0})
    ], 'split-part-edit'),
    directory,
    {contractsDirectory}
  );

  const [updatedPart0, updatedPart1] = readDocument(directory, 'railways.geojson').features;
  assert.equal(updatedPart0.properties.name, 'Reviewed north');
  assert.equal(updatedPart1.properties.name, 'Old south');
  assert.equal(updatedPart0.properties.entityVersion, updatedPart1.properties.entityVersion);
  assert.notEqual(updatedPart0.properties.entityVersion, 1);
  assert.deepEqual(updatedPart0.properties.sourceMemberships, sourceMemberships);
  assert.deepEqual(updatedPart1.properties.sourceMemberships, sourceMemberships);
  assert.deepEqual(validatePendingBundle(directory, {contractsDirectory}), {stops: 2});
});

test('restoring one missing split part keeps the surviving part and shares one version', t => {
  const directory = pendingDirectory(t);
  const sourceMemberships = [{sourceEntityId: 'way/701', sourceEntityVersion: 1}];
  const baseProperties = {
    entityId: 'way/701', entityVersion: 1, sourceMemberships, kind: 'rail'
  };
  const part0 = {
    type: 'Feature',
    geometry: {type: 'LineString', coordinates: [[19.27, 42.43], [19.28, 42.43]]},
    properties: {...baseProperties, entityPart: 0, name: 'Old west'}
  };
  const part1 = {
    type: 'Feature',
    geometry: {type: 'LineString', coordinates: [[19.27, 42.44], [19.28, 42.44]]},
    properties: {...baseProperties, entityPart: 1, name: 'Old east'}
  };
  writeDocument(directory, 'railways.geojson', {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [part0, part1]
  });
  const reviewed = structuredClone(part0);
  reviewed.properties.name = 'Reviewed west';
  applyPendingChangeset(
    makeChangeset(directory, [
      modifyOperation('railways.geojson', part0, reviewed, {entityId: 'way/701', entityPart: 0})
    ], 'split-restore-review'),
    directory,
    {contractsDirectory}
  );

  const missingPart = readDocument(directory, 'railways.geojson');
  missingPart.features = missingPart.features.filter(feature => feature.properties.entityPart !== 0);
  const refreshedMemberships = [{sourceEntityId: 'way/701', sourceEntityVersion: 2}];
  missingPart.features[0].properties.entityVersion = `sha256:${'d'.repeat(64)}`;
  missingPart.features[0].properties.sourceMemberships = refreshedMemberships;
  writeDocument(directory, 'railways.geojson', missingPart);
  const replay = replayPendingCorrections(directory, {contractsDirectory});

  const restoredFeatures = readDocument(directory, 'railways.geojson').features;
  const restoredPart0 = restoredFeatures.find(feature => feature.properties.entityPart === 0);
  const survivingPart1 = restoredFeatures.find(feature => feature.properties.entityPart === 1);
  assert.equal(restoredPart0.properties.name, 'Reviewed west');
  assert.equal(survivingPart1.properties.name, 'Old east');
  assert.equal(restoredPart0.properties.entityVersion, survivingPart1.properties.entityVersion);
  assert.deepEqual(restoredPart0.properties.sourceMemberships, refreshedMemberships);
  assert.deepEqual(survivingPart1.properties.sourceMemberships, refreshedMemberships);
  assert.equal(replay.report.warnings[0].code, 'editorWinsOverUpstreamDeletion');
  assert.deepEqual(replay.report.warnings[0].facts, ['name']);
  assert.deepEqual(validatePendingBundle(directory, {contractsDirectory}), {stops: 2});
});

test('deleting one split part recomputes the remaining part version without changing its facts', t => {
  const directory = pendingDirectory(t);
  const sourceMemberships = [{sourceEntityId: 'way/702', sourceEntityVersion: 1}];
  const baseProperties = {
    entityId: 'way/702', entityVersion: 1, sourceMemberships, kind: 'rail'
  };
  const part0 = {
    type: 'Feature',
    geometry: {type: 'LineString', coordinates: [[19.29, 42.43], [19.3, 42.43]]},
    properties: {...baseProperties, entityPart: 0, name: 'Deleted west'}
  };
  const part1 = {
    type: 'Feature',
    geometry: {type: 'LineString', coordinates: [[19.29, 42.44], [19.3, 42.44]]},
    properties: {...baseProperties, entityPart: 1, name: 'Surviving east'}
  };
  writeDocument(directory, 'railways.geojson', {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [part0, part1]
  });

  const deleteOperation = {
    filename: 'railways.geojson',
    operation: 'delete',
    reference: {entityId: 'way/702', entityPart: 0},
    beforeFingerprint: sha256(JSON.stringify(part0)),
    before: part0,
    after: null
  };
  applyPendingChangeset(
    makeChangeset(directory, [deleteOperation], 'delete-split-part'),
    directory,
    {contractsDirectory}
  );

  const [remainingPart] = readDocument(directory, 'railways.geojson').features;
  assert.equal(remainingPart.properties.entityPart, 1);
  assert.equal(remainingPart.properties.name, 'Surviving east');
  assert.deepEqual(remainingPart.geometry, part1.geometry);
  assert.deepEqual(remainingPart.properties.sourceMemberships, sourceMemberships);
  assert.notEqual(remainingPart.properties.entityVersion, part0.properties.entityVersion);
  assert.match(remainingPart.properties.entityVersion, /^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(validatePendingBundle(directory, {contractsDirectory}), {stops: 2});
});

test('a railway cannot repeat its kind as osmTag in a pending changeset', t => {
  const directory = pendingDirectory(t);
  const before = {
    type: 'Feature',
    geometry: {type: 'LineString', coordinates: [[19.25, 42.43], [19.26, 42.43]]},
    properties: {
      entityId: 'way/703',
      entityVersion: 1,
      sourceMemberships: [{sourceEntityId: 'way/703', sourceEntityVersion: 1}],
      kind: 'rail'
    }
  };
  const railways = readDocument(directory, 'railways.geojson');
  railways.features.push(before);
  writeDocument(directory, 'railways.geojson', railways);
  const after = structuredClone(before);
  after.properties.osmTag = 'railway=rail';
  const changeset = makeChangeset(
    directory,
    [modifyOperation('railways.geojson', before, after)],
    'duplicate-rail-classification'
  );
  const originalFiles = directoryBytes(directory);

  assert.throws(
    () => applyPendingChangeset(changeset, directory, {contractsDirectory}),
    /railways\.geojson: osmTag is not editable/
  );
  assert.deepEqual(directoryBytes(directory), originalFiles);
});

test('editing one part of a split normalized transit record updates every part version', t => {
  const directory = pendingDirectory(t);
  const routes = readDocument(directory, 'transit-routes.json');
  const originalLine = routes.lines[0];
  const part0 = {...originalLine, entityPart: 0};
  const part1 = {...originalLine, entityPart: 1, name: 'Route 6 south'};
  routes.lines = [part0, part1];
  writeDocument(directory, 'transit-routes.json', routes);

  const reviewed = {...part0, name: 'Reviewed line'};
  const operation = modifyOperation(
    'transit-routes.json',
    part0,
    reviewed,
    {entityId: part0.entityId, entityPart: 0}
  );
  applyPendingChangeset(
    makeChangeset(directory, [operation], 'split-line-edit'),
    directory,
    {contractsDirectory}
  );

  const updatedLines = readDocument(directory, 'transit-routes.json').lines;
  const updatedPart0 = updatedLines.find(line => line.entityPart === 0);
  const updatedPart1 = updatedLines.find(line => line.entityPart === 1);
  assert.equal(updatedPart0.name, 'Reviewed line');
  assert.equal(updatedPart1.name, 'Route 6 south');
  assert.equal(updatedPart0.entityVersion, updatedPart1.entityVersion);
  assert.notEqual(updatedPart0.entityVersion, originalLine.entityVersion);
  assert.deepEqual(updatedPart0.sourceMemberships, originalLine.sourceMemberships);
  assert.deepEqual(updatedPart1.sourceMemberships, originalLine.sourceMemberships);
  assert.deepEqual(validatePendingBundle(directory, {contractsDirectory}), {stops: 2});
});

test('pending validation rejects transit turn positions outside WGS84 bounds', t => {
  const directory = pendingDirectory(t);
  const routes = readDocument(directory, 'transit-routes.json');
  routes.variants[0].stops = [
    'epodgorica:17',
    {turn: [19.26, 90.01]},
    'epodgorica:18',
    'epodgorica:17'
  ];
  writeDocument(directory, 'transit-routes.json', routes);

  assert.throws(
    () => validatePendingBundle(directory, {contractsDirectory}),
    /transit-routes\.json.*<= 90/i
  );
});

test('a no-op modify is refused before any file write', t => {
  const directory = pendingDirectory(t);
  const before = placeById(directory);
  const originalFiles = directoryBytes(directory);
  const changeset = makeChangeset(
    directory,
    [modifyOperation('places.geojson', before, structuredClone(before))],
    'no-op-modify'
  );
  assert.throws(
    () => applyPendingChangeset(changeset, directory, {contractsDirectory}),
    /a modify must change at least one domain fact/
  );
  assert.deepEqual(directoryBytes(directory), originalFiles);
});

test('a metadata-only deletion is not a false local conflict', t => {
  const directory = pendingDirectory(t);
  const before = placeById(directory);
  const currentDocument = readDocument(directory, 'places.geojson');
  const current = currentDocument.features.find(feature =>
    feature.properties.entityId === before.properties.entityId
  );
  current.properties.entityVersion = `sha256:${'9'.repeat(64)}`;
  current.properties.sourceMemberships = [{sourceEntityId: 'node/100', sourceEntityVersion: 9}];
  writeDocument(directory, 'places.geojson', currentDocument);

  const deleteOperation = {
    filename: 'places.geojson',
    operation: 'delete',
    reference: {entityId: before.properties.entityId},
    beforeFingerprint: sha256(JSON.stringify(before)),
    before,
    after: null
  };
  applyPendingChangeset(
    makeChangeset(directory, [deleteOperation], 'metadata-delete'),
    directory,
    {contractsDirectory}
  );
  assert.equal(placeById(directory), undefined);
});

test('replaying a local addition keeps current lineage and computes a new content version', t => {
  const directory = pendingDirectory(t);
  const localId = 'local:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const added = {
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.3, 42.4]},
    properties: {
      kind: 'place',
      name: 'Reviewed bench',
      amenity: 'bench',
      entityId: localId,
      entityVersion: `sha256:${'a'.repeat(64)}`,
      sourceMemberships: []
    }
  };
  const addOperation = {
    filename: 'places.geojson',
    operation: 'add',
    reference: {localId},
    beforeFingerprint: null,
    before: null,
    after: added
  };
  applyPendingChangeset(makeChangeset(directory, [addOperation], 'add-bench'), directory, {contractsDirectory});
  const originalLedger = ledgerBytes(directory);

  const refreshed = readDocument(directory, 'places.geojson');
  const refreshedPlace = refreshed.features.find(feature => feature.properties.entityId === localId);
  const sourceMemberships = [{
    sourceEntityId: 'epodgorica:23',
    sourceEntityVersion: `sha256:${'b'.repeat(64)}`
  }];
  refreshedPlace.properties.name = 'Upstream bench';
  refreshedPlace.properties.entityVersion = `sha256:${'c'.repeat(64)}`;
  refreshedPlace.properties.sourceMemberships = sourceMemberships;
  writeDocument(directory, 'places.geojson', refreshed);

  const replay = replayPendingCorrections(directory, {contractsDirectory});
  const replayedPlace = readDocument(directory, 'places.geojson').features.find(feature =>
    feature.properties.entityId === localId
  );
  assert.equal(replayedPlace.properties.name, 'Reviewed bench');
  assert.deepEqual(replayedPlace.properties.sourceMemberships, sourceMemberships);
  assert.notEqual(replayedPlace.properties.entityVersion, refreshedPlace.properties.entityVersion);
  assert.match(replayedPlace.properties.entityVersion, /^sha256:[a-f0-9]{64}$/);
  assert.equal(replay.report.warnings[0].code, 'editorWinsOverUpstreamChange');
  assert.deepEqual(replay.report.warnings[0].facts, ['name']);
  assert.deepEqual(ledgerBytes(directory), originalLedger);
});

test('a local deletion over an upstream change reports editorWinsOverUpstreamChange', t => {
  const directory = pendingDirectory(t);
  const before = placeById(directory);
  const deleteOperation = {
    filename: 'places.geojson',
    operation: 'delete',
    reference: {entityId: before.properties.entityId},
    beforeFingerprint: sha256(JSON.stringify(before)),
    before,
    after: null
  };
  applyPendingChangeset(
    makeChangeset(directory, [deleteOperation], 'delete-before-refresh'),
    directory,
    {contractsDirectory}
  );

  const refreshed = readDocument(directory, 'places.geojson');
  refreshed.features.push({
    ...structuredClone(before),
    properties: {
      ...before.properties,
      name: 'Upstream cafe',
      entityVersion: `sha256:${'d'.repeat(64)}`,
      sourceMemberships: [{sourceEntityId: 'node/100', sourceEntityVersion: 9}]
    }
  });
  writeDocument(directory, 'places.geojson', refreshed);

  const replay = replayPendingCorrections(directory, {contractsDirectory});
  assert.equal(placeById(directory), undefined);
  assert.equal(replay.report.warnings[0].code, 'editorWinsOverUpstreamChange');
  assert.equal(replay.report.warnings[0].blocking, false);
});

test('the packaged tools refuse to edit their own sources through a direct, descendant or symlink path', async t => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-map-published-'));
  t.after(() => fs.rmSync(temporaryRoot, {recursive: true, force: true}));
  const packageRoot = path.join(temporaryRoot, 'package');
  const packageTools = path.join(packageRoot, 'tools');
  const packageSources = path.join(packageRoot, 'sources');
  const packageDescendant = path.join(packageSources, 'nested');
  const packageAlias = path.join(packageRoot, 'sources-alias');
  fs.cpSync(path.join(repositoryRoot, 'data/tools'), packageTools, {recursive: true});
  fs.cpSync(fixtureDirectory, packageSources, {recursive: true});
  fs.symlinkSync(path.join(repositoryRoot, 'node_modules'), path.join(packageRoot, 'node_modules'), 'dir');
  fs.symlinkSync(packageSources, packageAlias, 'dir');

  const packaged = await import(pathToFileURL(path.join(packageTools, 'pending-bundle.mjs')).href);
  const before = placeById(packageSources);
  const after = {...before, properties: {...before.properties, name: 'Packaged edit'}};
  const changeset = makeChangeset(packageSources, [modifyOperation('places.geojson', before, after)], 'package-guard');
  const original = directoryBytes(packageSources);

  for (const targetDirectory of [packageSources, packageAlias]) {
    assert.throws(
      () => packaged.applyPendingChangeset(changeset, targetDirectory, {contractsDirectory}),
      /writes a pending directory, not the current source snapshot/
    );
  }
  fs.mkdirSync(packageDescendant);
  assert.throws(
    () => packaged.applyPendingChangeset(changeset, packageDescendant, {contractsDirectory}),
    /writes a pending directory, not the current source snapshot/
  );
  fs.rmSync(packageDescendant, {recursive: true});
  assert.deepEqual(directoryBytes(packageSources), original);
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
  assert.throws(
    () => applyPendingChangeset(invalid, directory, {contractsDirectory}),
    /epodgorica:999 does not resolve to a bus-stop place/
  );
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
