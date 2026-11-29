// Seeds version-5 relief.geojson from today's contours and summits, moving the summit POIs onto their peaks. The
// Python helper rechecks every stated height against the enclosed contours in the file being written; it never edits a
// value. Findings stay in the report for review.
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readContract} from '../contracts.mjs';
import {
  addressStreetLink, allStreetEntityIds, collectionOf, copyStoredProperties, featureId, streetIdentityIndex
} from './merged-shared.mjs';
import {validateV5Layer} from './merged-validation.mjs';
import {identityFields} from './roads-shared.mjs';
import {movedPoiProperties, summitPoisByEntityId} from './relief-summits.mjs';

const filename = 'relief.geojson';
const toolDirectory = path.dirname(fileURLToPath(import.meta.url));
const pythonScript = path.join(toolDirectory, 'relief-checks.py');

function requireCondition(condition, message) {
  if (!condition) throw new Error(`seedRelief: ${message}`);
}

// A matched POI stays represented by its summit, so a failed move is a warning rather than an omitted feature. The
// warning lists the source tags that did not reach the summit, including every tag of an unsupported POI kind.
function poiWarning(poi, reason, movedProperties, summitProperties) {
  const factsLost = {};
  for (const [field, value] of Object.entries(poi.properties)) {
    if (value === undefined || value === null || identityFields.has(field)) continue;
    if (field === 'name' && summitProperties.name !== undefined) continue;
    if (Object.hasOwn(movedProperties, field)) continue;
    factsLost[field] = value;
  }
  return {
    entityId: featureId(poi),
    kind: poi.properties.kind,
    reason,
    'facts lost': factsLost
  };
}

function movedSummit(summit, poi, rules, streetIndex) {
  const properties = copyStoredProperties(summit.properties, rules);
  if (poi === undefined) return {properties};
  const streetName = poi.properties['addr:street'];
  const addressLink = typeof streetName === 'string'
    ? addressStreetLink(streetIndex, streetName, poi.geometry?.coordinates)
    : undefined;
  const streetEntityId = addressLink?.streetEntityId;
  const moved = movedPoiProperties(poi, properties, rules, streetEntityId);
  const unsupportedKind = poi.properties.kind !== undefined && moved.poiKind === undefined;
  return {properties: {...properties, ...moved}, moved, streetName, addressLink, streetEntityId, unsupportedKind};
}

function buildFeatures(sources, rules) {
  const contours = sources.contours.features.map(feature => ({
    type: 'Feature',
    geometry: feature.geometry,
    properties: copyStoredProperties(feature.properties, rules)
  }));
  const poiBySummitId = summitPoisByEntityId(sources.places, sources.summits);
  const streetIndex = streetIdentityIndex(sources);
  const summits = [];
  const warnings = [];
  const matchedAddresses = [];
  const unlinkedAddresses = [];
  const movedPoiIds = new Set();

  for (const summit of sources.summits.features) {
    const identifier = summit.properties.entityId;
    const poi = poiBySummitId.get(identifier);
    const result = movedSummit(summit, poi, rules, streetIndex);
    summits.push({type: 'Feature', geometry: summit.geometry, properties: result.properties});
    if (poi === undefined) continue;
    if (result.moved.poiKind !== undefined) movedPoiIds.add(identifier);
    if (result.unsupportedKind) {
      warnings.push(poiWarning(poi, 'poiKind is not a version-5 relief kind', result.moved, summit.properties));
    }
    if (typeof result.streetName === 'string' && result.streetEntityId === undefined) {
      unlinkedAddresses.push({
        entityId: featureId(poi),
        streetName: result.streetName,
        reason: result.addressLink.reason
      });
    } else if (typeof result.streetName === 'string') {
      matchedAddresses.push({
        entityId: featureId(poi),
        streetName: result.streetName,
        streetEntityId: result.streetEntityId
      });
    }
  }
  return {
    features: [...contours, ...summits], contours, summits, warnings,
    matchedPoiIds: new Set(poiBySummitId.keys()), movedPoiIds,
    addressLinks: {matched: matchedAddresses, unlinked: unlinkedAddresses}
  };
}

function runChecks(collection, python) {
  let stdout;
  try {
    stdout = execFileSync(python, [pythonScript], {
      input: JSON.stringify({collection}),
      encoding: 'utf8',
      maxBuffer: 128 * 1024 * 1024,
    });
  } catch (error) {
    const detail = error.stderr ? `\n${error.stderr}` : '';
    throw new Error(`relief checks failed: ${error.message}${detail}`, {cause: error});
  }
  try {
    return JSON.parse(stdout);
  } catch (error) {
    throw new Error('relief checks did not return JSON', {cause: error});
  }
}

function heightSummary(violation) {
  return `${violation.name} (${violation.ele} m, enclosing contour ${violation.enclosingContourElevation} m)`;
}

// Build the file and its review findings. A height finding is not edited away: the source owner decides whether OSM
// elevation or a contour is wrong in a later reviewed change.
export function buildRelief(sources, {
  contractsDirectory,
  python = process.env.PYTHON || 'python3'
} = {}) {
  requireCondition(contractsDirectory, 'a contracts directory is required');
  const rules = readContract(contractsDirectory, 'editor-layers.json').bundleRules['5'].layers[filename];
  requireCondition(rules, `${filename} has no version-5 rules`);
  const built = buildFeatures(sources, rules);
  const collection = collectionOf(built.features);
  const checks = runChecks(collection, python);
  const report = {
    inputs: {
      contours: sources.contours.features.length,
      summits: sources.summits.features.length,
      places: sources.places.features.length,
      summitPois: built.matchedPoiIds.size
    },
    matching: {
      rule: 'a place is a summit POI only when its entityId is a summit entityId',
      matched: built.matchedPoiIds.size,
      moved: built.movedPoiIds.size
    },
    outputs: {contour: built.contours.length, summit: built.summits.length},
    warnings: built.warnings,
    addressLinks: built.addressLinks,
    violations: checks.violations,
    crossings: checks.crossings,
    checks: {
      checkedContours: checks.checkedContours,
      checkedSummitsWithEle: checks.checkedSummitsWithEle,
      reference: checks.reference
    }
  };
  return {collection, report, violations: checks.violations};
}

// A caller that supplies findings asks for the strict within-file check as well as contract validation. The seed CLI
// records the findings as review work and still writes a structurally valid file.
export function validateSeededRelief(collection, contractsDirectory, options = {}) {
  const findings = [
    ...(options.violations ?? []).map(item => `summit ${heightSummary(item)}`),
    ...(options.crossings ?? []).map(item =>
      `crossing contours ${item.first} (${item.firstElevation} m) and ${item.second} (${item.secondElevation} m)`)
  ];
  if (findings.length > 0) throw new Error(`version-5 ${filename}: ${findings.join('; ')}`);
  return validateV5Layer(collection, filename, contractsDirectory, options);
}

export function seedRelief(sources, options = {}) {
  const {collection, report, violations} = buildRelief(sources, options);
  const links = {files: {'roads.geojson': allStreetEntityIds(sources)}};
  report.validation = validateV5Layer(collection, filename, options.contractsDirectory, {linkTargets: links});
  return {collection, report, violations};
}
