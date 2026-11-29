// One-time version-5 places seed. A POI that is another object moves with that object's seeder; the rest keep their own
// feature. Addresses join the one street identity, and every input POI is either written or named in the report.
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {contractsDirectoryFrom, readContract} from '../contracts.mjs';
import {serializeSourceCollection} from '../source-json.mjs';
import {isAllowedValue} from './buildings-validation.mjs';
import {buildingSelfPoiEntityIds} from './seed-buildings.mjs';
import {addressStreetLink, collectionOf, streetIdentityIndex} from './merged-shared.mjs';
import {representativePoint} from './street-identity.mjs';
import {lakePoiMatches} from './seed-surface.mjs';
import {validatePlacesFeatures} from './places-validation.mjs';
import {summitPoiEntityIds} from './relief-summits.mjs';

const toolDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(toolDirectory, '../../..');
const defaultSourcesDirectory = path.join(repositoryRoot, 'data/sources');
export const seedReportFileName = 'seed-v5-places-report.json';
const layerName = 'places.geojson';
const identityFields = new Set(['entityId', 'entityVersion', 'entityPart']);
const sourceFilenames = {
  places: layerName,
  roads: 'roads.geojson',
  settlementAreas: 'settlement-areas.geojson',
  municipalities: 'municipalities.geojson',
  summits: 'summits.geojson',
  water: 'water.geojson'
};

function requireCondition(condition, message) {
  if (!condition) throw new Error(`seedPlaces: ${message}`);
}

function optionValue(argv, flag, fallback) {
  const index = argv.indexOf(flag);
  if (index < 0) return fallback;
  const value = argv[index + 1];
  requireCondition(value && !value.startsWith('--'), `${flag} needs a value`);
  return value;
}

function readJson(directory, filename) {
  return JSON.parse(fs.readFileSync(path.join(directory, filename), 'utf8'));
}

function displayName(properties) {
  return properties.name ?? properties.entityId ?? 'unnamed';
}

function recordDropped(report, field) {
  report.droppedFields[field] = (report.droppedFields[field] ?? 0) + 1;
}

function recordFinding(report, properties, reason) {
  const item = {
    type: 'poi',
    entityId: properties.entityId ?? null,
    name: displayName(properties),
    kind: properties.kind ?? null,
    reason
  };
  report.unconverted.push(item);
  report.unconvertedByReason[reason] = (report.unconvertedByReason[reason] ?? 0) + 1;
}

// A POI with no same-ID output has exactly one named destination or one reason it is omitted. The count below proves
// that no source POI disappears without a report entry.
function recordAccounting(report, properties, outcome, into, reason) {
  const entry = {
    type: 'poi',
    entityId: properties.entityId ?? null,
    name: displayName(properties),
    kind: properties.kind ?? null,
    outcome,
    into,
    reason
  };
  report.inputAccounting.entries.push(entry);
}

function recordMove(report, properties, destination, reason) {
  const identity = properties.entityId;
  recordAccounting(report, properties, 'moved', [identity], reason);
  report.moved[destination].push({entityId: identity, name: displayName(properties), kind: properties.kind ?? null,
    reason});
  report.inputs.moved[destination] += 1;
}

function recordOmit(report, properties, reason) {
  recordFinding(report, properties, reason);
  recordAccounting(report, properties, 'omitted', [], reason);
}

function movedDestinations(entityId, destinations) {
  return Object.entries(destinations)
    .filter(([, identifiers]) => identifiers.has(entityId))
    .map(([name]) => name);
}

function seededBuildingIds(features) {
  return new Set(features
    .filter(feature => feature?.properties?.kind === 'building' && feature.properties.entityId !== undefined)
    .map(feature => feature.properties.entityId));
}

// Every street identity in the validation set comes from the same road grouping used to create its link.
function seededStreetIds(streetIndex) {
  return new Set(streetIndex.identifiersByScopeAndName.values());
}

function buildingLinkProblem(buildingEntityId, buildingIds) {
  if (buildingEntityId === undefined) return undefined;
  return buildingIds.has(buildingEntityId) ? undefined
    : `buildingEntityId ${buildingEntityId} has no building in buildings.geojson`;
}

