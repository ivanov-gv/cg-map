import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildRelief, validateSeededRelief} from '../tools/seed-v5/relief.mjs';
import {summitPoiEntityIds} from '../tools/seed-v5/relief-summits.mjs';
import {seedSettlements} from '../tools/seed-v5/settlements.mjs';
import {seedRims, validateSeededRims} from '../tools/seed-v5/rims.mjs';
import {seedStops} from '../tools/seed-v5/stops.mjs';
import {validateV5Layer} from '../tools/seed-v5/merged-validation.mjs';
import {readSeedSources} from '../tools/seed-v5/merged-shared.mjs';
import {localStreetEntityId} from '../tools/seed-v5/street-identity.mjs';
import {pointInsideRings} from '../tools/seed-v5/buildings-validation.mjs';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const contractsDirectory = path.join(repositoryRoot, 'packages/contracts');
const sourceDirectory = path.join(repositoryRoot, 'data/tests/fixtures/seed-v5-merged');
const cliPath = path.join(repositoryRoot, 'data/tools/seed-v5/merged.mjs');
const sources = readSeedSources(sourceDirectory);
const settlementDecisions = JSON.parse(fs.readFileSync(
  path.join(sourceDirectory, 'settlement-decisions.json'), 'utf8'
)).decisions;
const python = process.env.PYTHON || 'python3';
const byId = (collection, entityId) => collection.features.find(feature =>
  feature.properties.entityId === entityId);

function sourcesWithSettlementDecisions(decisions) {
  return {
    ...structuredClone(sources),
    settlementDecisions: {version: 1, decisions}
  };
}

test('settlements and their areas share one file and only valid links survive', () => {
  const {collection, report} = seedSettlements(sourcesWithSettlementDecisions([]), {contractsDirectory, python});
  const properties = byId(collection, 'node/1').properties;

  assert.deepEqual(collection.features.map(feature => feature.properties.entityId), ['node/1', 'node/2', 'way/10']);
  assert.equal(properties.name, 'Hilltown');
  assert.equal(properties.population, 100);
  assert.equal(byId(collection, 'way/10').properties.settlementEntityId, 'node/1');
  assert.deepEqual(report.inputs, {settlements: 2, settlementAreas: 3});
  assert.deepEqual(report.outputs, {settlements: 2, settlementAreas: 1});
  assert.deepEqual(report.unconverted.map(item => item.entityId), ['way/11', 'way/12']);
  assert.match(report.unconverted[0].reason, /no settlementEntityId/);
  assert.match(report.unconverted[1].reason, /no settlementEntityId/);
});

test('a dangling source settlement link remains unconverted and names its missing target', () => {
  const unresolvedSources = sourcesWithSettlementDecisions([]);
  byId(unresolvedSources.settlementAreas, 'way/12').properties.settlementEntityId = 'node/999';
  const {collection, report} = seedSettlements(unresolvedSources, {contractsDirectory, python});
  const unconvertedArea = report.unconverted.find(item => item.entityId === 'way/12');

  assert.equal(byId(collection, 'way/12'), undefined);
  assert.match(unconvertedArea.reason, /settlementEntityId node\/999 does not exist/u);
});

test('an owner decision creates a deterministic settlement inside a concave area and links it', () => {
  const decidedSources = sourcesWithSettlementDecisions([settlementDecisions[0]]);
  const {collection, report} = seedSettlements(decidedSources, {contractsDirectory, python});
  const area = byId(collection, 'way/11');
  assert.ok(area, 'the decided settlement area was not seeded');
  const settlement = byId(collection, area.properties.settlementEntityId);
  assert.ok(settlement, 'the settlement area does not link to its generated point');
  const sourceArea = byId(decidedSources.settlementAreas, 'way/11');

  assert.equal(settlement.properties.kind, 'settlement');
  assert.equal(settlement.properties.name, 'Lonely area');
  assert.equal(settlement.properties.place, 'village');
  assert.match(settlement.properties.entityId, /^local:[0-9a-f-]{36}$/u);
  assert.deepEqual(Object.keys(settlement.properties).sort(), [
    'entityId', 'entityVersion', 'kind', 'name', 'place', 'source'
  ]);
  assert.equal(pointInsideRings([3.36, 3.36], sourceArea.geometry.coordinates), false);
  assert.equal(pointInsideRings(settlement.geometry.coordinates, sourceArea.geometry.coordinates), true);
  assert.equal(
    byId(seedSettlements(decidedSources, {contractsDirectory, python}).collection, 'way/11').properties.settlementEntityId,
    settlement.properties.entityId
  );
  assert.equal(report.appliedOwnerDecisions.length, 1);
  assert.equal(report.appliedOwnerDecisions[0].entityId, 'way/11');
  assert.equal(report.appliedOwnerDecisions[0].settlementEntityId, settlement.properties.entityId);
});

