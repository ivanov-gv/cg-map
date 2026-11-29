import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {entranceBearing} from '../tools/building-entrances.mjs';
import * as buildingsValidation from '../tools/seed-v5/buildings-validation.mjs';
import {validateBuildingFeatures} from '../tools/seed-v5/buildings-validation.mjs';
import {valueAllowedByRule} from '../tools/v5/checks.mjs';
import * as roadsShared from '../tools/seed-v5/roads-shared.mjs';
import {seedBuildingsWithReport} from '../tools/seed-v5/seed-buildings.mjs';
import {localStreetEntityId} from '../tools/seed-v5/street-identity.mjs';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const contractsDirectory = path.join(repositoryRoot, 'packages/contracts');
const fixturesDirectory = path.join(repositoryRoot, 'data/tests/fixtures/seed-v5-buildings');
const cliPath = path.join(repositoryRoot, 'data/tools/seed-v5/seed-buildings.mjs');
const scratchDirectory = path.join(repositoryRoot, '.build/scratch');

function readFixture(filename) {
  return JSON.parse(fs.readFileSync(path.join(fixturesDirectory, filename), 'utf8'));
}

function fixtureSources() {
  return {
    buildings: readFixture('buildings.geojson'),
    entrances: readFixture('building-entrances.geojson'),
    labels: readFixture('building-labels.geojson'),
    places: readFixture('places.geojson'),
    roads: readFixture('roads.geojson'),
    settlementAreas: readFixture('settlement-areas.geojson'),
    municipalities: readFixture('municipalities.geojson'),
    seededRoads: seededRoads()
  };
}

function seededRoads() {
  const entityId = localStreetEntityId('node/90000001', 'old name');
  return {
    type: 'FeatureCollection',
    entitySchemaVersion: 1,
    features: [{
      type: 'Feature',
      properties: {entityId, entityVersion: `sha256:${'a'.repeat(64)}`, kind: 'street', name: 'Old Name'},
      geometry: null
    }]
  };
}

function seed() {
  return seedBuildingsWithReport(fixtureSources(), {contractsDirectory});
}

function buildingOf(features, entityId) {
  return features.find(feature => feature.properties.entityId === entityId);
}

function hashFile(filename) {
  return createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
}

// A shared-rule failure is now a named report problem, not an exception. Require one exact rule hit so the check
// cannot pass by moving the failure into another rule or by dropping it from the report.
function assertAuditProblem(result, pattern) {
  assert.equal(result.status, 'problems');
  const messages = result.audit.problems.map(problem => problem.message);
  const hits = messages.filter(message => pattern.test(message));
  assert.equal(hits.length, 1, `expected one ${pattern} problem, got ${JSON.stringify(messages)}`);
}

test('one building feature per convertible footprint keeps its stored label and address link', () => {
  const {features, report} = seed();

  assert.deepEqual(report.outputs.byKind, {building: 5, entrance: 2});
  assert.equal(report.outputs.buildingsWithLabels, 4);
  assert.equal(report.outputs.buildingsWithNumbers, 3);
  const cafe = buildingOf(features, 'way/1');
  assert.deepEqual(cafe.properties.labelPoint, [0.5, 0.5]);
  assert.deepEqual(cafe.properties.iconPoint, [0.4, 0.4]);
  assert.equal(cafe.properties['addr:streetEntityId'], localStreetEntityId('node/90000001', 'old name'));
  assert.equal(cafe.properties['addr:housenumber'], '5');
  assert.deepEqual(buildingOf(features, 'way/2').properties.labelPoint, [2.5, 0.5]);
  assert.equal(buildingOf(features, 'way/2').properties['addr:housenumber'], '12');
  assert.equal(buildingOf(features, 'way/3').properties.labelPoint, undefined);
  assert.equal(buildingOf(features, 'way/6').properties['addr:streetEntityId'], undefined);
});