// The contract names the fields. Fields outside it are left behind, and a stated value the contract refuses is dropped
// with a reason instead of being guessed at or softened.
function copyPlaceProperties(source, rules, report) {
  const copied = {};
  for (const field of identityFields) {
    if (source[field] !== undefined) copied[field] = source[field];
  }
  const refusals = [];
  for (const [field, definition] of Object.entries(rules.properties)) {
    const value = source[field];
    if (value === undefined) continue;
    if (field === 'addr:streetEntityId') {
      recordDropped(report, field);
      continue;
    }
    if (!isAllowedValue(value, definition)) {
      recordDropped(report, field);
      refusals.push(field);
      continue;
    }
    copied[field] = value;
  }
  for (const field of Object.keys(source)) {
    if (!identityFields.has(field) && !rules.properties[field]) recordDropped(report, field);
  }
  return {copied, refusals};
}

function requiredProblem(properties, geometry, rules) {
  if (geometry?.type !== 'Point') return 'POI has no Point geometry';
  for (const [field, definition] of Object.entries(rules.properties)) {
    if (definition.required === true && properties[field] === undefined) return `${field} is required`;
  }
  return undefined;
}

function recordAddressFinding(report, properties, streetName, reason, recordUnconvertedFinding) {
  if (recordUnconvertedFinding) recordFinding(report, properties, reason);
  report.addressLinks.unlinked.push({
    entityId: properties.entityId ?? null,
    streetName,
    reason
  });
}

function placeAddressPosition(source) {
  if (source.geometry?.type === 'Point') return source.geometry.coordinates;
  return representativePoint(source.geometry);
}

// Resolve every POI address, including moved POIs, before the owning seeder writes its link.
function streetLinkForPlace(source, streetIndex, report, position, recordUnconvertedFinding) {
  const streetName = source['addr:street'];
  if (typeof streetName !== 'string') return undefined;
  const link = addressStreetLink(streetIndex, streetName, position);
  if (link.streetEntityId === undefined) {
    recordAddressFinding(report, source, streetName, link.reason, recordUnconvertedFinding);
    return undefined;
  }
  report.addressLinks.matched.push({
    entityId: source.entityId ?? null,
    streetName,
    streetEntityId: link.streetEntityId
  });
  return link.streetEntityId;
}

function emptyReport(sources) {
  const count = collection => collection?.features?.length ?? 0;
  return {
    inputs: {
      places: count(sources.places),
      roads: count(sources.roads),
      settlementAreas: count(sources.settlementAreas),
      municipalities: count(sources.municipalities),
      summits: count(sources.summits),
      water: count(sources.water),
      buildings: count(sources.buildings),
      moved: {building: 0, summit: 0, lake: 0}
    },
    outputs: {places: 0, withBuildingLink: 0, withStreetLink: 0, withVisibilityOverride: 0},
    moved: {building: [], summit: [], lake: []},
    inputAccounting: {entries: [], counts: {}, balanced: false},
    unconverted: [],
    unconvertedByReason: {},
    droppedFields: {},
    addressLinks: {matched: [], unlinked: []},
    contractValidation: null
  };
}

// Each destination set comes from the seeder that owns the target object. The places seed must not restate an identity
// rule that another seeder already applies.
function movedDestinationSets(sources) {
  return {
    building: buildingSelfPoiEntityIds(sources.places.features),
    summit: summitPoiEntityIds(sources.places, sources.summits),
    lake: new Set(lakePoiMatches(sources.places, sources.water).keys())
  };
}

function moveReasons() {
  return {
    building: 'stored as business tags and iconPoint on its building by the version-5 buildings seed',
    summit: 'moved onto its summit by the version-5 relief seed',
    lake: 'stored as business tags and iconPoint on its lake by the version-5 surface seed'
  };
}

