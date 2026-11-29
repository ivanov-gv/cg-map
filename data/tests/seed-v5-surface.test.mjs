import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {localStreetEntityId} from '../tools/seed-v5/street-identity.mjs';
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
    places: readFixture('places.geojson'),
    contextCountries: readFixture('context-countries.geojson'),
    settlementAreas: readFixture('settlement-areas.geojson'),
    municipalities: readFixture('municipalities.geojson'),
    borderEdges: readFixture('border-edges.geojson'),
    protectedAreas: readFixture('protected-areas.geojson'),
    slopes: readFixture('slopes.geojson'),
    roads: readFixture('roads.geojson'),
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

test('the surface seeder leaves Feature.id with the old files', () => {
  const {features} = seedSurfaceWithReport(fixtureSources(), {contractsDirectory, python});
  const copies = features.filter(feature => feature.id !== undefined).map(feature => feature.properties.entityId);
  assert.deepEqual(copies, []);
});

test('a lake POI moves onto its lake with every stated tag and nothing invented', () => {
  const {features, report} = seedSurfaceWithReport(fixtureSources(), {contractsDirectory, python});
  const lake = featureById(features, 'way/13');
  const poi = readFixture('places.geojson').features[0];

  assert.equal(lake.properties.poiKind, 'attraction');
  assert.deepEqual(lake.properties.iconPoint, poi.geometry.coordinates);
  assert.equal(lake.properties['addr:streetEntityId'], localStreetEntityId('node/90000001', 'lake road'));
  assert.deepEqual(report.addressLinks.matched, [{
    entityId: 'way/13',
    streetName: 'Lake Road',
    streetEntityId: localStreetEntityId('node/90000001', 'lake road')
  }]);
  for (const field of ['name', 'name:en', 'name:sr-Latn', 'addr:housenumber', 'phone',
    'website', 'email', 'opening_hours', 'wheelchair', 'level', 'cuisine', 'wikidata', 'wikipedia',
    'visibilityOverride']) {
    assert.deepEqual(lake.properties[field], poi.properties[field], `${field} did not move with the lake POI`);
  }
  for (const field of ['category', 'id', 'source', 'standalone', 'visibilityLevel']) {
    assert.equal(Object.hasOwn(lake.properties, field), false, `${field} is not a stated surface fact`);
  }
  assert.equal(lake.properties.entityVersion, 8, 'the POI version must not replace the lake version');
  assert.deepEqual(report.lakePoiTags.written.map(entry => entry.entityId), ['way/13', 'way/19']);
  assert.deepEqual(report.lakePoiTags.adjusted.map(entry => entry.entityId), ['way/19']);
  assert.deepEqual(report.lakePoiTags.findings, []);
  assert.equal(report.contractValidation.status, 'problems');
  assertAuditProblem(report.contractValidation,
    /version-5 surface\.geojson way\/13: unresolved addr:streetEntityId local:11111111-1111-4111-8111-111111111111 in roads\.geojson$/);
  assert.equal(report.contractValidation.checkedPois, 2);
});

test('a stated lake icon just outside its lake snaps inside and records the adjustment', () => {
  const {features, report} = seedSurfaceWithReport(fixtureSources(), {contractsDirectory, python});
  const lake = featureById(features, 'way/19');
  const statedPoint = [19.05001, 42.0045];

  assert.notDeepEqual(lake.properties.iconPoint, statedPoint);
  assert.ok(lake.properties.iconPoint[0] < 19.05 && lake.properties.iconPoint[0] > 19.0499);
  assert.equal(lake.properties.iconPoint[1], statedPoint[1]);
  assert.deepEqual(report.lakePoiTags.adjusted, [{
    entityId: 'way/19',
    statedPoint,
    storedPoint: lake.properties.iconPoint,
  }]);
  assert.equal(report.contractValidation.status, 'problems');
  assertAuditProblem(report.contractValidation,
    /version-5 surface\.geojson way\/13: unresolved addr:streetEntityId local:11111111-1111-4111-8111-111111111111 in roads\.geojson$/);
});