test('a building without a usable label uses its footprint representative point for street scope', () => {
  const sources = fixtureSources();
  const westArea = structuredClone(sources.settlementAreas.features[0]);
  westArea.properties.entityId = 'way/90000002';
  westArea.properties.settlementEntityId = 'node/90000003';
  westArea.geometry.coordinates = [[[-2, -1], [4.4, -1], [4.4, 2], [-2, 2], [-2, -1]]];
  const eastArea = structuredClone(westArea);
  eastArea.properties.entityId = 'way/90000004';
  eastArea.properties.settlementEntityId = 'node/90000005';
  eastArea.geometry.coordinates = [[[4.4, -1], [15, -1], [15, 2], [4.4, 2], [4.4, -1]]];
  sources.settlementAreas.features = [westArea, eastArea];
  sources.seededRoads = undefined;
  buildingOf(sources.buildings.features, 'way/3').properties['addr:street'] = 'Old Name';
  sources.labels.features = sources.labels.features.filter(feature => feature.properties.entityId !== 'way/3');

  const {features} = seedBuildingsWithReport(sources, {contractsDirectory});

  assert.equal(buildingOf(features, 'way/3').properties['addr:streetEntityId'],
    localStreetEntityId('node/90000005', 'old name'));
});

test('a building POI address uses the POI point instead of the building label point', () => {
  const sources = fixtureSources();
  const westArea = structuredClone(sources.settlementAreas.features[0]);
  westArea.properties.settlementEntityId = 'node/90000003';
  westArea.geometry.coordinates = [[[19.24, 42.43], [19.29, 42.43], [19.29, 42.47], [19.24, 42.47], [19.24, 42.43]]];
  const eastArea = structuredClone(westArea);
  eastArea.properties.entityId = 'way/90000004';
  eastArea.properties.settlementEntityId = 'node/90000005';
  eastArea.geometry.coordinates = [[[19.3, 42.48], [19.35, 42.48], [19.35, 42.52], [19.3, 42.52], [19.3, 42.48]]];
  sources.settlementAreas.features = [westArea, eastArea];

  const westRoad = structuredClone(sources.roads.features[0]);
  westRoad.properties.entityId = 'way/100';
  westRoad.properties.name = 'Market Street';
  westRoad.geometry.coordinates = [[19.25, 42.44], [19.26, 42.44]];
  const eastRoad = structuredClone(westRoad);
  eastRoad.properties.entityId = 'way/101';
  eastRoad.geometry.coordinates = [[19.31, 42.49], [19.32, 42.49]];
  sources.roads.features = [westRoad, eastRoad];
  sources.seededRoads = undefined;

  const building = buildingOf(sources.buildings.features, 'way/1');
  building.geometry.coordinates = [[[19.27, 42.45], [19.32, 42.45], [19.32, 42.5], [19.27, 42.5], [19.27, 42.45]]];
  delete building.properties['addr:street'];
  const place = sources.places.features.find(feature => feature.properties.entityId === 'way/1');
  place.properties['addr:street'] = 'Market Street';
  place.geometry.coordinates = [19.28, 42.46];
  const label = sources.labels.features.find(feature => feature.properties.entityId === 'way/1');
  label.geometry.coordinates = [19.31, 42.49];

  const {features} = seedBuildingsWithReport(sources, {contractsDirectory});

  assert.equal(buildingOf(features, 'way/1').properties['addr:streetEntityId'],
    localStreetEntityId('node/90000003', 'market street'));
});

test('links name the same street object the roads seeder writes and keep source identities', () => {
  const {features, report} = seed();
  const streetIds = new Set(seededRoads().features.map(feature => feature.properties.entityId));

  for (const feature of features) {
    const streetId = feature.properties['addr:streetEntityId'];
    if (streetId !== undefined) assert.ok(streetIds.has(streetId));
    for (const field of ['osm_id', 'footprintIndex', 'addr:street', 'addr:streetEntityIds', 'id', 'category']) {
      assert.equal(Object.hasOwn(feature.properties, field), false, `${field} survived on ${feature.properties.entityId}`);
    }
  }
  assert.deepEqual({
    entityId: buildingOf(features, 'way/1').properties.entityId,
    version: buildingOf(features, 'way/1').properties.entityVersion
  }, {entityId: 'way/1', version: 2});
  assert.equal(buildingOf(features, 'node/22').properties.buildingEntityId, 'way/1');
  assert.deepEqual(report.streetLinks[localStreetEntityId('node/90000001', 'old name')], {
    scopeEntityId: 'node/90000001',
    streetName: 'Old Name'
  });
});

