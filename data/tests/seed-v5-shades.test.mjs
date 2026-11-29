import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readContract} from '../tools/contracts.mjs';
import {
  seedShadesWithReport,
  validateShadeFeatures,
} from '../tools/seed-v5/seed-shades.mjs';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const contractsDirectory = path.join(repositoryRoot, 'packages/contracts');
const fixturesDirectory = path.join(repositoryRoot, 'data/tests/fixtures/seed-v5');
const cliPath = path.join(repositoryRoot, 'data/tools/seed-v5/seed-shades.mjs');
const python = process.env.PYTHON || 'python3';
const greenKinds = readFixture('provenance.json').relief.buildParameters.greenKinds;

// Containment is strict, so validation needs no coordinate grid from the generated report.
function validationOptions() {
  return {contractsDirectory, greenKinds};
}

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
  assert.equal(Object.keys(report.geometryPrecision.byShade).length, features.length);
  assert.ok(report.geometryPrecision.total.areaDifferenceSquareMetres >= 0);
  assert.ok(report.geometryPrecision.total.greenOutlineBoundaryShare > 0);
  for (const feature of features) {
    const shadeId = feature.properties.entityId;
    assert.ok(Object.hasOwn(report.geometryPrecision.byShade[shadeId], 'areaDifferenceSquareMetres'));
    assert.ok(Object.hasOwn(report.geometryPrecision.byShade[shadeId], 'greenOutlineBoundaryShare'));
  }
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
  const {features} = seedShadesWithReport(sources, {contractsDirectory, python});
  const broken = structuredClone(features);
  broken[0].properties.greenAreaEntityId = 'way/999';
  const copyPath = path.join(scratch, 'shades.geojson');
  fs.writeFileSync(copyPath, JSON.stringify({
    type: 'FeatureCollection', entitySchemaVersion: 1, features: broken,
  }));
  const copy = JSON.parse(fs.readFileSync(copyPath, 'utf8'));

  assert.throws(
    () => validateShadeFeatures(copy.features, sources.land, validationOptions()),
    /greenAreaEntityId way\/999 has no green area in surface\.geojson/
  );
});

test('a shade outside its green area is rejected', () => {
  const sources = fixtureSources();
  const {features} = seedShadesWithReport(sources, {contractsDirectory, python});
  const broken = structuredClone(features);
  broken[0].geometry.coordinates = broken[0].geometry.coordinates.map(polygon =>
    polygon.map(ring => ring.map(([longitude, latitude]) => [longitude + 0.5, latitude])));

  assert.throws(
    () => validateShadeFeatures(broken, sources.land, validationOptions()),
    /shade geometry is outside greenAreaEntityId way\/1/
  );
});

test('strict containment accepts an outline vertex but rejects one grid cell outside', () => {
  const land = {
    type: 'FeatureCollection', entitySchemaVersion: 1,
    features: [{
      type: 'Feature', id: 'way/902',
      properties: {entityId: 'way/902', entityVersion: 5, kind: 'park'},
      geometry: {
        type: 'Polygon',
        coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]],
      },
    }],
  };
  const shade = {
    type: 'Feature', id: 'derived:shade-grid-edge',
    properties: {
      entityId: 'derived:shade-grid-edge',
      entityVersion: `sha256:${'c'.repeat(64)}`,
      kind: 'shade', greenAreaEntityId: 'way/902',
    },
    geometry: {
      type: 'MultiPolygon',
      coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]]],
    },
  };

  validateShadeFeatures([shade], land, validationOptions());

  const outside = structuredClone(shade);
  outside.geometry.coordinates[0][0][0] = [-1e-6, 0];
  assert.throws(
    () => validateShadeFeatures([outside], land, validationOptions()),
    /shade geometry is outside greenAreaEntityId way\/902/
  );
});

test('a shade edge crossing a concave notch is rejected', () => {
  const notchLand = {
    type: 'FeatureCollection', entitySchemaVersion: 1,
    features: [{
      type: 'Feature', id: 'way/900',
      properties: {entityId: 'way/900', entityVersion: 5, kind: 'park'},
      geometry: {
        type: 'Polygon',
        coordinates: [[
          [0, 0], [1, 0], [1, 0.4], [0.4, 0.4], [0.4, 0.6], [1, 0.6], [1, 1], [0, 1], [0, 0],
        ]],
      },
    }],
  };
  const notchShade = {
    type: 'Feature', id: 'derived:shade-notch',
    properties: {
      entityId: 'derived:shade-notch',
      entityVersion: `sha256:${'a'.repeat(64)}`,
      kind: 'shade', greenAreaEntityId: 'way/900',
    },
    geometry: {
      type: 'MultiPolygon',
      coordinates: [[[[0.2, 0.3], [0.8, 0.3], [0.8, 0.7], [0.2, 0.7], [0.2, 0.3]]]],
    },
  };
  assert.throws(
    () => validateShadeFeatures([notchShade], notchLand, validationOptions()),
    /shade geometry is outside greenAreaEntityId way\/900/
  );
});

test('a shade covering a hole in its green area is rejected', () => {
  const holeLand = {
    type: 'FeatureCollection', entitySchemaVersion: 1,
    features: [{
      type: 'Feature', id: 'way/901',
      properties: {entityId: 'way/901', entityVersion: 5, kind: 'park'},
      geometry: {
        type: 'Polygon',
        coordinates: [
          [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]],
          [[0.4, 0.4], [0.6, 0.4], [0.6, 0.6], [0.4, 0.6], [0.4, 0.4]],
        ],
      },
    }],
  };
  const holeShade = {
    type: 'Feature', id: 'derived:shade-hole',
    properties: {
      entityId: 'derived:shade-hole',
      entityVersion: `sha256:${'b'.repeat(64)}`,
      kind: 'shade', greenAreaEntityId: 'way/901',
    },
    geometry: {
      type: 'MultiPolygon',
      coordinates: [[[[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9], [0.1, 0.1]]]],
    },
  };
  assert.throws(
    () => validateShadeFeatures([holeShade], holeLand, validationOptions()),
    /shade geometry is outside greenAreaEntityId way\/901/
  );
});

test('a second shade for one green area is rejected', () => {
  const sources = fixtureSources();
  const {features} = seedShadesWithReport(sources, {contractsDirectory, python});
  const duplicate = structuredClone(features[0]);
  duplicate.properties.entityId = 'derived:shade-way-1-copy';
  duplicate.properties.entityVersion = 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const broken = [...features, duplicate];

  assert.throws(
    () => validateShadeFeatures(broken, sources.land, validationOptions()),
    /at most one shade per green area: way\/1/
  );
});

test('a shade must stay a MultiPolygon allowed by the version-5 surface rules', () => {
  const sources = fixtureSources();
  const {features} = seedShadesWithReport(sources, {contractsDirectory, python});
  const broken = structuredClone(features);
  broken[0].geometry.type = 'Polygon';

  assert.throws(
    () => validateShadeFeatures(broken, sources.land, validationOptions()),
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
  const {features} = seedShadesWithReport(sources, {contractsDirectory, python});
  assert.throws(
    () => validateShadeFeatures(features, sources.land, {
      ...validationOptions(), contractsDirectory: directory,
    }),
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
  assert.match(stdout, /Geometry: area difference .* green outline .*%/);
  assert.ok(Object.hasOwn(report.geometryPrecision, 'total'));
});
