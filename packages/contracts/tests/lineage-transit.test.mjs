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
  // ruleViolations are structurally valid but violate cross-record reference/offset rules enforced by Data.
  // They are documented in the fixture for Data's producer tests; contracts only tests schema validation.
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
  for (const {name, changeset} of fixture.validChangesets.filter(c => c.changeset.version === 3)) {
    assert.equal(validateChangesetV3(changeset), true, `${name}: ${JSON.stringify(validateChangesetV3.errors)}`);
  }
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

test('version-6 administrative water schema allows lake/water kinds and rejects sea/unassigned-water in editableKinds', () => {
  const surface = readJSON('editor-layers.json').bundleRules['6'].layers['surface.geojson'];
  const allowedGapKinds = ['lake', 'river', 'reservoir', 'pond', 'basin', 'water', 'stream', 'canal', 'ditch', 'drain'];
  for (const kind of allowedGapKinds) {
    assert.ok(surface.editableKinds.includes(kind), kind);
    assert.ok(surface.properties.kind.enum.includes(kind), kind);
  }
  assert.ok(Object.hasOwn(surface.limitedKinds, 'sea'));
  assert.equal(surface.editableKinds.includes('sea'), false);
  assert.equal(surface.properties.kind.enum.includes('unassigned-water'), false);
  assert.equal(Object.hasOwn(surface.limitedKinds, 'unassigned-water'), false);
  assert.equal(JSON.stringify(surface).includes('unassigned-water'), false);
});