test('roads and buildings seeders share the one street identity function', () => {
  assert.equal(roadsShared.localStreetEntityId, localStreetEntityId);
  assert.equal(roadsShared.localStreetEntityId('node/90000001', 'Old Name'),
    localStreetEntityId('node/90000001', 'old name'));
  assert.equal(roadsShared.compareEntityIds('way/10', 'way/9'), 1);
  assert.equal(roadsShared.foldName(' Old   Name '), 'old name');
});

test('input accounting names every source object that has no same-ID output', () => {
  const {report} = seed();
  const accounting = report.inputAccounting;

  assert.equal(accounting.balanced, true);
  assert.deepEqual(accounting.counts, {
    buildings: {inputs: 6, sameIdOutput: 5, accounted: 1},
    entrances: {inputs: 3, sameIdOutput: 2, accounted: 1},
    labels: {inputs: 5, sameIdOutput: 0, accounted: 5},
    places: {inputs: 4, sameIdOutput: 0, accounted: 4}
  });
  assert.equal(accounting.entries.length, 11);
  assert.ok(accounting.entries.every(entry => entry.entityId && Array.isArray(entry.into) &&
    entry.outcome && entry.reason));

  const byKey = new Map(accounting.entries.map(entry => [`${entry.type}:${entry.entityId}`, entry]));
  assert.equal(byKey.get('building:way/4').outcome, 'omitted');
  assert.equal(byKey.get('building:way/4').contractRule, 'editor-layers.json:1180');
  assert.equal(byKey.get('entrance:node/23').outcome, 'omitted');
  assert.deepEqual(byKey.get('label:way/1').into, ['way/1']);
  assert.equal(byKey.get('label:way/1').outcome, 'merged');
  assert.match(byKey.get('label:way/3').reason, /labelPoint lies outside/);
  assert.deepEqual(byKey.get('poi:way/1').into, ['way/1']);
  assert.equal(byKey.get('poi:way/1').outcome, 'merged');
  assert.equal(byKey.get('poi:node/30').outcome, 'omitted');
  assert.match(byKey.get('poi:node/30').reason, /not a self-POI/);
});

test('duplicate labels and duplicate self-POIs are named, not silently dropped', () => {
  const sources = fixtureSources();
  sources.labels.features.push(structuredClone(sources.labels.features[0]));
  const duplicatePoi = structuredClone(sources.places.features[0]);
  duplicatePoi.properties.entityVersion = 4;
  sources.places.features.push(duplicatePoi);

  const {report} = seedBuildingsWithReport(sources, {contractsDirectory});

  assert.equal(report.inputAccounting.balanced, true);
  assert.ok(report.inputAccounting.entries.some(entry => entry.type === 'label' &&
    entry.reason === 'another label already names this building'));
  assert.ok(report.inputAccounting.entries.some(entry => entry.type === 'poi' &&
    entry.reason === 'more than one place claims this building identity'));
});

test('a refused building kind cites the rule line in the selected contracts directory', t => {
  assert.equal(buildingsValidation.contractRuleLocation(contractsDirectory, 'building'), 'editor-layers.json:1180');
  const grandstandSources = fixtureSources();
  buildingOf(grandstandSources.buildings.features, 'way/4').properties.entityId = 'way/901257899';
  const grandstand = seedBuildingsWithReport(grandstandSources, {contractsDirectory}).report;
  const refused = grandstand.unconverted.find(item => item.entityId === 'way/901257899');
  const entry = grandstand.inputAccounting.entries.find(item => item.entityId === 'way/901257899');
  assert.equal(refused.contractRule, 'editor-layers.json:1180');
  assert.equal(entry.contractRule, 'editor-layers.json:1180');

  const directory = path.join(scratchDirectory, 'buildings-rule-location');
  fs.mkdirSync(directory, {recursive: true});
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  for (const filename of ['editor-layers.json', 'entity-identity.schema.json', 'source-entities.schema.json']) {
    fs.copyFileSync(path.join(contractsDirectory, filename), path.join(directory, filename));
  }
  const layersPath = path.join(directory, 'editor-layers.json');
  fs.writeFileSync(layersPath, `\n${fs.readFileSync(layersPath, 'utf8')}`);
  assert.equal(buildingsValidation.contractRuleLocation(directory, 'building'), 'editor-layers.json:1181');

  const shifted = seedBuildingsWithReport(grandstandSources, {contractsDirectory: directory}).report;
  assert.equal(shifted.inputAccounting.entries.find(item => item.entityId === 'way/901257899').contractRule,
    'editor-layers.json:1181');
});