test('POI fields are written only on lake water areas and a same-ID POI on another water kind is reported', () => {
  const sources = fixtureSources();
  const reservoir = sources.water.features.find(feature => feature.properties.entityId === 'way/13');
  reservoir.properties.kind = 'reservoir';
  reservoir.properties.osmTag = 'landuse=reservoir';

  const {features, report} = seedSurfaceWithReport(sources, {contractsDirectory, python});
  const area = featureById(features, 'way/13');

  assert.equal(area.properties.kind, 'reservoir');
  assert.equal(area.properties.poiKind, undefined);
  assert.equal(area.properties.iconPoint, undefined);
  for (const field of ['phone', 'website', 'email', 'opening_hours', 'wikidata', 'wikipedia']) {
    assert.equal(Object.hasOwn(area.properties, field), false, `${field} must not be written on ${area.properties.kind}`);
  }
  assert.ok(report.lakePoiTags.written.every(entry => entry.entityId !== 'way/13'));
  assert.deepEqual(report.lakePoiTags.findings, [{
    entityId: 'way/13',
    reason: 'reservoir is not lake; POI fields are only written on lake water areas',
  }]);
});

test('a moved lake POI addr:street resolves through the shared street identity rule or is reported', () => {
  const sources = fixtureSources();
  sources.roads = {
    entitySchemaVersion: 1,
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {
          entityId: 'way/100', entityVersion: 1, kind: 'residential', name: 'Lake Road',
          startNode: 1, endNode: 2,
        },
        geometry: {type: 'LineString', coordinates: [[19.03, 42.0], [19.04, 42.0]]},
      },
      {
        type: 'Feature',
        properties: {
          entityId: 'way/101', entityVersion: 1, kind: 'residential', name: 'Split Street',
          startNode: 3, endNode: 4,
        },
        geometry: {type: 'LineString', coordinates: [[19.01, 42.0], [19.02, 42.0]]},
      },
      {
        type: 'Feature',
        properties: {
          entityId: 'way/102', entityVersion: 1, kind: 'residential', name: 'Split Street',
          startNode: 5, endNode: 6,
        },
        geometry: {type: 'LineString', coordinates: [[19.05, 42.0], [19.06, 42.0]]},
      },
    ],
  };
  const poi = sources.places.features.find(feature => feature.properties.entityId === 'way/13');
  poi.properties['addr:street'] = 'Lake Road';
  delete poi.properties['addr:streetEntityId'];
  const outsidePoi = sources.places.features.find(feature => feature.properties.entityId === 'way/19');
  outsidePoi.properties['addr:street'] = 'Split Street';
  outsidePoi.properties['addr:housenumber'] = '7';

  const {features, report} = seedSurfaceWithReport(sources, {contractsDirectory, python});
  const lake = featureById(features, 'way/13');
  const outsideLake = featureById(features, 'way/19');

  assert.equal(lake.properties['addr:streetEntityId'],
    localStreetEntityId('node/90000001', 'lake road'));
  assert.equal(Object.hasOwn(lake.properties, 'addr:street'), false);
  assert.equal(outsideLake.properties['addr:streetEntityId'], undefined);
  assert.equal(outsideLake.properties['addr:housenumber'], '7');
  assert.ok(report.lakePoiTags.findings.some(finding =>
    finding.entityId === 'way/19' && finding.reason === 'street name found only elsewhere'));
  assert.deepEqual(report.addressLinks.unlinked, [{
    entityId: 'way/19', streetName: 'Split Street', reason: 'street name found only elsewhere'
  }]);

  const unmatchedSources = fixtureSources();
  unmatchedSources.roads = sources.roads;
  const unmatchedPoi = unmatchedSources.places.features.find(feature => feature.properties.entityId === 'way/13');
  unmatchedPoi.properties['addr:street'] = 'No Such Street';
  delete unmatchedPoi.properties['addr:streetEntityId'];
  const unmatched = seedSurfaceWithReport(unmatchedSources, {contractsDirectory, python});
  const unmatchedLake = featureById(unmatched.features, 'way/13');
  assert.equal(unmatchedLake.properties['addr:streetEntityId'], undefined);
  assert.ok(unmatched.report.lakePoiTags.findings.some(finding =>
    finding.entityId === 'way/13' && finding.reason === 'no road with that name in its settlement'));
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
  assertAuditProblem(report.contractValidation,
    /version-5 surface\.geojson way\/13: unresolved addr:streetEntityId local:11111111-1111-4111-8111-111111111111 in roads\.geojson$/);
  assert.equal(report.contractValidation.audit.problems.some(problem => /Feature\.id copies entityId/u.test(problem.message)),
    false);
  assert.equal(report.contractValidation.checkedLinks, 3);
});

