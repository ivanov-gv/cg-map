// One-time version-5 shade seeder. Geometry is computed by the Shapely helper; this module reads
// the shared contracts, validates the result and owns the file boundary for the CLI.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {contractsDirectoryFrom, readContract} from '../contracts.mjs';
import {validateSourceEntities} from '../entity-identity.mjs';
import {isInsideRing} from '../ring-geometry.mjs';

const toolDirectory = path.dirname(fileURLToPath(import.meta.url));
const pythonScript = path.join(toolDirectory, 'shades.py');
const repositoryRoot = path.resolve(toolDirectory, '../../..');
const sourcesDirectory = path.join(repositoryRoot, 'data/sources');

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
  requireCondition(
    Array.isArray(greenKinds) && greenKinds.length > 0,
    'greenKinds must list the reviewed land kinds'
  );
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

// Return the ring lists of a GeoJSON polygon geometry; other geometry types have none.
function polygonRings(geometry) {
  if (geometry?.type === 'Polygon') return [geometry.coordinates];
  if (geometry?.type === 'MultiPolygon') return geometry.coordinates;
  return [];
}

// Return the signed distance in degrees from a point to an edge's line, with its length.
function signedDistanceDegrees(start, end, point) {
  const longitudeSpan = end[0] - start[0];
  const latitudeSpan = end[1] - start[1];
  const lengthDegrees = Math.hypot(longitudeSpan, latitudeSpan);
  if (lengthDegrees === 0) {
    return {distance: Math.hypot(point[0] - start[0], point[1] - start[1]), lengthDegrees};
  }
  const distance = (longitudeSpan * (point[1] - start[1]) -
    latitudeSpan * (point[0] - start[0])) / lengthDegrees;
  return {distance, lengthDegrees};
}

// Report whether a point lies within tolerance degrees of an edge and between its ends.
function pointOnEdge(point, start, end, tolerance) {
  const {distance, lengthDegrees} = signedDistanceDegrees(start, end, point);
  if (Math.abs(distance) > tolerance) return false;
  const alongDegreesSquared =
    (point[0] - start[0]) * (end[0] - start[0]) +
    (point[1] - start[1]) * (end[1] - start[1]);
  const isWithinEdgeEnds =
    alongDegreesSquared >= -tolerance * lengthDegrees &&
    alongDegreesSquared <= lengthDegrees * (lengthDegrees + tolerance);
  return isWithinEdgeEnds;
}

function pointOnRingEdge(point, ring, tolerance) {
  return ring.some((vertex, index) =>
    pointOnEdge(point, vertex, ring[(index + 1) % ring.length], tolerance));
}

// A point on any ring edge is inside (a shared outline is allowed); a point in a hole is not.
function pointInsideGreenPolygon(point, rings, tolerance) {
  if (rings.some(ring => pointOnRingEdge(point, ring, tolerance))) return true;
  if (!isInsideRing(point, rings[0])) return false;
  return rings.slice(1).every(hole => !isInsideRing(point, hole));
}

// Return the side of an edge's line as -1, 0 or 1; closeness is measured in degrees.
function edgeSide(start, end, point, tolerance) {
  const {distance} = signedDistanceDegrees(start, end, point);
  if (Math.abs(distance) <= tolerance) return 0;
  return distance > 0 ? 1 : -1;
}

// Only endpoints strictly on opposite sides count; a shared or touching edge does not cross.
function edgesCrossProperly(firstStart, firstEnd, secondStart, secondEnd, tolerance) {
  const firstEdgeEndsOnOppositeSides =
    edgeSide(firstStart, firstEnd, secondStart, tolerance) *
    edgeSide(firstStart, firstEnd, secondEnd, tolerance) < 0;
  const secondEdgeEndsOnOppositeSides =
    edgeSide(secondStart, secondEnd, firstStart, tolerance) *
    edgeSide(secondStart, secondEnd, firstEnd, tolerance) < 0;
  return firstEdgeEndsOnOppositeSides && secondEdgeEndsOnOppositeSides;
}

