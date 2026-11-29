import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {streetIdentityIndex} from '../tools/seed-v5/merged-shared.mjs';
import {validatePlacesFeatures} from '../tools/seed-v5/places-validation.mjs';
import {buildingSelfPoiEntityIds} from '../tools/seed-v5/seed-buildings.mjs';
import {lakePoiMatches} from '../tools/seed-v5/seed-surface.mjs';
import {seedPlacesWithReport} from '../tools/seed-v5/seed-places.mjs';
import {summitPoiEntityIds} from '../tools/seed-v5/relief-summits.mjs';
import {localStreetEntityId} from '../tools/seed-v5/street-identity.mjs';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const contractsDirectory = path.join(repositoryRoot, 'packages/contracts');
const fixturesDirectory = path.join(repositoryRoot, 'data/tests/fixtures/seed-v5-places');
const cliPath = path.join(repositoryRoot, 'data/tools/seed-v5/seed-places.mjs');
const scratchDirectory = path.join(repositoryRoot, '.build/scratch');

function readFixture(filename) {
  return JSON.parse(fs.readFileSync(path.join(fixturesDirectory, filename), 'utf8'));
}

function fixtureSources() {
  return {
    places: readFixture('places.geojson'),
    roads: readFixture('roads.geojson'),
    settlementAreas: readFixture('settlement-areas.geojson'),
    municipalities: readFixture('municipalities.geojson'),
    summits: readFixture('summits.geojson'),
    water: readFixture('water.geojson'),
    buildings: readFixture('buildings.geojson')
  };
}

function seed() {
  return seedPlacesWithReport(fixtureSources(), {contractsDirectory});
}

function placeOf(features, entityId) {
  return features.find(feature => feature.properties.entityId === entityId);
}

function validationOptions(sources) {
  const streetIds = new Set(streetIdentityIndex(sources).identifiersByScopeAndName.values());
  return {
    contractsDirectory,
    buildingEntityIds: new Set(sources.buildings.features
      .filter(feature => feature.properties.kind === 'building')
      .map(feature => feature.properties.entityId)),
    streetEntityIds: streetIds
  };
}

function hashFile(filename) {
  return createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
}

test('retained POIs keep stated facts, drop retired copies and resolve only live links', () => {
  const {features, report} = seed();
  const cafe = placeOf(features, 'node/1');

  assert.deepEqual(features.map(feature => feature.properties.entityId),
    ['node/1', 'node/2', 'node/6', 'node/7', 'node/8']);
  assert.equal(cafe.properties['addr:streetEntityId'], localStreetEntityId('node/settlement-1', 'main street'));
  assert.equal(cafe.properties.buildingEntityId, 'way/10');
  assert.equal(cafe.properties.visibilityOverride, 2);
  assert.equal(cafe.properties.name, 'Corner Cafe');
  for (const field of ['id', 'category', 'visibilityLevel', 'source', 'addr:street', 'standalone']) {
    for (const feature of features) {
      assert.equal(Object.hasOwn(feature.properties, field), false, `${field} survived on ${feature.properties.entityId}`);
    }
  }
  const station = placeOf(features, 'node/8');
  assert.equal(station.properties.kind, 'fuel');
  assert.equal(station.properties.visibilityOverride, undefined);
  assert.deepEqual(report.outputs, {places: 5, withBuildingLink: 1, withStreetLink: 2, withVisibilityOverride: 1});
  assert.deepEqual(report.addressLinks.matched.map(item => item.entityId), ['node/1', 'node/6']);
});

test('building, summit and lake POIs move through the identity rules the owning seeders use', () => {
  const sources = fixtureSources();
  const {report} = seedPlacesWithReport(sources, {contractsDirectory});

  assert.deepEqual([...buildingSelfPoiEntityIds(sources.places.features)], ['way/3']);
  assert.deepEqual([...summitPoiEntityIds(sources.places, sources.summits)], ['node/4']);
  assert.deepEqual([...lakePoiMatches(sources.places, sources.water).keys()], ['node/5']);
  assert.deepEqual(report.inputs.moved, {building: 1, summit: 1, lake: 1});
  assert.deepEqual(Object.fromEntries(Object.entries(report.moved).map(([destination, entries]) =>
    [destination, entries.map(entry => entry.entityId)])), {
    building: ['way/3'], summit: ['node/4'], lake: ['node/5']
  });
  for (const entries of Object.values(report.moved)) {
    const entry = entries[0];
    assert.ok(entry.name && entry.kind && entry.reason);
    const account = report.inputAccounting.entries.find(item => item.entityId === entry.entityId);
    assert.equal(account.outcome, 'moved');
    assert.deepEqual(account.into, [entry.entityId]);
    assert.equal(account.reason, entry.reason);
  }
  assert.match(report.moved.lake[0].reason, /stored as business tags and iconPoint on its lake/);
});

