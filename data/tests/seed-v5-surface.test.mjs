import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  seedSurface,
  seedSurfaceWithReport,
  validateSurfaceFeatures,
} from '../tools/seed-v5/seed-surface.mjs';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const contractsDirectory = path.join(repositoryRoot, 'packages/contracts');
const fixturesDirectory = path.join(repositoryRoot, 'data/tests/fixtures/seed-v5-surface');
const cliPath = path.join(repositoryRoot, 'data/tools/seed-v5/seed-surface.mjs');
const python = process.env.PYTHON || 'python3';

function readFixture(filename) {
  return JSON.parse(fs.readFileSync(path.join(fixturesDirectory, filename), 'utf8'));
}

function fixtureSources() {
  return {
    land: readFixture('land.geojson'),
    water: readFixture('water.geojson'),
    contextCountries: readFixture('context-countries.geojson'),
    municipalities: readFixture('municipalities.geojson'),
    borderEdges: readFixture('border-edges.geojson'),
    protectedAreas: readFixture('protected-areas.geojson'),
    slopes: readFixture('slopes.geojson'),
    greenKinds: readFixture('provenance.json').relief.buildParameters.greenKinds,
  };
}

function featureById(features, entityId) {
  const found = features.find(feature => feature.properties.entityId === entityId);
  assert.ok(found, `fixture surface has no ${entityId}`);
  return found;
}

// A shared-rule failure is now a named report problem, not an exception. Require one exact rule hit so the check
// cannot pass by moving the failure into another rule or by dropping it from the report.
function assertAuditProblem(result, pattern) {
  assert.equal(result.status, 'problems');
  const messages = result.audit.problems.map(problem => problem.message);
  const hits = messages.filter(message => pattern.test(message));
  assert.equal(hits.length, 1, `expected one ${pattern} problem, got ${JSON.stringify(messages)}`);
}