function seedPlaceFeatures(sources, context) {
  const {rules, report, destinations, buildingIds, streetIndex} = context;
  const reasons = moveReasons();
  const features = [];
  for (const source of sources.places.features) {
    const properties = source?.properties ?? {};
    const entityId = properties.entityId;
    if (entityId === undefined) {
      recordOmit(report, properties, 'POI has no entityId');
      continue;
    }
    const matches = movedDestinations(entityId, destinations);
    const addressPosition = placeAddressPosition(source);
    const streetEntityId = streetLinkForPlace(
      properties,
      streetIndex,
      report,
      addressPosition,
      matches.length === 0
    );
    if (matches.length > 1) {
      recordOmit(report, properties, `POI matches ${matches.join(' and ')} destinations`);
      continue;
    }
    if (matches.length === 1) {
      recordMove(report, properties, matches[0], reasons[matches[0]]);
      continue;
    }
    const linkProblem = buildingLinkProblem(properties.buildingEntityId, buildingIds);
    if (linkProblem !== undefined) {
      recordOmit(report, properties, linkProblem);
      continue;
    }
    const {copied, refusals} = copyPlaceProperties(properties, rules, report);
    for (const field of refusals) recordFinding(report, properties, `${field} is not a version-5 value`);
    const refusedRequired = refusals.filter(field => field === 'name' || field === 'kind');
    if (refusedRequired.length > 0) {
      recordOmit(report, properties, `${refusedRequired.join(' and ')} is not a version-5 value`);
      continue;
    }
    const missing = requiredProblem(copied, source.geometry, rules);
    if (missing !== undefined) {
      recordOmit(report, properties, missing);
      continue;
    }
    if (streetEntityId !== undefined) copied['addr:streetEntityId'] = streetEntityId;
    features.push({type: 'Feature', geometry: source.geometry, properties: copied});
  }
  return features;
}

function finishReport(report, features) {
  report.outputs.places = features.length;
  report.outputs.withBuildingLink = features
    .filter(feature => feature.properties.buildingEntityId !== undefined).length;
  report.outputs.withStreetLink = features
    .filter(feature => feature.properties['addr:streetEntityId'] !== undefined).length;
  report.outputs.withVisibilityOverride = features
    .filter(feature => feature.properties.visibilityOverride !== undefined).length;
  report.inputAccounting.counts = {
    places: {
      inputs: report.inputs.places,
      sameIdOutput: features.length,
      accounted: report.inputAccounting.entries.length
    }
  };
  report.inputAccounting.balanced = report.inputs.places === features.length + report.inputAccounting.entries.length;
  requireCondition(report.inputAccounting.balanced,
    'input accounting does not reconcile places with outputs and named entries');
  return report;
}

// Sources are plain feature collections so tests can use small fixtures; the CLI reads them from separate directories.
export function seedPlacesWithReport(sources, {contractsDirectory} = {}) {
  requireCondition(contractsDirectory, 'a contracts directory is required');
  const rules = readContract(contractsDirectory, 'editor-layers.json').bundleRules?.['5']?.layers?.[layerName];
  requireCondition(rules, `editor-layers.json has no version-5 ${layerName} rules`);
  for (const name of [...Object.keys(sourceFilenames), 'buildings']) {
    requireCondition(Array.isArray(sources?.[name]?.features), `${name}.geojson has no features`);
  }
  const report = emptyReport(sources);
  const streetIndex = streetIdentityIndex(sources);
  const features = seedPlaceFeatures(sources, {
    rules,
    report,
    destinations: movedDestinationSets(sources),
    buildingIds: seededBuildingIds(sources.buildings.features),
    streetIndex
  });
  finishReport(report, features);
  report.contractValidation = validatePlacesFeatures(features, {
    contractsDirectory,
    rules,
    buildingEntityIds: seededBuildingIds(sources.buildings.features),
    streetEntityIds: seededStreetIds(streetIndex)
  });
  return {features, report, collection: collectionOf(features)};
}

export function seedPlaces(sources, options) {
  return seedPlacesWithReport(sources, options).features;
}

// Resolve symlinks even in missing ancestors: a link into data/sources must not pass the guard by ending early.
function canonicalPath(candidate) {
  let resolved = path.resolve(candidate);
  const missing = [];
  for (;;) {
    let stats;
    try {
      stats = fs.lstatSync(resolved);
    } catch {
      stats = undefined;
    }
    if (stats?.isSymbolicLink()) {
      resolved = path.resolve(path.dirname(resolved), fs.readlinkSync(resolved));
      continue;
    }
    if (stats) return path.join(fs.realpathSync(resolved), ...missing.reverse());
    const parent = path.dirname(resolved);
    if (parent === resolved) return resolved;
    missing.push(path.basename(resolved));
    resolved = parent;
  }
}