test('input accounting names every POI that has no same-ID output', () => {
  const {report} = seed();
  const accounting = report.inputAccounting;

  assert.equal(accounting.balanced, true);
  assert.deepEqual(accounting.counts, {places: {inputs: 9, sameIdOutput: 5, accounted: 4}});
  assert.equal(accounting.entries.length, 4);
  assert.ok(accounting.entries.every(entry => entry.entityId && entry.outcome && entry.reason &&
    Array.isArray(entry.into)));
  const byId = new Map(accounting.entries.map(entry => [entry.entityId, entry]));
  assert.equal(byId.get('way/3').outcome, 'moved');
  assert.equal(byId.get('node/4').outcome, 'moved');
  assert.equal(byId.get('node/5').outcome, 'moved');
  assert.equal(byId.get('node/9').outcome, 'omitted');
  assert.equal(byId.get('node/9').reason, 'kind is not a version-5 value');
  assert.deepEqual([...new Set(report.unconverted.map(item => item.entityId))], ['node/6', 'node/7', 'node/9']);
});

test('a POI address links its settlement street and reports names absent from that scope', () => {
  const sources = fixtureSources();
  const firstSettlementRoad = structuredClone(sources.roads.features[2]);
  firstSettlementRoad.properties.entityId = 'way/30';
  firstSettlementRoad.geometry.coordinates = [[19.25, 42.44], [19.26, 42.44]];
  const municipalityRoad = structuredClone(firstSettlementRoad);
  municipalityRoad.properties.entityId = 'way/31';
  municipalityRoad.properties.name = 'Harbor Street';
  municipalityRoad.geometry.coordinates = [[19.36, 42.49], [19.38, 42.49]];
  sources.roads.features.push(firstSettlementRoad, municipalityRoad);

  placeOf(sources.places.features, 'node/2').properties['addr:street'] = 'No Such Street';
  placeOf(sources.places.features, 'node/4').properties['addr:street'] = 'Main Street';
  placeOf(sources.places.features, 'node/7').properties['addr:street'] = 'Harbor Street';
  placeOf(sources.places.features, 'node/7').geometry.coordinates = [19.37, 42.5];
  placeOf(sources.places.features, 'node/8').properties['addr:street'] = 'Unknown Street';
  placeOf(sources.places.features, 'node/8').geometry.coordinates = [19.37, 42.55];

  const {features, report} = seedPlacesWithReport(sources, {contractsDirectory});
  const nodeSix = placeOf(features, 'node/6');

  assert.equal(nodeSix.properties['addr:streetEntityId'], localStreetEntityId('node/settlement-2', 'market street'));
  assert.equal(placeOf(features, 'node/7').properties['addr:streetEntityId'],
    localStreetEntityId('relation/90000003', 'harbor street'));
  assert.equal(placeOf(features, 'node/4'), undefined);
  assert.deepEqual(report.addressLinks.matched.map(item => item.entityId), ['node/1', 'node/6', 'node/7']);
  assert.deepEqual(report.addressLinks.unlinked.map(item => [item.entityId, item.streetName, item.reason]), [
    ['node/2', 'No Such Street', 'no road with that name in its settlement'],
    ['node/4', 'Main Street', 'street name found only elsewhere'],
    ['node/8', 'Unknown Street', 'no road with that name in its municipality']
  ]);
});

test('a moved building POI is reported at the POI point, not the building label point', () => {
  const sources = fixtureSources();
  const place = placeOf(sources.places.features, 'way/3');
  place.properties['addr:street'] = 'Market Street';
  placeOf(sources.buildings.features, 'way/3').properties.labelPoint = [19.31, 42.49];

  const {features, report} = seedPlacesWithReport(sources, {contractsDirectory});

  assert.equal(placeOf(features, 'way/3'), undefined);
  assert.deepEqual(report.addressLinks.unlinked.find(item => item.entityId === 'way/3'), {
    entityId: 'way/3',
    streetName: 'Market Street',
    reason: 'street name found only elsewhere'
  });
});