function ringEdgesCross(shadeRing, greenRing, tolerance) {
  for (let shadeIndex = 0; shadeIndex < shadeRing.length - 1; shadeIndex += 1) {
    for (let greenIndex = 0; greenIndex < greenRing.length - 1; greenIndex += 1) {
      if (edgesCrossProperly(shadeRing[shadeIndex], shadeRing[shadeIndex + 1],
        greenRing[greenIndex], greenRing[greenIndex + 1], tolerance)) return true;
    }
  }
  return false;
}

function ringsCross(shadeRings, greenRings, tolerance) {
  for (const shadeRing of shadeRings) {
    for (const greenRing of greenRings) {
      if (ringEdgesCross(shadeRing, greenRing, tolerance)) return true;
    }
  }
  return false;
}

function pointInsideShadePolygon(point, rings) {
  return isInsideRing(point, rings[0]) && rings.slice(1).every(hole => !isInsideRing(point, hole));
}

// A shade may touch a hole edge but must not fill a hole in its green area.
function greenHoleCoveredByShade(greenPolygons, shadePolygons) {
  return greenPolygons.some(rings =>
    rings.slice(1).some(hole => hole.some(vertex =>
      shadePolygons.some(shade => pointInsideShadePolygon(vertex, shade)))));
}

// Report whether the shade stays inside its green area: vertices, edges and holes all count.
function shadeInsideGreenArea(shadeGeometry, greenGeometry, tolerance) {
  const greenPolygons = polygonRings(greenGeometry);
  const greenRings = greenPolygons.flat();
  const shadePolygons = polygonRings(shadeGeometry);
  if (greenHoleCoveredByShade(greenPolygons, shadePolygons)) return false;
  for (const shadePolygon of shadePolygons) {
    const pointsInside = shadePolygon.flat().every(point =>
      greenPolygons.some(rings => pointInsideGreenPolygon(point, rings, tolerance)));
    if (!pointsInside || ringsCross(shadePolygon, greenRings, tolerance)) return false;
  }
  return true;
}

// Version-5 surface rules describe the editable shape; this pass checks source identity,
// kind, link target, one shade per area and geometry inside that linked green area.
export function validateShadeFeatures(features, land, {
  contractsDirectory, greenKinds, coordinateDecimals,
}) {
  requireCondition(contractsDirectory, 'a contracts directory is required');
  requireCondition(Number.isInteger(coordinateDecimals) && coordinateDecimals > 0,
    'coordinateDecimals must name the reviewed coordinate grid');
  // Reuse the reported coordinate grid as one tolerance instead of defining a second geometry rule.
  const coordinateTolerance = 10 ** -coordinateDecimals;
  const {surface, linkPattern} = loadSurfaceRules(contractsDirectory);
  const collection = {type: 'FeatureCollection', entitySchemaVersion: 1, features};
  validateSourceEntities(collection, {label: 'shades', contractsDirectory});

  requireCondition(
    Array.isArray(greenKinds) && greenKinds.length > 0,
    'greenKinds must list the reviewed land kinds'
  );
  const allowedGreenKinds = new Set(greenKinds);
  const targets = new Map();
  for (const feature of land.features) {
    const properties = feature?.properties;
    if (allowedGreenKinds.has(properties?.kind)) {
      targets.set(properties.entityId, {kind: properties.kind, geometry: feature.geometry});
    }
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
    const greenArea = targets.get(properties.greenAreaEntityId);
    requireCondition(
      shadeInsideGreenArea(feature.geometry, greenArea.geometry, coordinateTolerance),
      `${label}: shade geometry is outside greenAreaEntityId ${properties.greenAreaEntityId}`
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
    rules: 'editor-layers.json bundleRules.5 surface.geojson, source entity identity and green area containment',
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
  const contractValidation = validateShadeFeatures(result.features, sources.land, {
    contractsDirectory,
    greenKinds: sources.greenKinds,
    coordinateDecimals: result.report.outputs.coordinateDecimals,
  });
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
  console.log(`Geometry: area difference ${report.geometryPrecision.total.areaDifferenceSquareMetres} m2,` +
    ` green outline ${(report.geometryPrecision.total.greenOutlineBoundaryShare * 100).toFixed(2)}%`);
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