function run(argumentsList) {
  try {
    return execFileSync('node', [cliPath, ...argumentsList], {
      encoding: 'utf8',
      env: {...process.env, PYTHON: python},
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    return `${error.message}\n${error.stderr ?? ''}`;
  }
}

test('merges the reviewed sources into one stored surface without retired facts', () => {
  const sources = fixtureSources();
  const {features, report} = seedSurfaceWithReport(sources, {contractsDirectory, python});

  assert.ok(Array.isArray(seedSurface(sources, {contractsDirectory, python})));
  assert.deepEqual(report.outputs.byKind, {
    canal: 1, context: 1, lake: 3, municipality: 2, park: 1,
    'protected-area': 1, river: 8, sea: 1, shade: 1, woods: 1,
  });
  const identities = features.map(feature => feature.properties.entityId);
  assert.equal(identities.filter(identity => identity === 'ne:ALB').length, 1);
  assert.equal(identities.includes('derived:unassigned-water-1'), false);
  assert.equal(identities.includes('relation/53296'), false);
  assert.equal(identities.includes('way/14'), false);
  assert.equal(identities.includes('derived:edge-fixture'), false);
  assert.deepEqual(featureById(features, 'relation/101').properties.labelPoint, [19.01, 42.01]);
  assert.equal(Object.hasOwn(featureById(features, 'relation/101').properties, 'edges'), false);
  assert.equal(features.some(feature => Object.hasOwn(feature.properties, 'left')), false);
  assert.ok(featureById(features, 'way/1').properties.labelLine);
  assert.ok(featureById(features, 'way/20').properties.labelLine);
  assert.equal(Object.hasOwn(featureById(features, 'way/2').properties, 'labelLine'), false);
  assert.equal(featureById(features, 'derived:ocean').properties.kind, 'sea');
  assert.match(featureById(features, 'derived:ocean').properties.entityVersion, /^sha256:[a-f0-9]{64}$/);
});

test('frame polygons share edges and tile the reviewed frame', () => {
  const {report} = seedSurfaceWithReport(fixtureSources(), {contractsDirectory, python});
  const frame = report.frame;

  assert.match(frame.checks, /shared_edge_checks\.check_pairwise_intersections/);
  assert.match(frame.checks, /shared_edge_checks\.check_coverage/);
  assert.equal(frame.status, 'passed');
  assert.equal(frame.checkedPolygons, 4);
  assert.equal(frame.missingAreaSquareMetres, 0);
  assert.equal(frame.extraAreaSquareMetres, 0);
  assert.ok(frame.sharedSegments > 0);
  assert.deepEqual(frame.mismatchedSharedSegments, []);
});

test('a river area links a river only by a stored name or a single crossing', () => {
  const {features, report} = seedSurfaceWithReport(fixtureSources(), {contractsDirectory, python});

  assert.deepEqual(report.riverLinks.map(link => [link.entityId, link.riverEntityId, link.method]), [
    ['way/11', 'way/10', 'same name'],
    ['way/25', 'way/23', 'single crossing'],
  ]);
  for (const link of report.riverLinks) {
    const area = featureById(features, link.entityId);
    assert.equal(area.properties.riverEntityId, link.riverEntityId);
    assert.equal(featureById(features, link.riverEntityId).geometry.type, 'LineString');
  }

  // way/12 is crossed twice and has no name in common with either line, so the owner must decide.
  assert.deepEqual(report.ambiguousRivers, [{
    entityId: 'way/12',
    name: null,
    candidates: [
      {entityId: 'way/10', name: 'Fixture River', intersectionMetres: 165.4},
      {entityId: 'way/18', name: null, intersectionMetres: 165.4},
    ],
  }]);
  assert.equal(Object.hasOwn(featureById(features, 'way/12').properties, 'riverEntityId'), false);
  assert.equal(Object.hasOwn(featureById(features, 'way/16').properties, 'riverEntityId'), false);

  // way/24 is a lake crossed by exactly one river line. A lake owns its own card, so it stays unlinked.
  for (const lakeId of ['way/13', 'way/19', 'way/24']) {
    assert.equal(Object.hasOwn(featureById(features, lakeId).properties, 'riverEntityId'), false);
    assert.equal(report.riverLinks.some(link => link.entityId === lakeId), false);
    assert.equal(report.unconverted.some(item => item.entityId === lakeId), false);
  }
  assert.deepEqual(report.riverLinkCounts, {
    ambiguous: 1, linkedByName: 1, linkedBySingleCrossing: 1, unlinked: 1,
  });
  assert.deepEqual(report.unconvertedByReason['no intersecting river waterway line'], 1);
  assert.deepEqual(report.unconvertedByReason['several intersecting river waterway lines'], 1);
  assert.deepEqual(report.unconvertedByReason['coastline line retired'], 1);
  assert.deepEqual(report.unconvertedByReason['border edge retired; shared frame edge is stored in both polygons'], 1);
});

test('the shade seeder contributes a validated shade to the surface', () => {
  const {features, report} = seedSurfaceWithReport(fixtureSources(), {contractsDirectory, python});
  const shade = featureById(features, 'derived:shade-way-1');

  assert.equal(shade.geometry.type, 'MultiPolygon');
  assert.equal(shade.properties.greenAreaEntityId, 'way/1');
  assert.equal(featureById(features, 'way/1').properties.kind, 'park');
  assert.equal(report.contractValidation.status, 'problems');
  assertAuditProblem(report.contractValidation, /version-5 surface\.geojson feature 0: Feature\.id copies entityId$/);
  assert.equal(report.contractValidation.checkedLinks, 3);
});

test('contract validation reports broken links, retired facts, invalid values and geometry', () => {
  const sources = fixtureSources();
  const {features} = seedSurfaceWithReport(sources, {contractsDirectory, python});
  const options = {contractsDirectory, greenKinds: sources.greenKinds};

  const badLink = structuredClone(features);
  featureById(badLink, 'way/11').properties.riverEntityId = 'way/999';
  assertAuditProblem(validateSurfaceFeatures(badLink, sources, options),
    /version-5 surface\.geojson feature 13: unresolved riverEntityId way\/999 in surface\.geojson$/);

  const lakeLink = structuredClone(features);
  featureById(lakeLink, 'way/24').properties.riverEntityId = 'way/23';
  assert.throws(() => validateSurfaceFeatures(lakeLink, sources, options), /riverEntityId belongs on a polygonal river area/);

  const badFrame = structuredClone(features);
  featureById(badFrame, 'relation/101').properties.edges = [];
  assert.throws(() => validateSurfaceFeatures(badFrame, sources, options), /retired field edges/);

  const badRetiredKind = structuredClone(features);
  featureById(badRetiredKind, 'ne:ALB').properties.kind = 'country';
  assert.throws(() => validateSurfaceFeatures(badRetiredKind, sources, options), /retired kind country/);

  const badRetiredIdentity = structuredClone(features);
  featureById(badRetiredIdentity, 'ne:ALB').properties.entityId = 'derived:unassigned-water-1';
  assert.throws(() => validateSurfaceFeatures(badRetiredIdentity, sources, options), /retired identity is still present/);

  const extraFrameField = structuredClone(features);
  featureById(extraFrameField, 'relation/101').properties.legacy = true;
  assert.throws(() => validateSurfaceFeatures(extraFrameField, sources, options), /municipality must not store legacy/);

  const badPosition = structuredClone(features);
  featureById(badPosition, 'way/20').properties.labelLine = [[19.04, 42.01]];
  assertAuditProblem(validateSurfaceFeatures(badPosition, sources, options),
    /version-5 surface\.geojson feature 6: invalid labelLine: not a WGS84 line$/);

  const badLatitude = structuredClone(features);
  featureById(badLatitude, 'relation/101').properties.labelPoint = [19, 100];
  assertAuditProblem(validateSurfaceFeatures(badLatitude, sources, options),
    /version-5 surface\.geojson feature 0: invalid labelPoint: not a WGS84 position$/);

  const badBoolean = structuredClone(features);
  featureById(badBoolean, 'way/1').properties.destination = 'false';
  assertAuditProblem(validateSurfaceFeatures(badBoolean, sources, options),
    /version-5 surface\.geojson feature 4: invalid destination: not a boolean$/);

  const badInteger = structuredClone(features);
  featureById(badInteger, 'relation/101').properties.population = -1.5;
  const integerProblems = validateSurfaceFeatures(badInteger, sources, options);
  assertAuditProblem(integerProblems, /version-5 surface\.geojson feature 0: invalid population: not an integer$/);
  assertAuditProblem(integerProblems, /version-5 surface\.geojson feature 0: invalid population: below minimum$/);

  const belowMinimum = structuredClone(features);
  featureById(belowMinimum, 'relation/101').properties.population = -1;
  assertAuditProblem(validateSurfaceFeatures(belowMinimum, sources, options),
    /version-5 surface\.geojson feature 0: invalid population: below minimum$/);

  const badPattern = structuredClone(features);
  featureById(badPattern, 'relation/101').properties['ISO3166-2'] = 'XX';
  assertAuditProblem(validateSurfaceFeatures(badPattern, sources, options),
    /version-5 surface\.geojson feature 0: invalid ISO3166-2$/);

  const badGeometry = structuredClone(features);
  featureById(badGeometry, 'way/10').geometry.coordinates = [];
  assert.throws(() => validateSurfaceFeatures(badGeometry, sources, options), /LineString needs at least two WGS84 positions/);

  const badKind = structuredClone(features);
  featureById(badKind, 'derived:ocean').properties.kind = 'ocean';
  assert.throws(() => validateSurfaceFeatures(badKind, sources, options), /retired kind ocean/);
});

test('CLI writes the surface and report outside sources and refuses a sources alias', () => {
  const outputDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'surface-seed-'));
  const aliasDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'surface-seed-alias-'));
  try {
    const summary = run([
      '--source-directory', fixturesDirectory,
      '--output-directory', outputDirectory,
      '--contracts-directory', contractsDirectory,
    ]);
    assert.match(summary, /Contract validation: problems \(20 features, 3 links\)/);
    assert.match(summary, /version-5 surface\.geojson feature 0: Feature\.id copies entityId/);
    assert.match(summary, /River areas: linkedByName=1, linkedBySingleCrossing=1, ambiguous=1, unlinked=1/);
    const reportPath = path.join(outputDirectory, 'seed-v5-surface-report.json');
    assert.ok(summary.includes(`Report written to ${reportPath}`));
    const collection = JSON.parse(fs.readFileSync(path.join(outputDirectory, 'surface.geojson'), 'utf8'));
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    assert.equal(collection.entitySchemaVersion, 1);
    assert.equal(collection.features.length, report.outputs.features);
    assert.equal(report.inputs.sources.length, 8);
    const refused = run([
      '--source-directory', fixturesDirectory,
      '--output-directory', path.join(repositoryRoot, 'data/sources/scratch'),
      '--contracts-directory', contractsDirectory,
    ]);
    assert.match(refused, /must never write into data\/sources/);
    const alias = path.join(aliasDirectory, 'sources');
    fs.symlinkSync(path.join(repositoryRoot, 'data/sources'), alias);
    const refusedAlias = run([
      '--source-directory', fixturesDirectory,
      '--output-directory', path.join(alias, 'scratch'),
      '--contracts-directory', contractsDirectory,
    ]);
    assert.match(refusedAlias, /must never write into data\/sources/);
  } finally {
    fs.rmSync(outputDirectory, {recursive: true, force: true});
    fs.rmSync(aliasDirectory, {recursive: true, force: true});
  }
});