test('invalid tags and links to non-buildings are reported instead of being guessed around', () => {
  const sources = fixtureSources();
  placeOf(sources.places.features, 'node/2').properties.buildingEntityId = 'node/100';
  placeOf(sources.places.features, 'node/8').properties.visibilityOverride = 9;

  const {features, report} = seedPlacesWithReport(sources, {contractsDirectory});

  assert.equal(placeOf(features, 'node/2'), undefined);
  assert.equal(placeOf(features, 'node/8').properties.visibilityOverride, undefined);
  assert.ok(report.unconverted.some(item => item.entityId === 'node/2' &&
    item.reason === 'buildingEntityId node/100 has no building in buildings.geojson'));
  assert.ok(report.unconverted.some(item => item.entityId === 'node/8' &&
    item.reason === 'visibilityOverride is not a version-5 value'));
  assert.equal(report.inputAccounting.balanced, true);
});

test('validation refuses retired fields, missing requirements, bad links and changed contract rules', t => {
  const sources = fixtureSources();
  const {features} = seed();
  const options = validationOptions(sources);

  assert.equal(validatePlacesFeatures(features, options).status, 'passed');
  const withRetiredField = structuredClone(features);
  withRetiredField[0].properties.osm_id = 'node/1';
  assert.throws(() => validatePlacesFeatures(withRetiredField, options),
    /osm_id is not in the version-5 places rules/);

  const withoutName = structuredClone(features);
  delete withoutName[0].properties.name;
  assert.throws(() => validatePlacesFeatures(withoutName, options), /name is required/);

  const badBuilding = structuredClone(features);
  badBuilding[0].properties.buildingEntityId = 'way/999';
  assert.throws(() => validatePlacesFeatures(badBuilding, options), /has no target in the named file/);

  const roadSegment = structuredClone(features);
  roadSegment[0].properties['addr:streetEntityId'] = 'way/10';
  assert.throws(() => validatePlacesFeatures(roadSegment, options), /has no target in the named file/);

  const directory = path.join(scratchDirectory, 'places-modified-contracts');
  fs.mkdirSync(directory, {recursive: true});
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  for (const filename of ['editor-layers.json', 'entity-identity.schema.json', 'source-entities.schema.json']) {
    fs.copyFileSync(path.join(contractsDirectory, filename), path.join(directory, filename));
  }
  const layersPath = path.join(directory, 'editor-layers.json');
  const layers = JSON.parse(fs.readFileSync(layersPath, 'utf8'));
  layers.bundleRules['5'].layers['places.geojson'].properties.name.maxLength = 3;
  fs.writeFileSync(layersPath, JSON.stringify(layers));
  assert.throws(() => validatePlacesFeatures(features, {...options, contractsDirectory: directory}), /invalid name/);
});

test('the CLI writes one places file and a report, and refuses an output inside a source directory', t => {
  const outputDirectory = path.join(scratchDirectory, 'places-cli');
  const linkPath = path.join(scratchDirectory, 'places-sources-link');
  fs.mkdirSync(scratchDirectory, {recursive: true});
  t.after(() => {
    fs.rmSync(outputDirectory, {recursive: true, force: true});
    if (fs.existsSync(linkPath)) fs.unlinkSync(linkPath);
  });
  const sourceHashes = fs.readdirSync(fixturesDirectory).map(filename =>
    hashFile(path.join(fixturesDirectory, filename)));

  execFileSync('node', [cliPath, '--source-directory', fixturesDirectory, '--output-directory', outputDirectory,
    '--contracts-directory', contractsDirectory, '--seeded-buildings-directory', fixturesDirectory],
  {encoding: 'utf8'});

  assert.deepEqual(fs.readdirSync(outputDirectory).sort(), ['places.geojson', 'seed-v5-places-report.json']);
  const places = JSON.parse(fs.readFileSync(path.join(outputDirectory, 'places.geojson'), 'utf8'));
  assert.equal(places.features.length, 5);
  const report = JSON.parse(fs.readFileSync(path.join(outputDirectory, 'seed-v5-places-report.json'), 'utf8'));
  assert.equal(report.inputAccounting.balanced, true);
  assert.equal(report.inputs.sources.length, 7);
  assert.deepEqual(fs.readdirSync(fixturesDirectory).map(filename =>
    hashFile(path.join(fixturesDirectory, filename))), sourceHashes);

  assert.throws(() => execFileSync('node', [cliPath, '--source-directory', fixturesDirectory,
    '--output-directory', path.join(repositoryRoot, 'data/sources'), '--contracts-directory', contractsDirectory,
    '--seeded-buildings-directory', fixturesDirectory],
  {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}), /outputDirectory must never write/);

  fs.symlinkSync(path.join(repositoryRoot, 'data/sources'), linkPath, 'dir');
  assert.throws(() => execFileSync('node', [cliPath, '--source-directory', fixturesDirectory,
    '--output-directory', path.join(linkPath, 'nested'), '--contracts-directory', contractsDirectory,
    '--seeded-buildings-directory', fixturesDirectory],
  {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}), /outputDirectory must never write/);
});
