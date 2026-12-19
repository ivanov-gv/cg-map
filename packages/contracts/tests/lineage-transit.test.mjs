import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';

const contractsDirectory = new URL('../', import.meta.url);
const readJSON = relativePath => JSON.parse(readFileSync(new URL(relativePath, contractsDirectory)));

const ajv = new Ajv2020({strict: false, formats: {'date-time': /^\d{4}-\d{2}-\d{2}T/}});
for (const filename of [
  'entity-lineage.schema.json',
  'source-entities-v2.schema.json',
  'transport-stops-v2.schema.json',
  'transit-routes-v2.schema.json',
  'editor-merge-report.schema.json',
  'editor-changeset.schema.json'
]) {
  ajv.addSchema(readJSON(filename));
}

const validateLineage = ajv.getSchema('https://github.com/ivanov-gv/cg-map/contracts/entity-lineage/v2');
const validateSourceEntities = ajv.getSchema('https://github.com/ivanov-gv/cg-map/contracts/source-entities/v2');
const validateStops = ajv.getSchema('https://github.com/ivanov-gv/cg-map/contracts/transport-stops/v2');
const validateRoutes = ajv.getSchema('https://github.com/ivanov-gv/cg-map/contracts/transit-routes/v2');
const validateDirection = ajv.getSchema('https://github.com/ivanov-gv/cg-map/contracts/transit-routes/v2#/$defs/direction');
const validateMergeReport = ajv.getSchema('https://github.com/ivanov-gv/cg-map/contracts/editor-merge-report/v1');
const validateChangesetV2 = ajv.compile(readJSON('editor-changeset.schema.json'));
const validateChangesetV3 = ajv.compile(readJSON('editor-changeset-v3.schema.json'));

// A schema rejection must produce AJV errors; assert failure + error evidence for the expected rule.
function failureIsRejectedBy(validate, value, ruleKeyword) {
  const valid = validate(value);
  if (valid) return false;
  return validate.errors.some(err =>
    err.keyword === ruleKeyword ||
    err.instancePath.includes(ruleKeyword) ||
    err.schemaPath.includes(ruleKeyword) ||
    (err.params && JSON.stringify(err.params).includes(ruleKeyword))
  );
}

test('version-2 lineage requires ordered, unique source memberships', () => {
  const cases = readJSON('fixtures/entity-lineage-cases.json');
  for (const {name, properties} of cases.valid) {
    assert.equal(validateLineage(properties), true, `${name}: ${JSON.stringify(validateLineage.errors)}`);
  }
  for (const {name, properties, expectedError} of cases.invalid) {
    assert.equal(failureIsRejectedBy(validateLineage, properties, expectedError), true, name);
  }
  // invalidRules are structurally valid but violate cross-record rules enforced by Data, not JSON Schema.
  // They are documented in the fixture for Data's producer tests; contracts only tests schema validation.
});

test('version-2 source collections adopt lineage and reject version 1', () => {
  const cases = readJSON('fixtures/entity-lineage-cases.json');
  for (const {name, collection} of cases.validCollections) {
    assert.equal(validateSourceEntities(collection), true, `${name}: ${JSON.stringify(validateSourceEntities.errors)}`);
  }
  for (const {name, collection, expectedError} of cases.invalidCollections) {
    assert.equal(failureIsRejectedBy(validateSourceEntities, collection, expectedError), true, name);
  }
});

test('version-2 source collections accept a legitimate null geometry', () => {
  const collection = {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [{
      type: 'Feature',
      geometry: null,
      properties: {
        entityId: 'way/87',
        entityVersion: 1,
        sourceMemberships: [{sourceEntityId: 'way/87', sourceEntityVersion: 1}]
      }
    }]
  };

  assert.equal(validateSourceEntities(collection), true, JSON.stringify(validateSourceEntities.errors));
});

test('version-2 stops allow optional name; require a non-whitespace character when present', () => {
  const cases = readJSON('fixtures/transit-stop-cases.json');
  for (const {name, collection} of cases.validCollections) {
    assert.equal(validateStops(collection), true, `${name}: ${JSON.stringify(validateStops.errors)}`);
  }
  for (const {name, collection, expectedError} of cases.invalidCollections) {
    assert.equal(failureIsRejectedBy(validateStops, collection, expectedError), true, name);
  }
});

test('version-2 routes keep one ordered stop list per variant and reference records by identity', () => {
  const routesFixture = readJSON('fixtures/transit-route-cases.json');
  for (const {name, document} of routesFixture.validDocuments) {
    assert.equal(validateRoutes(document), true, `${name}: ${JSON.stringify(validateRoutes.errors)}`);
  }
  for (const {name, document, expectedError} of routesFixture.invalidDocuments) {
    assert.equal(failureIsRejectedBy(validateRoutes, document, expectedError), true, name);
  }
  for (const {name, path, expectedError} of routesFixture.invalidPaths) {
    const invalidDocument = structuredClone(routesFixture.validDocuments[0].document);
    invalidDocument.variants[0].path = path;

    assert.equal(failureIsRejectedBy(validateRoutes, invalidDocument, expectedError), true, name);
  }
  // ruleViolations are structurally valid but violate cross-record reference/offset rules enforced by Data.
  // They are documented in the fixture for Data's producer tests; contracts only tests schema validation.
});