test('an owner decision links an existing settlement point', () => {
  const decidedSources = sourcesWithSettlementDecisions([settlementDecisions[1]]);
  delete byId(decidedSources.settlementAreas, 'way/12').properties.settlementEntityId;
  const {collection, report} = seedSettlements(decidedSources, {contractsDirectory, python});
  const area = byId(collection, 'way/12');

  assert.ok(area, 'the area linked to an existing point was not seeded');
  assert.equal(area.properties.settlementEntityId, 'node/2');
  assert.ok(byId(collection, 'node/2'), 'the selected existing settlement point is missing');
  assert.equal(report.appliedOwnerDecisions[0].outcome, 'link-existing-settlement');
  assert.equal(report.appliedOwnerDecisions[0].settlementEntityId, 'node/2');
});

test('an owner decision for an unknown settlement area fails loudly', () => {
  const unknownAreaDecision = {...settlementDecisions[0], entityId: 'way/999'};
  const decidedSources = sourcesWithSettlementDecisions([unknownAreaDecision]);

  assert.throws(
    () => seedSettlements(decidedSources, {contractsDirectory, python}),
    /settlement-decisions\.json: decision names way\/999, which is not in settlement-areas\.geojson/u
  );
});

test('a settlement keeps no rank, municipality, wikidata, capital or admin level', () => {
  const {collection} = seedSettlements(sources, {contractsDirectory});
  const properties = byId(collection, 'node/1').properties;

  for (const field of ['rank', 'municipality', 'wikidata', 'capital', 'admin_level']) {
    assert.equal(properties[field], undefined, `${field} is still stored`);
  }
  const broken = structuredClone(collection);
  broken.features[0].properties.rank = 'town';
  assert.throws(
    () => validateV5Layer(broken, 'settlements.geojson', contractsDirectory),
    /rank is not a version-5 settlements\.geojson field/u
  );
});

test('a settlement area names no settlement of its own and keeps one link', () => {
  const {collection} = seedSettlements(sources, {contractsDirectory});
  const area = byId(collection, 'way/10');

  assert.equal(area.properties.name, undefined);
  assert.equal(area.properties['name:en'], undefined);
  assert.equal(area.properties.entityVersion, 3);
  assert.equal(area.geometry.type, 'Polygon');
});

test('relief keeps contours and summits but drops every height-check field', () => {
  const {collection, report} = buildRelief(sources, {contractsDirectory});

  assert.equal(collection.features.filter(feature => feature.properties.kind === 'contour').length, 3);
  assert.equal(collection.features.filter(feature => feature.properties.kind === 'summit').length, 4);
  assert.deepEqual(report.inputs, {contours: 3, summits: 4, places: 3, summitPois: 2});
  assert.deepEqual(report.matching.matched, 2);
  assert.deepEqual(report.matching.moved, 2);
  const contour = byId(collection, 'derived:contour-100').properties;
  assert.equal(contour.elevation, 100);
  assert.equal(contour.index, undefined);
  const summit = byId(collection, 'node/1').properties;
  for (const field of ['demElevation', 'enclosingContourElevation', 'heightCheck', 'mismatch', 'mismatchReasons', 'surroundingDemElevation']) {
    assert.equal(summit[field], undefined, `${field} is still stored`);
  }
  assert.equal(byId(collection, 'node/3').properties.ele, undefined);
  assert.equal(byId(collection, 'node/3').id, undefined);
});

test('a summit POI moves onto the summit with its tags, kind and icon point', () => {
  const {collection} = buildRelief(sources, {contractsDirectory});
  const summit = byId(collection, 'node/1');

  assert.equal(summit.properties.poiKind, 'viewpoint');
  assert.deepEqual(summit.properties.iconPoint, [2, 2]);
  assert.equal(summit.properties['name:sr-Latn'], 'Visoki vrh');
  assert.equal(summit.properties.wikidata, 'Q123');
  assert.equal(summit.properties.name, 'High Peak');
  assert.equal(summit.properties['addr:streetEntityId'], localStreetEntityId('node/1', 'main street'));
  assert.equal(summit.properties['addr:housenumber'], '5');
  for (const field of ['category', 'visibilityLevel', 'standalone', 'id', 'source', 'addr:street']) {
    assert.equal(summit.properties[field], undefined, `${field} came along with the POI`);
  }
  assert.equal(byId(collection, 'node/9'), undefined, 'unrelated POIs stay out of relief');
});

test('the summit-POI matching function names exactly the POIs that are summits', () => {
  assert.deepEqual([...summitPoiEntityIds(sources.places, sources.summits)], ['node/1', 'node/4']);
});