test('a building POI becomes business tags and a stored icon point on one feature', () => {
  const {features, report} = seed();
  const cafe = buildingOf(features, 'way/1');

  assert.equal(cafe.properties.poiKind, 'cafe');
  assert.equal(cafe.properties.phone, '+381 20 123 456');
  assert.equal(cafe.properties.opening_hours, 'Mo-Fr 08:00-16:00');
  for (const field of ['category', 'visibilityLevel', 'addr:street']) {
    assert.equal(Object.hasOwn(report.poiProvenance['way/1'], field), false);
  }
  assert.deepEqual(report.poiProvenance['way/1'], {
    entityId: 'way/1', entityVersion: 3, kind: 'cafe', name: 'Cafe House', source: 'OpenStreetMap'
  });
  assert.equal(features.filter(feature => feature.properties.entityId === 'way/1').length, 1);
});

test('placeholder numbers and business fields without a POI are reported, not copied', () => {
  const sources = fixtureSources();
  const label = sources.labels.features.find(feature => feature.properties.entityId === 'way/2');
  label.properties['addr:housenumber'] = 'B.B.';
  buildingOf(sources.buildings.features, 'way/3').properties.phone = '+381 20 000 000';

  const {features, report} = seedBuildingsWithReport(sources, {contractsDirectory});

  assert.equal(buildingOf(features, 'way/2').properties['addr:housenumber'], undefined);
  assert.equal(buildingOf(features, 'way/3').properties.phone, undefined);
  assert.ok(report.unconverted.some(item => item.entityId === 'way/2' &&
    /label house number is not a version-5 value/.test(item.reason)));
  assert.ok(report.unconverted.some(item => item.entityId === 'way/3' &&
    item.reason === 'phone has no version-5 POI'));
});

test('a label never overwrites a building\'s own house number', () => {
  const sources = fixtureSources();
  buildingOf(sources.buildings.features, 'way/2').properties['addr:housenumber'] = '12A';

  const {features, report} = seedBuildingsWithReport(sources, {contractsDirectory});

  const building = buildingOf(features, 'way/2');
  assert.equal(building.properties['addr:housenumber'], '12A');
  assert.deepEqual(building.properties.labelPoint, [2.5, 0.5]);
  assert.deepEqual(report.houseNumberConflicts, [
    {entityId: 'way/2', buildingNumber: '12A', labelNumber: '12'}
  ]);
});

test('an entrance address without a road in its scope is reported by entity and name', () => {
  const sources = fixtureSources();
  const entrance = sources.entrances.features.find(feature => feature.properties.entityId === 'node/21');
  entrance.properties['addr:street'] = 'Unpublished Entrance Road';
  entrance.properties['addr:streetEntityId'] = 'way/99';

  const {features, report} = seedBuildingsWithReport(sources, {contractsDirectory});

  assert.equal(buildingOf(features, 'node/21').properties['addr:streetEntityId'], undefined);
  assert.deepEqual(report.addressLinks.unlinked, [
    {entityId: 'way/6', streetName: 'Unpublished Street', reason: 'no road with that name in its settlement'},
    {entityId: 'node/21', streetName: 'Unpublished Entrance Road', reason: 'no road with that name in its settlement'}
  ]);
});

test('an entrance without a stored bearing reuses today\'s build function', () => {
  const {features, report} = seed();
  const sourceBuilding = fixtureSources().buildings.features[0];

  assert.equal(buildingOf(features, 'node/22').properties.labelBearing, 0);
  assert.equal(buildingOf(features, 'node/22').properties.labelBearing,
    entranceBearing([0.5, 0], sourceBuilding.geometry));
  assert.equal(buildingOf(features, 'node/21').properties.labelBearing, 90);
  assert.deepEqual(report.bearingsFromBuild, ['node/22']);
});

