// One-time version-5 shade seeder. Geometry is computed by the Shapely helper; this module reads
// the shared contracts, validates the result and owns the file boundary for the CLI.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {contractsDirectoryFrom, readContract} from '../contracts.mjs';
import {validateSourceEntities} from '../entity-identity.mjs';

const toolDirectory = path.dirname(fileURLToPath(import.meta.url));
const pythonScript = path.join(toolDirectory, 'shades.py');
const repositoryRoot = path.resolve(toolDirectory, '../../..');
const sourcesDirectory = path.join(repositoryRoot, 'data/sources');
const nonGreenLandKinds = new Set(['country', 'context']);

function requireCondition(condition, message) {
  if (!condition) throw new Error(`seedShades: ${message}`);
}

function optionValue(argv, flag, fallback) {
  const index = argv.indexOf(flag);
  if (index < 0) return fallback;
  const value = argv[index + 1];
  requireCondition(value && !value.startsWith('--'), `${flag} needs a value`);
  return value;
}

function contractGreenKinds(contractsDirectory) {
  const schema = readContract(contractsDirectory, 'source-land-water.schema.json');
  return schema.$defs.landKind.enum.filter(kind => !nonGreenLandKinds.has(kind));
}

function loadSurfaceRules(contractsDirectory) {
  const rules = readContract(contractsDirectory, 'editor-layers.json').bundleRules?.['5'];
  requireCondition(rules, 'editor-layers.json has no version-5 rule set');
  const surface = rules.layers?.['surface.geojson'];
  requireCondition(surface, 'version-5 rules have no surface.geojson layer');
  requireCondition(surface.geometries?.includes('MultiPolygon'), 'version-5 surface rules refuse MultiPolygon');
  requireCondition(surface.editableKinds?.includes('shade'), 'version-5 surface rules refuse the shade kind');
  requireCondition(surface.properties?.kind?.enum?.includes('shade'), 'version-5 surface kind enum has no shade');
  const linkRule = surface.properties?.greenAreaEntityId;
  requireCondition(linkRule?.reference === 'surface.geojson', 'greenAreaEntityId must reference surface.geojson');
  requireCondition(typeof linkRule.pattern === 'string', 'greenAreaEntityId has no contract pattern');
  let linkPattern;
  try {
    linkPattern = new RegExp(linkRule.pattern);
  } catch {
    throw new Error('seedShades: greenAreaEntityId has an invalid contract pattern');
  }
  return {surface, linkPattern};
}

function validateInputs(sources, {contractsDirectory}) {
  const {land, slopes, greenKinds} = sources;
  validateSourceEntities(land, {label: 'land.geojson', contractsDirectory});
  validateSourceEntities(slopes, {label: 'slopes.geojson', contractsDirectory});
  requireCondition(Array.isArray(greenKinds) && greenKinds.length > 0, 'greenKinds must list the reviewed land kinds');
  const allowed = new Set(contractGreenKinds(contractsDirectory));
  for (const kind of greenKinds) {
    requireCondition(allowed.has(kind), `green kind ${kind} is not a land cover kind`);
  }
}

function hasSourceSlopeProvenance(slopes) {
  return Array.isArray(slopes) && slopes.length > 0 &&
    slopes.every(slope =>
      typeof slope?.entityId === 'string' && typeof slope.entityVersion === 'string');
}

// Slope identities and versions belong to the run report: merged pieces cannot claim one upstream ID.
function validateSeedReport(report, features) {
  requireCondition(report?.sourceSlopesByShade && typeof report.sourceSlopesByShade === 'object',
    'report has no sourceSlopesByShade');
  for (const feature of features) {
    const identifier = feature.properties?.entityId ?? 'an unnamed shade';
    requireCondition(!Object.hasOwn(feature.properties ?? {}, 'sourceSlopes'),
      `${identifier}: sourceSlopes belongs in the report, not the feature`);
    requireCondition(hasSourceSlopeProvenance(report.sourceSlopesByShade[identifier]),
      `${identifier}: missing source slope provenance in the report`);
  }
}

// Version-5 surface rules describe the editable shape; the inside, optional and one-per-area
// rules come from the lead plan and are checked by the geometry helper and this link pass.
export function validateShadeFeatures(features, land, {contractsDirectory}) {
  requireCondition(contractsDirectory, 'a contracts directory is required');
  const {surface, linkPattern} = loadSurfaceRules(contractsDirectory);
  const collection = {type: 'FeatureCollection', entitySchemaVersion: 1, features};
  validateSourceEntities(collection, {label: 'shades', contractsDirectory});

  const greenKinds = new Set(contractGreenKinds(contractsDirectory));
  const targets = new Map();
  for (const feature of land.features) {
    const properties = feature?.properties;
    if (greenKinds.has(properties?.kind)) targets.set(properties.entityId, properties.kind);
  }

  const linkedAreas = new Set();
  for (const [index, feature] of features.entries()) {
    const label = `shade feature ${index}`;
    const properties = feature?.properties ?? {};
    requireCondition(feature?.type === 'Feature', `${label}: expected a Feature`);
    requireCondition(feature.geometry?.type === 'MultiPolygon', `${label}: shade geometry must be MultiPolygon`);
    requireCondition(properties.kind === 'shade' && surface.properties.kind.enum.includes(properties.kind), `${label}: wrong kind`);
    requireCondition(
      typeof properties.greenAreaEntityId === 'string' && linkPattern.test(properties.greenAreaEntityId),
      `${label}: invalid greenAreaEntityId`
    );
    requireCondition(
      targets.has(properties.greenAreaEntityId),
      `${label}: greenAreaEntityId ${properties.greenAreaEntityId} has no green area in surface.geojson`
    );
    requireCondition(
      !linkedAreas.has(properties.greenAreaEntityId),
      `${label}: at most one shade per green area: ${properties.greenAreaEntityId}`
    );
    linkedAreas.add(properties.greenAreaEntityId);
  }
  return {
    status: 'passed',
    checkedFeatures: features.length,
    checkedLinks: linkedAreas.size,
    rules: 'editor-layers.json bundleRules.5 surface.geojson and source entity identity',
  };
}