test('an unmatched street is reported by entity and name, not guessed from a nearby street', () => {
  const {collection, report} = buildRelief(sources, {contractsDirectory});
  const farPeak = byId(collection, 'node/4');

  assert.equal(farPeak.properties['addr:streetEntityId'], undefined);
  assert.equal(farPeak.properties['addr:housenumber'], undefined);
  assert.deepEqual(report.addressLinks.unlinked, [{
    entityId: 'node/4',
    streetName: 'Never Street',
    reason: 'no road with that name in its municipality'
  }]);
});

test('an unsupported POI kind is warned about with every tag it cannot carry', () => {
  const unsupportedSources = structuredClone(sources);
  byId(unsupportedSources.places, 'node/1').properties.kind = 'unsupported-kind';
  const {collection, report} = buildRelief(unsupportedSources, {contractsDirectory});

  assert.equal(byId(collection, 'node/1').properties.poiKind, undefined);
  assert.equal(report.matching.matched, 2);
  assert.equal(report.matching.moved, 1);
  const warning = report.warnings.find(item => item.entityId === 'node/1');
  assert.match(warning.reason, /not a version-5 relief kind/u);
  for (const field of [
    'id', 'kind', 'category', 'source', 'standalone', 'visibilityLevel',
    'name:sr-Latn', 'wikidata', 'addr:street', 'addr:housenumber'
  ]) {
    assert.equal(warning['facts lost'][field], byId(unsupportedSources.places, 'node/1').properties[field],
      `${field} is not reported as lost`);
  }
});

test('every summit below an enclosing contour is named, without changing its height', () => {
  const {collection, report, violations} = buildRelief(sources, {contractsDirectory});

  assert.deepEqual(report.violations.map(item => item.name), ['Low Peak']);
  assert.equal(violations[0].ele, 150);
  assert.equal(violations[0].enclosingContourElevation, 200);
  assert.equal(byId(collection, 'node/2').properties.ele, 150);
  assert.throws(
    () => validateSeededRelief(collection, contractsDirectory, {violations, crossings: report.crossings}),
    /Low Peak/u
  );
});

test('canyon rims link the nearest same-named river line and report the missing one', () => {
  const {collection, report} = seedRims(sources, {contractsDirectory});

  assert.equal(byId(collection, 'derived:canyon-rim-a').properties.riverEntityId, 'way/10');
  assert.equal(byId(collection, 'derived:canyon-rim-b').properties.riverEntityId, 'way/11');
  assert.equal(byId(collection, 'derived:canyon-rim-c').properties.riverEntityId, undefined);
  assert.equal(byId(collection, 'derived:canyon-rim-a').properties.entityPart, 0);
  assert.equal(byId(collection, 'derived:canyon-rim-a').properties.method, 'dem-canyon-bank');
  for (const rim of collection.features) {
    assert.equal(rim.properties.river, undefined);
    assert.equal(rim.properties.lengthMetres, undefined);
    assert.equal(rim.id, undefined);
  }
  assert.deepEqual(report.warnings.map(item => item.entityId), ['derived:canyon-rim-c']);
  assert.match(report.warnings[0].reason, /Unknown/);
});

test('a rim with no river name is warned about without an undefined name in the reason', () => {
  const unnamedSources = structuredClone(sources);
  delete byId(unnamedSources.canyonRims, 'derived:canyon-rim-c').properties.river;
  const {collection, report} = seedRims(unnamedSources, {contractsDirectory});

  assert.equal(byId(collection, 'derived:canyon-rim-c').properties.riverEntityId, undefined);
  const warning = report.warnings.find(item => item.entityId === 'derived:canyon-rim-c');
  assert.match(warning.reason, /no river name in source canyon rim/u);
  assert.doesNotMatch(warning.reason, /undefined/u);
  assert.equal(warning['facts lost'].river, undefined);
});

test('a rim link to a river that is not in surface.geojson is refused', () => {
  const {collection} = seedRims(sources, {contractsDirectory});
  const broken = structuredClone(collection);
  byId(broken, 'derived:canyon-rim-a').properties.riverEntityId = 'way/999';

  assert.throws(
    () => validateV5Layer(broken, 'canyon-rims.geojson', contractsDirectory, {
      preservedFields: ['kind', 'method'],
      linkTargets: {'surface.geojson': new Set(['way/10', 'way/11', 'way/12'])}
    }),
    /unresolved riverEntityId way\/999/u
  );
});

test('a river polygon is not a valid riverEntityId target', () => {
  const {collection} = seedRims(sources, {contractsDirectory});
  const polygonSources = structuredClone(sources);
  polygonSources.water.features.push({
    type: 'Feature',
    geometry: {type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]]},
    properties: {entityId: 'way/999', entityVersion: 1, kind: 'river', name: 'River'}
  });
  const broken = structuredClone(collection);
  byId(broken, 'derived:canyon-rim-a').properties.riverEntityId = 'way/999';

  assert.throws(
    () => validateSeededRims(broken, polygonSources, contractsDirectory),
    /unresolved riverEntityId way\/999/u
  );
});