function assertOutputDirectory(outputDirectory, guardedDirectories) {
  requireCondition(outputDirectory,
    'Usage: seed-places.mjs --output-directory <directory> --seeded-buildings-directory <directory>');
  const resolved = canonicalPath(outputDirectory);
  for (const guarded of guardedDirectories) {
    const guardedPath = canonicalPath(guarded);
    requireCondition(resolved !== guardedPath && !resolved.startsWith(`${guardedPath}${path.sep}`),
      'outputDirectory must never write into data/sources or the seeded buildings directory');
  }
  return resolved;
}

function sourceHash(directory, filename) {
  return createHash('sha256').update(fs.readFileSync(path.join(directory, filename))).digest('hex');
}

function readCliSources(sourceDirectory, seededBuildingsDirectory) {
  const sources = {};
  for (const [key, filename] of Object.entries(sourceFilenames)) {
    requireCondition(fs.existsSync(path.join(sourceDirectory, filename)), `missing source file: ${filename}`);
    sources[key] = readJson(sourceDirectory, filename);
  }
  requireCondition(fs.existsSync(path.join(seededBuildingsDirectory, 'buildings.geojson')),
    'missing seeded file: buildings.geojson');
  sources.buildings = readJson(seededBuildingsDirectory, 'buildings.geojson');
  return sources;
}

function writeOutput(outputDirectory, result, sourceDirectory, seededBuildingsDirectory) {
  fs.mkdirSync(outputDirectory, {recursive: true});
  const placesPath = path.join(outputDirectory, layerName);
  const reportPath = path.join(outputDirectory, seedReportFileName);
  const report = {
    ...result.report,
    inputs: {
      ...result.report.inputs,
      sources: [
        ...Object.values(sourceFilenames).map(filename => ({
          filename, directory: sourceDirectory, sha256: sourceHash(sourceDirectory, filename)
        })),
        {
          filename: 'buildings.geojson',
          directory: seededBuildingsDirectory,
          sha256: sourceHash(seededBuildingsDirectory, 'buildings.geojson')
        }
      ]
    }
  };
  fs.writeFileSync(placesPath, serializeSourceCollection(result.collection));
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  return {placesPath, reportPath, report};
}

function formatCounts(counts) {
  return Object.entries(counts).map(([name, count]) => `${name}=${count}`).join(', ') || 'none';
}

function printSummary(placesPath, report) {
  console.log(`Places written to ${placesPath}`);
  console.log(`Input: places ${report.inputs.places}; moved building ${report.inputs.moved.building},` +
    ` summit ${report.inputs.moved.summit}, lake ${report.inputs.moved.lake}`);
  console.log(`Output: places ${report.outputs.places} (building links ${report.outputs.withBuildingLink},` +
    ` street links ${report.outputs.withStreetLink}, visibility overrides ${report.outputs.withVisibilityOverride})`);
  console.log(`Street addresses: ${report.addressLinks.matched.length} linked,` +
    ` ${report.addressLinks.unlinked.length} unlinked`);
  console.log(`Findings ${report.unconverted.length}: ${formatCounts(report.unconvertedByReason)}`);
  const accounting = report.inputAccounting.counts.places;
  console.log(`Input accounting: ${accounting.sameIdOutput} same-id + ${accounting.accounted} named entries` +
    ` = ${accounting.inputs}, balanced=${report.inputAccounting.balanced}`);
  console.log(`Contract validation: ${report.contractValidation.status}` +
    ` (${report.contractValidation.checkedFeatures} features,` +
    ` ${report.contractValidation.checkedBuildingLinks} building links,` +
    ` ${report.contractValidation.checkedStreetLinks} street links)`);
}

function main() {
  const argv = process.argv.slice(2);
  const contractsDirectory = contractsDirectoryFrom(argv, 'seed-places.mjs');
  const seededBuildingsDirectory = path.resolve(optionValue(argv, '--seeded-buildings-directory'));
  requireCondition(seededBuildingsDirectory, '--seeded-buildings-directory is required');
  const sourceDirectory = path.resolve(optionValue(argv, '--source-directory', defaultSourcesDirectory));
  const outputDirectory = assertOutputDirectory(optionValue(argv, '--output-directory'),
    [defaultSourcesDirectory, seededBuildingsDirectory, sourceDirectory]);
  const sources = readCliSources(sourceDirectory, seededBuildingsDirectory);
  const result = seedPlacesWithReport(sources, {contractsDirectory});
  const written = writeOutput(outputDirectory, result, sourceDirectory, seededBuildingsDirectory);
  printSummary(written.placesPath, written.report);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