function runGeometry(sources, python) {
  let stdout;
  try {
    stdout = execFileSync(python, [pythonScript], {
      input: JSON.stringify(sources),
      encoding: 'utf8',
      maxBuffer: 128 * 1024 * 1024,
    });
  } catch (error) {
    const detail = error.stderr ? `\n${error.stderr}` : '';
    throw new Error(`seedShades: geometry helper failed: ${error.message}${detail}`, {cause: error});
  }
  try {
    return JSON.parse(stdout);
  } catch (error) {
    throw new Error('seedShades: geometry helper did not return JSON', {cause: error});
  }
}

// The object returned here is the shade array that #514 merges into surface.geojson.
export function seedShades(sources, options) {
  return seedShadesWithReport(sources, options).features;
}

// The CLI uses the same entry point and keeps the deterministic run report beside the shades.
export function seedShadesWithReport(sources, {contractsDirectory, python = process.env.PYTHON || 'python3'} = {}) {
  requireCondition(contractsDirectory, 'a contracts directory is required');
  validateInputs(sources, {contractsDirectory});
  const result = runGeometry(sources, python);
  requireCondition(Array.isArray(result?.features) && result.report, 'geometry helper returned an incomplete result');
  validateSeedReport(result.report, result.features);
  const contractValidation = validateShadeFeatures(result.features, sources.land, {contractsDirectory});
  return {features: result.features, report: {...result.report, contractValidation}};
}

function assertOutputDirectory(outputDirectory) {
  requireCondition(outputDirectory, 'Usage: seed-shades.mjs --output-directory <directory> --contracts-directory <directory>');
  const resolved = path.resolve(outputDirectory);
  const guarded = path.resolve(sourcesDirectory);
  requireCondition(
    resolved !== guarded && !resolved.startsWith(`${guarded}${path.sep}`),
    'outputDirectory must never write into data/sources'
  );
  return resolved;
}

function readSources(sourceDirectory) {
  const filenames = ['land.geojson', 'slopes.geojson', 'provenance.json'];
  const contents = filenames.map(filename => {
    const filenameOnDisk = path.join(sourceDirectory, filename);
    requireCondition(fs.existsSync(filenameOnDisk), `missing source file: ${filenameOnDisk}`);
    return fs.readFileSync(filenameOnDisk, 'utf8');
  });
  const provenance = JSON.parse(contents[2]);
  const greenKinds = provenance?.relief?.buildParameters?.greenKinds;
  requireCondition(Array.isArray(greenKinds), 'provenance has no relief.buildParameters.greenKinds');
  return {land: JSON.parse(contents[0]), slopes: JSON.parse(contents[1]), greenKinds};
}

function fileHash(filename) {
  return createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
}

function writeOutput(outputDirectory, result, sourceDirectory) {
  fs.mkdirSync(outputDirectory, {recursive: true});
  const collection = {type: 'FeatureCollection', entitySchemaVersion: 1, features: result.features};
  const shadesPath = path.join(outputDirectory, 'shades.geojson');
  const reportPath = path.join(outputDirectory, 'seed-v5-shades-report.json');
  const report = {
    ...result.report,
    inputs: {
      ...result.report.inputs,
      sources: ['land.geojson', 'slopes.geojson', 'provenance.json'].map(filename => ({
        filename,
        sha256: fileHash(path.join(sourceDirectory, filename)),
      })),
    },
  };
  fs.writeFileSync(shadesPath, `${JSON.stringify(collection, null, 2)}\n`);
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  return {shadesPath, reportPath, report};
}

function formatCounts(counts) {
  return Object.entries(counts).map(([name, count]) => `${name}=${count}`).join(', ') || 'none';
}

function printSummary(shadesPath, report) {
  console.log(`Shades written to ${shadesPath}`);
  console.log(`Input: green areas ${report.inputs.greenAreas} (${formatCounts(report.inputs.greenAreasByKind)});` +
    ` slopes ${report.inputs.slopes} (${formatCounts(report.inputs.slopesByAspect)})`);
  console.log(`Output: shades ${report.outputs.shades} (${formatCounts(report.outputs.shadesByKind)})`);
  console.log(`Unconverted ${report.unconverted.length}: ${formatCounts(report.unconvertedByReason)}`);
  console.log(`Contract validation: ${report.contractValidation.status}` +
    ` (${report.contractValidation.checkedFeatures} features, ${report.contractValidation.checkedLinks} links)`);
}

function main() {
  const argv = process.argv.slice(2);
  const contractsDirectory = contractsDirectoryFrom(argv, 'seed-shades.mjs');
  const outputDirectory = assertOutputDirectory(optionValue(argv, '--output-directory'));
  const sourceDirectory = path.resolve(optionValue(argv, '--source-directory', path.join(repositoryRoot, 'data/sources')));
  const python = optionValue(argv, '--python', process.env.PYTHON || 'python3');
  const sources = readSources(sourceDirectory);
  const result = seedShadesWithReport(sources, {contractsDirectory, python});
  const written = writeOutput(outputDirectory, result, sourceDirectory);
  printSummary(written.shadesPath, written.report);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