test('stops keep their identity, names and stop ID but drop lines, side and the ID copy', () => {
  const {collection, report} = seedStops(sources, {contractsDirectory});

  assert.deepEqual(collection.features.map(feature => feature.properties.stopId), ['1', '2']);
  assert.equal(byId(collection, 'epodgorica:1').properties.name, 'Stop A');
  assert.equal(byId(collection, 'epodgorica:1').properties['name:en'], 'Stop A En');
  assert.equal(byId(collection, 'epodgorica:2').properties['name:en'], undefined);
  for (const stop of collection.features) {
    assert.equal(stop.properties.lines, undefined);
    assert.equal(stop.properties.side, undefined);
    assert.equal(stop.id, undefined);
  }
  assert.deepEqual(report.outputs, {stops: 2});
});

test('duplicate stop IDs are refused by the version-5 check', () => {
  const {collection} = seedStops(sources, {contractsDirectory});
  const broken = structuredClone(collection);
  byId(broken, 'epodgorica:2').properties.stopId = '1';

  assert.throws(
    () => validateV5Layer(broken, 'transport-stops.geojson', contractsDirectory, {
      uniqueFields: ['stopId']
    }),
    /duplicate stopId 1/u
  );
});

test('the CLI writes all four files and a reviewed report into a scratch directory', t => {
  const scratch = path.join(repositoryRoot, '.build/scratch/seed-v5-merged-cli');
  fs.mkdirSync(scratch, {recursive: true});
  t.after(() => fs.rmSync(scratch, {recursive: true, force: true}));

  const output = execFileSync('node', [cliPath, scratch, '--contracts-directory', contractsDirectory,
    '--sources-directory', sourceDirectory], {encoding: 'utf8'});
  for (const filename of [
    'settlements.geojson', 'relief.geojson', 'canyon-rims.geojson',
    'transport-stops.geojson', 'seed-v5-merged-report.json'
  ]) {
    assert.ok(fs.existsSync(path.join(scratch, filename)), `${filename} was not written`);
  }
  const report = JSON.parse(fs.readFileSync(path.join(scratch, 'seed-v5-merged-report.json'), 'utf8'));
  assert.equal(report.validation.status, 'passed');
  assert.equal(report.outputs['settlements.geojson'].settlement, 3);
  assert.equal(report.outputs['settlements.geojson']['settlement-area'], 3);
  assert.equal(report.unconverted['settlements.geojson'].length, 0);
  assert.equal(report.appliedOwnerDecisions['settlements.geojson'].length, 2);
  assert.equal(report.outputs['relief.geojson'].contour, 3);
  assert.equal(report.outputs['canyon-rims.geojson'].rim, 3);
  assert.equal(report.outputs['transport-stops.geojson'].stop, 2);
  assert.equal(report.inputs['relief.geojson'].summitPois, 2);
  assert.equal(report.relief.matching.moved, 2);
  assert.deepEqual(report.relief.addressLinks.unlinked, [{
    entityId: 'node/4',
    streetName: 'Never Street',
    reason: 'no road with that name in its municipality'
  }]);
  assert.equal(report.warnings['relief.geojson'].length, 0);
  assert.equal(report.warnings['canyon-rims.geojson'].length, 1);
  assert.match(output, /Low Peak/u);
  assert.match(output, /Unconverted in settlements\.geojson: 0/u);
  assert.ok(output.includes(`Review report: ${path.join(scratch, 'seed-v5-merged-report.json')}`),
    'the report path was not printed');
});

test('the CLI refuses a directory inside data/sources', () => {
  const forbidden = path.join(repositoryRoot, 'data/sources/scratch');
  assert.throws(
    () => execFileSync('node', [cliPath, forbidden, '--contracts-directory', contractsDirectory,
      '--sources-directory', sourceDirectory], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}),
    /refuses to write into data\/sources/u
  );
  assert.equal(fs.existsSync(forbidden), false);
});

test('the CLI refuses a symlinked path that resolves into data/sources', t => {
  const scratch = path.join(repositoryRoot, '.build/scratch/seed-v5-merged-symlink');
  const link = path.join(scratch, 'sources-link');
  fs.mkdirSync(scratch, {recursive: true});
  fs.symlinkSync(path.join(repositoryRoot, 'data/sources'), link, 'dir');
  t.after(() => {
    fs.rmSync(link, {force: true});
    fs.rmSync(scratch, {recursive: true, force: true});
  });

  assert.throws(
    () => execFileSync('node', [cliPath, path.join(link, 'scratch'), '--contracts-directory', contractsDirectory,
      '--sources-directory', sourceDirectory], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}),
    /refuses to write into data\/sources/u
  );
});