test('version-2 timing offsets count served stop occurrences but not shaping points', () => {
  const routesFixture = readJSON('fixtures/transit-route-cases.json');
  const timedLoop = routesFixture.validDocuments[0].document;
  const variant = timedLoop.variants[0];
  const profile = timedLoop.timingProfiles[0];
  const servedStopOccurrences = variant.stops.filter(stop => typeof stop === 'string');
  const offsetsSchema = readJSON('transit-routes-v2.schema.json').$defs.timingProfile.properties.offsets;

  assert.deepEqual(servedStopOccurrences, ['epodgorica:17', 'epodgorica:18', 'epodgorica:17']);
  assert.equal(variant.stops.length, 4, 'one genuine shaping point is also present');
  assert.equal(profile.offsets.length, servedStopOccurrences.length);
  assert.match(offsetsSchema.description, /served stop occurrences/i);
  assert.match(offsetsSchema.description, /turn.*no offset/i);
});

test('version-2 routes reject turn positions outside WGS84 bounds', () => {
  const document = structuredClone(readJSON('fixtures/transit-route-cases.json').validDocuments[0].document);
  const turn = document.variants[0].stops.find(stop => typeof stop === 'object').turn;

  for (const invalidPosition of [[-180.01, 42.44], [180.01, 42.44], [19.26, -90.01], [19.26, 90.01]]) {
    turn.splice(0, turn.length, ...invalidPosition);
    assert.equal(validateRoutes(document), false, `rejects ${invalidPosition.join(', ')}`);
  }
});

test('version-2 directions reject retired endpoint municipality caches', () => {
  const routesFixture = readJSON('fixtures/transit-route-cases.json');
  const directionProperties = readJSON('transit-routes-v2.schema.json').$defs.direction.properties;

  for (const propertyName of routesFixture.retiredDirectionProperties) {
    assert.equal(Object.hasOwn(directionProperties, propertyName), false, `${propertyName} is retired`);

    const document = structuredClone(routesFixture.validDocuments[0].document);
    document.directions[0][propertyName] = 'ME-16';
    assert.equal(validateRoutes(document), false, `${propertyName} is not a source transit fact`);
  }
});

test('fact-level merge covers independent facts, conflicts and non-blocking warnings', () => {
  const fixture = readJSON('fixtures/patch-merge-cases.json');
  const reservedFacts = new Set(fixture.reservedFacts);
  // Version 2 stays frozen for released bundles; version 3 uses stable references and names a transit insert's array.
  for (const {name, changeset} of fixture.validChangesets.filter(c => c.changeset.version === 2)) {
    assert.equal(validateChangesetV2(changeset), true, `${name}: ${JSON.stringify(validateChangesetV2.errors)}`);
  }
  for (const {name, changeset, expectedError} of fixture.invalidChangesets.filter(c => c.changeset.version === 2)) {
    assert.equal(failureIsRejectedBy(validateChangesetV2, changeset, expectedError), true, name);
  }
  let hasDirectionAddFixture = false;
  for (const {name, changeset} of fixture.validChangesets.filter(c => c.changeset.version === 3)) {
    assert.equal(validateChangesetV3(changeset), true, `${name}: ${JSON.stringify(validateChangesetV3.errors)}`);
    const addedDirection = changeset.operations.find(({filename, operation, reference}) =>
      filename === 'transit-routes.json' && operation === 'add' && reference.recordKind === 'direction'
    );
    if (!addedDirection) continue;
    hasDirectionAddFixture = true;
    assert.equal(validateDirection(addedDirection.after), true, `${name}: ${JSON.stringify(validateDirection.errors)}`);
  }
  assert.equal(hasDirectionAddFixture, true, 'positive v3 changeset fixtures include a direction add');
  for (const {name, changeset, expectedError} of fixture.invalidChangesets.filter(c => c.changeset.version === 3)) {
    assert.equal(failureIsRejectedBy(validateChangesetV3, changeset, expectedError), true, name);
  }
  for (const {expectedFact} of fixture.refusedFacts) {
    // Schema does not validate fact semantics; these are documented for Data's merger.
    assert.ok(reservedFacts.has(expectedFact), `${expectedFact} must be reserved, not a fact`);
  }
  // mergeCases and conflict detection are Data merger behavior; contracts tests schema only.
  for (const {name, report} of fixture.validReports) {
    assert.equal(validateMergeReport(report), true, `${name}: ${JSON.stringify(validateMergeReport.errors)}`);
  }
  const warningCodes = new Set(
    fixture.validReports.flatMap(({report}) => report.warnings.map(warning => warning.code))
  );
  assert.deepEqual(
    [...warningCodes].sort(),
    ['editorWinsOverUpstreamChange', 'editorWinsOverUpstreamDeletion', 'upstreamObjectMissing']
  );
  for (const {name, report, expectedError} of fixture.invalidReports) {
    assert.equal(failureIsRejectedBy(validateMergeReport, report, expectedError), true, name);
  }
});