test('contract validation reports broken links, retired facts, invalid values and geometry', () => {
  const sources = fixtureSources();
  const {features} = seedSurfaceWithReport(sources, {contractsDirectory, python});
  const options = {contractsDirectory, greenKinds: sources.greenKinds};

  const badLink = structuredClone(features);
  featureById(badLink, 'way/11').properties.riverEntityId = 'way/999';
  assert.throws(() => validateSurfaceFeatures(badLink, sources, options),
    /way\/11: riverEntityId has no waterway line in surface\.geojson/u);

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
  assert.throws(() => validateSurfaceFeatures(badPosition, sources, options),
    /way\/20: labelLine is not a WGS84 line/u);

  const badLatitude = structuredClone(features);
  featureById(badLatitude, 'relation/101').properties.labelPoint = [19, 100];
  assert.throws(() => validateSurfaceFeatures(badLatitude, sources, options),
    /relation\/101: labelPoint is not a WGS84 position/u);

  const badBoolean = structuredClone(features);
  featureById(badBoolean, 'way/1').properties.destination = 'false';
  assert.throws(() => validateSurfaceFeatures(badBoolean, sources, options),
    /way\/1: destination must be a boolean/u);

  const badInteger = structuredClone(features);
  featureById(badInteger, 'relation/101').properties.population = -1.5;
  assert.throws(() => validateSurfaceFeatures(badInteger, sources, options),
    /relation\/101: population must be an integer/u);

  const belowMinimum = structuredClone(features);
  featureById(belowMinimum, 'relation/101').properties.population = -1;
  assert.throws(() => validateSurfaceFeatures(belowMinimum, sources, options),
    /relation\/101: population is below its contract minimum/u);

  const badPattern = structuredClone(features);
  featureById(badPattern, 'relation/101').properties['ISO3166-2'] = 'XX';
  assert.throws(() => validateSurfaceFeatures(badPattern, sources, options),
    /relation\/101: ISO3166-2 does not match its contract pattern/u);

  const badPoiKind = structuredClone(features);
  featureById(badPoiKind, 'way/13').properties.poiKind = 'not_a_kind';
  assert.throws(() => validateSurfaceFeatures(badPoiKind, sources, options), /poiKind is not in its contract enum/);

  const outsideIcon = structuredClone(features);
  featureById(outsideIcon, 'way/13').properties.iconPoint = [19.1, 42.1];
  assert.throws(() => validateSurfaceFeatures(outsideIcon, sources, options), /iconPoint is not inside its lake/);

  const missingIcon = structuredClone(features);
  delete featureById(missingIcon, 'way/13').properties.iconPoint;
  assert.throws(() => validateSurfaceFeatures(missingIcon, sources, options), /requires iconPoint/);

  const nonLakeIcon = structuredClone(features);
  featureById(nonLakeIcon, 'way/1').properties.iconPoint = [19.01, 42.01];
  assert.throws(() => validateSurfaceFeatures(nonLakeIcon, sources, options), /iconPoint belongs on a lake/);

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
    assert.match(summary, /Contract validation: problems \(20 features, 3 links, 2 lake POIs\)/);
    assert.match(summary,
      /version-5 surface\.geojson way\/13: unresolved addr:streetEntityId local:11111111-1111-4111-8111-111111111111 in roads\.geojson/);
    assert.equal(/Feature\.id copies entityId/u.test(summary), false);
    assert.match(summary, /River areas: linkedByName=1, linkedBySingleCrossing=1, ambiguous=1, unlinked=1/);
    const reportPath = path.join(outputDirectory, 'seed-v5-surface-report.json');
    assert.ok(summary.includes(`Report written to ${reportPath}`));
    const collection = JSON.parse(fs.readFileSync(path.join(outputDirectory, 'surface.geojson'), 'utf8'));
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    assert.equal(collection.entitySchemaVersion, 1);
    assert.equal(collection.features.length, report.outputs.features);
    assert.equal(report.inputs.sources.length, 11);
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