test('every unconverted building, entrance and POI is reported by name with a reason', () => {
  const {report} = seed();
  const reasons = new Map(report.unconverted.map(item => [`${item.type}:${item.entityId}`, item.reason]));

  assert.match(reasons.get('building:way/4'), /building kind/);
  assert.match(reasons.get('building:way/3'), /labelPoint lies outside/);
  assert.deepEqual(report.addressLinks.unlinked, [{
    entityId: 'way/6',
    streetName: 'Unpublished Street',
    reason: 'no road with that name in its settlement'
  }]);
  assert.equal(reasons.get('entrance:node/23'), 'buildingEntityId has no building in buildings.geojson');
  assert.match(reasons.get('poi:way/4'), /building way\/4 was not converted/);
  assert.equal(reasons.get('poi:way/5'), 'iconPoint lies outside the building');
  assert.ok(report.unconverted.every(item => item.name && item.entityId && item.reason));
  assert.equal(report.unconverted.length, Object.values(report.unconvertedByReason)
    .reduce((total, count) => total + count, 0));
});

test('validation reports properties the version-5 buildings rules do not allow', () => {
  const {features} = seed();
  const rules = JSON.parse(fs.readFileSync(path.join(contractsDirectory, 'editor-layers.json'), 'utf8'))
    .bundleRules['5'].layers['buildings.geojson'];
  const options = {contractsDirectory, rules,
    streetEntityIds: new Set(Object.keys(seed().report.streetLinks))};
  const withCopy = structuredClone(features);
  withCopy[0].properties.osm_id = 'way/1';
  const copyProblems = validateBuildingFeatures(withCopy, options);
  assertAuditProblem(copyProblems, /version-5 buildings\.geojson way\/1: osm_id is not a version-5 buildings\.geojson field$/);
  assertAuditProblem(copyProblems, /version-5 buildings\.geojson way\/1: osm_id copies entityId$/);

  const withoutPoint = structuredClone(features);
  delete withoutPoint[0].properties.iconPoint;
  assertAuditProblem(validateBuildingFeatures(withoutPoint, options),
    /version-5 buildings\.geojson way\/1: iconPoint is required with a stated poiKind$/);

  const badBearing = structuredClone(features);
  badBearing.find(feature => feature.properties.entityId === 'node/21').properties.labelBearing = 360;
  assertAuditProblem(validateBuildingFeatures(badBearing, options),
    /version-5 buildings\.geojson node\/21: invalid labelBearing: at or above maximum$/);

  // The shared contract allows this placeholder; the seed's stricter case-fold is the only rule that refuses it.
  const houseNumberRule = rules.properties['addr:housenumber'];
  assert.equal(valueAllowedByRule('B.B.', houseNumberRule), true);
  assert.equal(buildingsValidation.isAllowedValue('B.B.', houseNumberRule), false);
});

test('validation reports stored points and entrances outside their building', () => {
  const {features, report} = seed();
  const options = {contractsDirectory, streetEntityIds: new Set(Object.keys(report.streetLinks))};

  const badLabel = structuredClone(features);
  badLabel[0].properties.labelPoint = [20, 20];
  assertAuditProblem(validateBuildingFeatures(badLabel, options),
    /version-5 buildings\.geojson way\/1: labelPoint is outside the building$/);

  const badIcon = structuredClone(features);
  badIcon.find(feature => feature.properties.entityId === 'way/1').properties.iconPoint = [20, 20];
  assertAuditProblem(validateBuildingFeatures(badIcon, options),
    /version-5 buildings\.geojson way\/1: iconPoint is outside the building$/);

  const badEntrance = structuredClone(features);
  badEntrance.find(feature => feature.properties.entityId === 'node/21').geometry.coordinates = [2.5, 0.5];
  assertAuditProblem(validateBuildingFeatures(badEntrance, options),
    /version-5 buildings\.geojson node\/21: an entrance must lie on its building outline$/);
});

test('validation reports links to objects the named file does not hold', () => {
  const {features, report} = seed();
  const options = {contractsDirectory, streetEntityIds: new Set(Object.keys(report.streetLinks))};

  const badStreet = structuredClone(features);
  badStreet[0].properties['addr:streetEntityId'] = localStreetEntityId('node/90000001', 'missing street');
  assertAuditProblem(validateBuildingFeatures(badStreet, options),
    /version-5 buildings\.geojson way\/1: unresolved addr:streetEntityId .* in roads\.geojson$/);

  const badBuilding = structuredClone(features);
  badBuilding.find(feature => feature.properties.entityId === 'node/21').properties.buildingEntityId = 'way/404';
  const buildingProblems = validateBuildingFeatures(badBuilding, options);
  assertAuditProblem(buildingProblems,
    /version-5 buildings\.geojson node\/21: unresolved buildingEntityId way\/404 in buildings\.geojson$/);
  assertAuditProblem(buildingProblems,
    /version-5 buildings\.geojson node\/21: buildingEntityId way\/404 is not a building$/);
});

