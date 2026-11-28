import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readContract} from '../tools/contracts.mjs';
import {
  seedShades,
  seedShadesWithReport,
  validateShadeFeatures,
} from '../tools/seed-v5/seed-shades.mjs';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const contractsDirectory = path.join(repositoryRoot, 'packages/contracts');
const fixturesDirectory = path.join(repositoryRoot, 'data/tests/fixtures/seed-v5');
const cliPath = path.join(repositoryRoot, 'data/tools/seed-v5/seed-shades.mjs');
const python = process.env.PYTHON || 'python3';

function readFixture(filename) {
  return JSON.parse(fs.readFileSync(path.join(fixturesDirectory, filename), 'utf8'));
}

function fixtureSources() {
  return {
    land: readFixture('land.geojson'),
    slopes: readFixture('slopes.geojson'),
    greenKinds: readFixture('provenance.json').relief.buildParameters.greenKinds,
  };
}

function shadeFor(features, greenAreaEntityId) {
  return features.find(feature => feature.properties.greenAreaEntityId === greenAreaEntityId);
}

function cliOutput(argumentsList) {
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

test('one shade is seeded per green area with shaded slope area', () => {
  const {features, report} = seedShadesWithReport(fixtureSources(), {contractsDirectory, python});

  assert.deepEqual(features.map(feature => feature.properties.greenAreaEntityId), ['way/1', 'way/2']);
  assert.equal(report.inputs.greenAreas, 3);
  assert.equal(report.inputs.slopes, 6);
  assert.equal(report.inputs.shadedSlopes, 5);
  assert.deepEqual(report.outputs.shadesByKind, {park: 1, woods: 1});
  assert.equal(report.outputs.shades, features.length);
});

test('shades use the version-5 model and report their source slope provenance', () => {
  const {features, report} = seedShadesWithReport(fixtureSources(), {contractsDirectory, python});

  for (const feature of features) {
    const properties = feature.properties;
    assert.equal(feature.geometry.type, 'MultiPolygon');
    assert.ok(feature.geometry.coordinates.length > 0);
    assert.equal(properties.kind, 'shade');
    assert.match(properties.entityId, /^derived:shade-[a-z0-9-]+$/);
    assert.match(properties.entityVersion, /^sha256:[a-f0-9]{64}$/);
    assert.equal(Object.hasOwn(properties, 'sourceSlopes'), false);
    assert.equal(Object.hasOwn(properties, 'aspect'), false);
    assert.equal(Object.hasOwn(properties, 'areaSquareMetres'), false);
    assert.equal(Object.hasOwn(properties, 'sunlitSide'), false);
    const sourceSlopes = report.sourceSlopesByShade[properties.entityId];
    assert.ok(sourceSlopes.length > 0);
    assert.ok(sourceSlopes.every(slope => slope.entityId && slope.entityVersion));
  }
});

test('disjoint clipped pieces become one MultiPolygon and a crossing slope clips to both areas', () => {
  const {features, report} = seedShadesWithReport(fixtureSources(), {contractsDirectory, python});
  const park = shadeFor(features, 'way/1');
  const woods = shadeFor(features, 'way/2');

  assert.equal(park.geometry.coordinates.length, 3);
  assert.deepEqual(
    report.sourceSlopesByShade[park.properties.entityId].map(slope => slope.entityId),
    [
      'derived:slope-shaded-a',
      'derived:slope-shaded-b',
      'derived:slope-shaded-crossing',
    ]
  );
  assert.deepEqual(
    report.sourceSlopesByShade[woods.properties.entityId].map(slope => slope.entityId),
    ['derived:slope-shaded-c', 'derived:slope-shaded-crossing']
  );
});

test('a green area without shaded slope area stays optional and every skipped item has a reason', () => {
  const {features, report} = seedShadesWithReport(fixtureSources(), {contractsDirectory, python});

  assert.equal(shadeFor(features, 'way/3'), undefined);
  assert.equal(report.unconvertedByReason['no shaded slope portion inside this green area'], 1);
  assert.equal(report.unconvertedByReason['aspect is sunlit, not shaded'], 1);
  assert.equal(report.unconvertedByReason['shaded slope has no shared area with a reviewed green area'], 1);
  assert.ok(report.unconverted.every(item => item.entityId && item.reason));
});

test('an invalid scratch copy fails validation and is deleted after the test', t => {
  const scratch = path.join(repositoryRoot, '.build/scratch/seed-v5-invalid-link');
  fs.mkdirSync(scratch, {recursive: true});
  t.after(() => fs.rmSync(scratch, {recursive: true, force: true}));

  const sources = fixtureSources();
  const features = seedShades(sources, {contractsDirectory, python});
  const broken = structuredClone(features);
  broken[0].properties.greenAreaEntityId = 'way/999';
  const copyPath = path.join(scratch, 'shades.geojson');
  fs.writeFileSync(copyPath, JSON.stringify({
    type: 'FeatureCollection', entitySchemaVersion: 1, features: broken,
  }));
  const copy = JSON.parse(fs.readFileSync(copyPath, 'utf8'));

  assert.throws(
    () => validateShadeFeatures(copy.features, sources.land, {contractsDirectory}),
    /greenAreaEntityId way\/999 has no green area in surface\.geojson/
  );
});

test('a second shade for one green area is rejected', () => {
  const sources = fixtureSources();
  const features = seedShades(sources, {contractsDirectory, python});
  const duplicate = structuredClone(features[0]);
  duplicate.properties.entityId = 'derived:shade-way-1-copy';
  duplicate.properties.entityVersion = 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const broken = [...features, duplicate];

  assert.throws(
    () => validateShadeFeatures(broken, sources.land, {contractsDirectory}),
    /at most one shade per green area: way\/1/
  );
});

test('a shade must stay a MultiPolygon allowed by the version-5 surface rules', () => {
  const sources = fixtureSources();
  const features = seedShades(sources, {contractsDirectory, python});
  const broken = structuredClone(features);
  broken[0].geometry.type = 'Polygon';

  assert.throws(
    () => validateShadeFeatures(broken, sources.land, {contractsDirectory}),
    /shade geometry must be MultiPolygon/
  );
});

test('the link pattern comes from the shared contract, not a second local copy', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-v5-contract-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  fs.cpSync(contractsDirectory, directory, {recursive: true});
  const rules = readContract(directory, 'editor-layers.json');
  rules.bundleRules['5'].layers['surface.geojson'].properties.greenAreaEntityId.pattern =
    '^relation/[0-9]+$';
  fs.writeFileSync(path.join(directory, 'editor-layers.json'), JSON.stringify(rules));

  const sources = fixtureSources();
  const features = seedShades(sources, {contractsDirectory, python});
  assert.throws(
    () => validateShadeFeatures(features, sources.land, {contractsDirectory: directory}),
    /invalid greenAreaEntityId/
  );
});