test('version-3 changeset filenames match the canonical version-6 bundle only', () => {
  const changesetSchema = readJSON('editor-changeset-v3.schema.json');
  const bundleSchema = readJSON('editor-bundle.schema.json');
  const bundle6 = bundleSchema.oneOf.find(branch => branch.properties.version.const === 6);
  const bundleFiles = bundle6.properties.layers.items.properties.filename.enum;
  const allowedFilenames = changesetSchema.$defs.canonicalFilename.enum;
  const validChangeset = readJSON('fixtures/patch-merge-cases.json').validChangesets.find(
    entry => entry.changeset.version === 3
  ).changeset;

  assert.equal(allowedFilenames.length, 12);
  assert.deepEqual([...allowedFilenames].sort(), [...bundleFiles].sort());
  assert.ok(validateChangesetV3(validChangeset), JSON.stringify(validateChangesetV3.errors));

  const unknownOperationFilename = structuredClone(validChangeset);
  unknownOperationFilename.operations[0].filename = 'transit-network.json';
  assert.equal(validateChangesetV3(unknownOperationFilename), false);

  const unknownBaseFilename = structuredClone(validChangeset);
  unknownBaseFilename.bases['transit-network.json'] = '0'.repeat(64);
  assert.equal(validateChangesetV3(unknownBaseFilename), false);

  const fieldItemsOnlyChangeset = {
    ...validChangeset,
    operations: [],
    bases: {'roads.geojson': '0'.repeat(64)},
    fieldItems: [{
      id: 'local:field-note',
      type: 'note',
      createdAt: '2026-12-03T10:00:00Z',
      layer: 'roads.geojson',
      target: {filename: 'roads.geojson', reference: {entityId: 'way/1'}, name: 'Road'}
    }]
  };
  assert.ok(validateChangesetV3(fieldItemsOnlyChangeset), JSON.stringify(validateChangesetV3.errors));
  fieldItemsOnlyChangeset.fieldItems[0].target.filename = 'transit-network.json';
  assert.equal(validateChangesetV3(fieldItemsOnlyChangeset), false);
});

test('version-3 changesets reject the retired transport-stops filename', () => {
  const validChangeset = readJSON('fixtures/patch-merge-cases.json').validChangesets.find(
    entry => entry.changeset.version === 3
  ).changeset;
  const stopChangeset = structuredClone(validChangeset);
  stopChangeset.operations[0].filename = 'transport-stops.geojson';

  assert.equal(validateChangesetV3(stopChangeset), false);
});

test('version-6 rules keep physical water, administration and green ownership separate', () => {
  const layers = readJSON('editor-layers.json').bundleRules['6'].layers;
  const surface = layers['surface.geojson'];
  const administrative = layers['administrative.geojson'];
  const greenAreas = layers['green-areas.geojson'];
  const physicalKinds = [
    'land', 'sea', 'lake', 'river', 'reservoir', 'pond', 'basin', 'water', 'stream', 'canal', 'ditch', 'drain'
  ];
  const nonSurfaceKinds = [
    'country', 'municipality', 'context', 'ocean', 'coastline', 'park', 'garden', 'woods', 'meadow', 'grass', 'scrub',
    'sports', 'cemetery', 'playground', 'shade', 'protected-area'
  ];

  for (const kind of physicalKinds) {
    assert.ok(surface.editableKinds.includes(kind), kind);
    assert.ok(surface.properties.kind.enum.includes(kind), kind);
  }
  for (const kind of nonSurfaceKinds) assert.equal(surface.properties.kind.enum.includes(kind), false, kind);
  assert.equal(surface.limitedKinds, undefined);
  assert.equal(surface.properties.kind.enum.includes('unassigned-water'), false);
  assert.equal(JSON.stringify(surface).includes('unassigned-water'), false);

  assert.deepEqual(administrative.properties.kind.enum, ['country', 'municipality']);
  assert.deepEqual(Object.keys(administrative.limitedKinds).sort(), ['country', 'municipality']);
  assert.ok(greenAreas.properties.kind.enum.includes('shade'));
  assert.deepEqual(greenAreas.properties.greenAreaEntityId.requiredForKinds, ['shade']);
  assert.deepEqual(greenAreas.properties.greenAreaEntityId.allowedForKinds, ['shade']);
  assert.equal(greenAreas.properties.greenAreaEntityId.reference, 'green-areas.geojson');
});
