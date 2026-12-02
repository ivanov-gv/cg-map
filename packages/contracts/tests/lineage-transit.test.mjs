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
const validateChangeset = ajv.compile(readJSON('editor-changeset.schema.json'));

// A schema rejection may name the bad property in params or only its instance path; both identify the rule.
const failureMentions = (validate, value, token) =>
  !validate(value) &&
  (JSON.stringify(validate.errors).includes(token) || JSON.stringify(value).includes(token));

const compareSourceMemberships = (left, right) => {
  if (left.sourceEntityId !== right.sourceEntityId) {
    return left.sourceEntityId < right.sourceEntityId ? -1 : 1;
  }
  return left.sourceEntityVersion < right.sourceEntityVersion ? -1 : left.sourceEntityVersion > right.sourceEntityVersion ? 1 : 0;
};

// Source identity is stored once per membership and the list is ordered, which JSON Schema cannot express.
function lineageRuleProblems(properties) {
  const problems = [];
  const seen = new Set();
  let previous;
  for (const membership of properties.sourceMemberships) {
    if (seen.has(membership.sourceEntityId)) problems.push('uniqueSourceIdentity');
    seen.add(membership.sourceEntityId);
    if (previous && compareSourceMemberships(previous, membership) > 0) problems.push('sortedMemberships');
    previous = membership;
  }
  return problems;
}

function knownStopIdsFor(routesFixture) {
  return new Set(routesFixture.knownStopEntityIds);
}

function referenceProblems(document, knownStopIds) {
  const problems = [];
  const identityCounts = new Map();
  const collections = [document.lines, document.directions, document.variants, document.timingProfiles];
  for (const records of collections) {
    for (const record of records) {
      identityCounts.set(record.entityId, (identityCounts.get(record.entityId) ?? 0) + 1);
    }
  }
  for (const count of identityCounts.values()) if (count > 1) problems.push('duplicateEntityId');

  const lineIds = new Set(document.lines.map(record => record.entityId));
  const directionIds = new Set(document.directions.map(record => record.entityId));
  const variantsById = new Map(document.variants.map(record => [record.entityId, record]));
  for (const direction of document.directions) {
    if (!lineIds.has(direction.lineEntityId)) problems.push('unresolvedLineReference');
  }
  for (const variant of document.variants) {
    if (!directionIds.has(variant.directionEntityId)) problems.push('unresolvedDirectionReference');
    for (const stop of variant.stops) {
      if (typeof stop === 'string' && !knownStopIds.has(stop)) problems.push('unresolvedStopReference');
    }
  }
  for (const timing of document.timingProfiles) {
    const variant = variantsById.get(timing.variantEntityId);
    if (!variant) {
      problems.push('unresolvedVariantReference');
      continue;
    }
    if (timing.offsets.length !== variant.stops.length) problems.push('offsetCountMismatch');
    if (timing.offsets[0] !== 0) problems.push('offsetStartNotZero');
    for (let index = 1; index < timing.offsets.length; index += 1) {
      if (timing.offsets[index] < timing.offsets[index - 1]) {
        problems.push('offsetDecreases');
        break;
      }
    }
  }
  return [...new Set(problems)];
}

const changedFacts = (before, after) => {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys].filter(key => JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key]));
};

// Two local patches to the same fact of the same object conflict only when their after values differ.
function mergeConflicts(changesets, reservedFacts) {
  const byFact = new Map();
  for (const changeset of changesets) {
    for (const edit of changeset.operations) {
      for (const fact of changedFacts(edit.before, edit.after)) {
        if (reservedFacts.has(fact)) continue;
        const key = JSON.stringify([edit.filename, edit.entityId, edit.entityPart ?? null, fact]);
        if (!byFact.has(key)) {
          byFact.set(key, {
            filename: edit.filename,
            entityId: edit.entityId,
            entityPart: edit.entityPart,
            fact,
            changesets: new Set(),
            values: new Set()
          });
        }
        const entry = byFact.get(key);
        entry.changesets.add(changeset.id);
        entry.values.add(JSON.stringify(edit.after?.[fact] ?? null));
      }
    }
  }
  return [...byFact.values()]
    .filter(entry => entry.changesets.size >= 2 && entry.values.size >= 2)
    .map(entry => ({
      filename: entry.filename,
      entityId: entry.entityId,
      ...(entry.entityPart === undefined ? {} : {entityPart: entry.entityPart}),
      fact: entry.fact,
      changesets: [...entry.changesets].sort()
    }))
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
}

test('version-2 lineage requires ordered, unique source memberships', () => {
  const cases = readJSON('fixtures/entity-lineage-cases.json');
  for (const {name, properties} of cases.valid) {
    assert.equal(validateLineage(properties), true, `${name}: ${JSON.stringify(validateLineage.errors)}`);
    assert.deepEqual(lineageRuleProblems(properties), [], name);
  }
  for (const {name, properties, expectedError} of cases.invalid) {
    assert.equal(failureMentions(validateLineage, properties, expectedError), true, name);
  }
  for (const {name, properties, rule} of cases.invalidRules) {
    assert.equal(validateLineage(properties), true, `${name} is structurally valid`);
    assert.ok(lineageRuleProblems(properties).includes(rule), name);
  }
});