test('the CLI refuses to write into data/sources', () => {
  const output = cliOutput([
    '--source-directory', fixturesDirectory,
    '--output-directory', path.join(repositoryRoot, 'data/sources'),
    '--contracts-directory', contractsDirectory,
  ]);
  assert.match(output, /outputDirectory must never write into data\/sources/);
});

test('the CLI writes shades and a validation report to its directory argument', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-v5-cli-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  const outputDirectory = path.join(directory, 'seeded');

  const stdout = cliOutput([
    '--source-directory', fixturesDirectory,
    '--output-directory', outputDirectory,
    '--contracts-directory', contractsDirectory,
  ]);

  assert.match(stdout, /Output: shades 2 \(park=1, woods=1\)/);
  assert.match(stdout, /Contract validation: passed \(2 features, 2 links\)/);
  const collection = JSON.parse(fs.readFileSync(path.join(outputDirectory, 'shades.geojson'), 'utf8'));
  assert.equal(collection.entitySchemaVersion, 1);
  assert.equal(collection.features.length, 2);
  const report = JSON.parse(fs.readFileSync(
    path.join(outputDirectory, 'seed-v5-shades-report.json'), 'utf8'
  ));
  assert.equal(report.contractValidation.status, 'passed');
  assert.equal(report.inputs.sources.length, 3);
  assert.equal(Object.keys(report.sourceSlopesByShade).length, 2);
});