test('the checks follow the pending contract rule set, not a copy of its numbers', t => {
  const directory = path.join(scratchDirectory, 'buildings-modified-contracts');
  fs.mkdirSync(directory, {recursive: true});
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  for (const filename of ['editor-layers.json', 'entity-identity.schema.json', 'source-entities.schema.json']) {
    fs.copyFileSync(path.join(contractsDirectory, filename), path.join(directory, filename));
  }
  const layers = JSON.parse(fs.readFileSync(path.join(directory, 'editor-layers.json'), 'utf8'));
  layers.bundleRules['5'].layers['buildings.geojson'].properties.labelBearing.exclusiveMaximum = 80;
  fs.writeFileSync(path.join(directory, 'editor-layers.json'), JSON.stringify(layers));

  const {features, report} = seed();
  const bearing = features.find(feature => feature.properties.entityId === 'node/21').properties.labelBearing;
  const options = {contractsDirectory: directory, streetEntityIds: new Set(Object.keys(report.streetLinks))};

  assert.notEqual(bearing, undefined);
  assertAuditProblem(validateBuildingFeatures(features, options),
    /version-5 buildings\.geojson node\/21: invalid labelBearing: at or above maximum$/);
});

test('the CLI writes one buildings file and a report to the directory it is given', t => {
  const outputDirectory = path.join(scratchDirectory, 'buildings-cli');
  const seededRoadsDirectory = path.join(scratchDirectory, 'buildings-seeded-roads');
  fs.mkdirSync(seededRoadsDirectory, {recursive: true});
  fs.writeFileSync(path.join(seededRoadsDirectory, 'roads.geojson'), JSON.stringify(seededRoads()));
  t.after(() => {
    fs.rmSync(outputDirectory, {recursive: true, force: true});
    fs.rmSync(seededRoadsDirectory, {recursive: true, force: true});
  });
  const sourceHashes = fs.readdirSync(fixturesDirectory).map(filename =>
    hashFile(path.join(fixturesDirectory, filename)));

  execFileSync('node', [cliPath, '--source-directory', fixturesDirectory, '--output-directory', outputDirectory,
    '--contracts-directory', contractsDirectory, '--seeded-roads-directory', seededRoadsDirectory], {encoding: 'utf8'});

  assert.deepEqual(fs.readdirSync(outputDirectory).sort(), ['buildings.geojson', 'seed-v5-buildings-report.json']);
  const buildings = JSON.parse(fs.readFileSync(path.join(outputDirectory, 'buildings.geojson'), 'utf8'));
  assert.equal(buildings.features.length, 7);
  assert.ok(buildings.features.some(feature => feature.properties.poiKind === 'cafe'));
  assert.deepEqual(fs.readdirSync(fixturesDirectory).map(filename =>
    hashFile(path.join(fixturesDirectory, filename))), sourceHashes);
  assert.throws(() => execFileSync('node', [cliPath, '--source-directory', fixturesDirectory,
    '--output-directory', path.join(repositoryRoot, 'data/sources'), '--contracts-directory', contractsDirectory],
  {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}), /outputDirectory must never write into data\/sources/);
});

test('the CLI refuses a symlink into data/sources', t => {
  const linkPath = path.join(scratchDirectory, 'buildings-sources-link');
  fs.mkdirSync(scratchDirectory, {recursive: true});
  if (fs.existsSync(linkPath)) fs.unlinkSync(linkPath);
  fs.symlinkSync(path.join(repositoryRoot, 'data/sources'), linkPath, 'dir');
  t.after(() => fs.unlinkSync(linkPath));

  assert.throws(() => execFileSync('node', [cliPath, '--source-directory', fixturesDirectory,
    '--output-directory', path.join(linkPath, 'nested'), '--contracts-directory', contractsDirectory],
  {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}), /outputDirectory must never write into data\/sources/);
});