test('version-2 source collections adopt lineage and reject version 1', () => {
  const cases = readJSON('fixtures/entity-lineage-cases.json');
  for (const {name, collection} of cases.validCollections) {
    assert.equal(validateSourceEntities(collection), true, `${name}: ${JSON.stringify(validateSourceEntities.errors)}`);
  }
  for (const {name, collection, expectedError} of cases.invalidCollections) {
    assert.equal(failureMentions(validateSourceEntities, collection, expectedError), true, name);
  }
});

test('version-2 stops own one name and position with no serving-line copy', () => {
  const cases = readJSON('fixtures/transit-stop-cases.json');
  for (const {name, collection} of cases.validCollections) {
    assert.equal(validateStops(collection), true, `${name}: ${JSON.stringify(validateStops.errors)}`);
  }
  for (const {name, collection, expectedError} of cases.invalidCollections) {
    assert.equal(failureMentions(validateStops, collection, expectedError), true, name);
  }
});

test('version-2 routes keep one ordered stop list per variant and reference records by identity', () => {
  const routesFixture = readJSON('fixtures/transit-route-cases.json');
  const knownStopIds = knownStopIdsFor(routesFixture);
  for (const {name, document} of routesFixture.validDocuments) {
    assert.equal(validateRoutes(document), true, `${name}: ${JSON.stringify(validateRoutes.errors)}`);
    assert.deepEqual(referenceProblems(document, knownStopIds), [], name);
  }
  for (const {name, document, expectedError} of routesFixture.invalidDocuments) {
    assert.equal(failureMentions(validateRoutes, document, expectedError), true, name);
  }
  for (const {name, rule, document} of routesFixture.ruleViolations) {
    assert.equal(validateRoutes(document), true, `${name} is structurally valid`);
    assert.ok(referenceProblems(document, knownStopIds).includes(rule), name);
  }
});

test('fact-level merge covers independent facts, conflicts and non-blocking warnings', () => {
  const fixture = readJSON('fixtures/patch-merge-cases.json');
  const reservedFacts = new Set(fixture.reservedFacts);
  for (const {name, changeset} of fixture.validChangesets) {
    assert.equal(validateChangeset(changeset), true, `${name}: ${JSON.stringify(validateChangeset.errors)}`);
  }
  for (const {name, changeset, expectedError} of fixture.invalidChangesets) {
    assert.equal(failureMentions(validateChangeset, changeset, expectedError), true, name);
  }
  for (const {name, before, after, expectedFact} of fixture.refusedFacts) {
    const facts = changedFacts(before, after);
    assert.ok(facts.includes(expectedFact), name);
    assert.ok(reservedFacts.has(expectedFact), `${expectedFact} must be reserved, not a fact`);
  }
  for (const {name, changesets, expectedConflicts} of fixture.mergeCases) {
    const conflicts = mergeConflicts(changesets, reservedFacts);
    const expected = [...expectedConflicts].sort((left, right) =>
      JSON.stringify(left).localeCompare(JSON.stringify(right))
    );
    assert.deepEqual(conflicts, expected, name);
  }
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
    assert.equal(failureMentions(validateMergeReport, report, expectedError), true, name);
  }
});

test('version-6 administrative water stays lake or water and never becomes the sea', () => {
  const fixture = readJSON('fixtures/administrative-water-cases.json');
  const surface = readJSON('editor-layers.json').bundleRules['6'].layers[fixture.surfaceFilename];
  for (const kind of fixture.waterKindsAllowedInAGap) {
    assert.ok(surface.editableKinds.includes(kind), kind);
    assert.ok(surface.properties.kind.enum.includes(kind), kind);
  }
  for (const gap of [fixture.municipalityGap, fixture.lakeGap]) {
    assert.ok(fixture.waterKindsAllowedInAGap.includes(gap.properties.kind), gap.name);
    assert.notEqual(gap.properties.kind, 'sea', gap.name);
  }
  assert.equal(fixture.seaSurface.properties.kind, 'sea');
  assert.ok(Object.hasOwn(surface.limitedKinds, 'sea'));
  assert.equal(surface.editableKinds.includes('sea'), false, 'the sea is never an editable gap');
  for (const {name, kind, expectedError} of fixture.invalid) {
    assert.ok(kind.includes(expectedError), name);
    assert.equal(surface.editableKinds.includes(kind), false, name);
  }
  assert.equal(surface.properties.kind.enum.includes('unassigned-water'), false);
  assert.equal(Object.hasOwn(surface.limitedKinds, 'unassigned-water'), false);
  assert.equal(JSON.stringify(surface).includes('unassigned-water'), false);
});
