// One-time version-5 buildings seed. Today's buildings keep their footprints and identities; labels, entrances and
// building POIs become stored facts on the same feature. Nothing here writes into data/sources.
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {contractsDirectoryFrom} from '../contracts.mjs';
import {entranceBearing} from '../building-entrances.mjs';
import {serializeSourceCollection} from '../source-json.mjs';
import {addressStreetLink, streetIdentityIndex} from './merged-shared.mjs';
import {representativePoint} from './street-identity.mjs';
import {
  contractRuleLocation,
  distanceToOutlineMetres,
  isAllowedValue,
  loadBuildingRules,
  polygonRings,
  pointInsideRings,
  requireRule,
  validateBuildingFeatures
} from './buildings-validation.mjs';

const toolDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(toolDirectory, '../../..');
const defaultSourcesDirectory = path.join(repositoryRoot, 'data/sources');
export const seedReportFileName = 'seed-v5-buildings-report.json';

const identityFields = new Set(['entityId', 'entityVersion', 'entityPart', 'kind']);
const droppedFields = new Set(['osm_id', 'id', 'footprintIndex', 'addr:street', 'addr:streetEntityId',
  'addr:streetEntityIds',
  'address_sources', 'entrances', 'building_number', 'lamela', 'category', 'visibilityLevel']);
// The version-5 building fields that carry a place's business card. Other place fields are provenance of the retired
// places snapshot, or are addresses that the building already owns.
const businessFields = ['name', 'name:en', 'name:sr-Latn', 'phone', 'website', 'email', 'opening_hours',
  'wheelchair', 'cuisine', 'wikidata', 'wikipedia', 'level'];
// A building may have its own name, but the rest of the business card needs a version-5 POI on that building.
const poiOnlyFields = new Set(businessFields.filter(field => field !== 'name' && field !== 'name:en'));

function optionValue(argv, flag, fallback) {
  const index = argv.indexOf(flag);
  if (index < 0) return fallback;
  const value = argv[index + 1];
  requireRule(value && !value.startsWith('--'), `${flag} needs a value`);
  return value;
}

function readJson(directory, filename) {
  return JSON.parse(fs.readFileSync(path.join(directory, filename), 'utf8'));
}

function displayName(properties) {
  return properties.name ?? properties['addr:housenumber'] ?? properties.entityId ?? 'unnamed';
}

function recordUnconverted(report, type, properties, reason, contractRule) {
  const item = {type, entityId: properties.entityId ?? null, name: displayName(properties), reason};
  if (contractRule) item.contractRule = contractRule;
  report.unconverted.push(item);
  report.unconvertedByReason[reason] = (report.unconvertedByReason[reason] ?? 0) + 1;
}

// A source object that does not keep its own same-shaped feature is named here: its entity ID, where its facts went and
// why it has no separate output. A converted building or entrance keeps its ID, so it needs no entry.
function recordAccounting(report, type, properties, outcome, into, reason, contractRule) {
  const entry = {
    type,
    entityId: properties.entityId ?? null,
    name: displayName(properties),
    outcome,
    reason
  };
  if (into !== undefined) entry.into = into;
  if (contractRule) entry.contractRule = contractRule;
  report.inputAccounting.entries.push(entry);
}

// An omitted building has no output for its labels or self-POIs to join, so the reason is kept for their accounting.
function omitBuilding(report, omittedReasons, properties, reason, contractRule) {
  recordUnconverted(report, 'building', properties, reason, contractRule);
  recordAccounting(report, 'building', properties, 'omitted', [], reason, contractRule);
  omittedReasons.set(properties.entityId, reason);
}

function recordLabelMerge(report, label, buildingId, result, accountedLabels) {
  const stored = result.stored.length > 0;
  const storedReason = stored ? `stored ${result.stored.join(', ')} on building ${buildingId}`
    : 'no label fact was stored';
  const reason = result.refusals.length ? `${storedReason}; ${result.refusals.join('; ')}` : storedReason;
  recordAccounting(report, 'label', label.properties ?? {}, stored ? 'merged' : 'omitted',
    stored ? [buildingId] : [], reason);
  accountedLabels.add(label);
}

function recordPoiMerge(report, place, buildingId, result, accountedPlaces) {
  recordAccounting(report, 'poi', place.properties ?? {}, result.stored ? 'merged' : 'omitted',
    result.stored ? [buildingId] : [],
    result.stored ? `${result.reason} ${buildingId}` : result.reason);
  accountedPlaces.add(place);
}

function omittedTargetReason(omittedReasons, targetId) {
  const buildingReason = omittedReasons.get(targetId);
  return buildingReason ? `building ${targetId} was not converted: ${buildingReason}`
    : 'no convertible building in buildings.geojson';
}

function recordDropped(report, field) {
  report.droppedFields[field] = (report.droppedFields[field] ?? 0) + 1;
}

function copyFields(target, source, names, rules, report, type) {
  for (const name of names) {
    const value = source[name];
    if (value === undefined) continue;
    if (!isAllowedValue(value, rules.properties[name])) {
      recordUnconverted(report, type, source, `${name} is not a version-5 value`);
      continue;
    }
    target[name] = value;
  }
}

// Recompute the link from the name and position; an extractor-provided way ID is not a street identity.
function withStreetLink(target, source, streetIndex, report, position) {
  const streetName = source['addr:street'];
  if (typeof streetName !== 'string') return;
  const link = addressStreetLink(streetIndex, streetName, position);
  const address = {entityId: source.entityId ?? null, streetName};
  if (link.streetEntityId === undefined) {
    report.addressLinks.unlinked.push({...address, reason: link.reason});
    return;
  }
  target.properties['addr:streetEntityId'] = link.streetEntityId;
  report.addressLinks.matched.push({...address, streetEntityId: link.streetEntityId});
  report.streetLinks[link.streetEntityId] = {scopeEntityId: link.scopeEntityId, streetName};
}

function labelIndex(labels, report, accountedLabels) {
  const byBuilding = new Map();
  for (const label of labels) {
    const properties = label.properties ?? {};
    const buildingId = properties.entityId;
    if (buildingId === undefined) {
      recordAccounting(report, 'label', properties, 'omitted', [], 'label has no entityId');
      accountedLabels.add(label);
      continue;
    }
    if (byBuilding.has(buildingId)) {
      recordAccounting(report, 'label', properties, 'omitted', [], 'another label already names this building');
      accountedLabels.add(label);
      continue;
    }
    byBuilding.set(buildingId, label);
  }
  return byBuilding;
}

function entranceBearingIndex(labels) {
  const byEntrance = new Map();
  for (const label of labels) {
    for (const entrance of label.properties?.entrances ?? []) {
      if (entrance?.id !== undefined) byEntrance.set(entrance.id, entrance.bearing);
    }
  }
  return byEntrance;
}

// The POIs this seeder stores on the building that is the same object. `places` may be a FeatureCollection or a
// feature array; callers that drop POIs from places.geojson use this set instead of repeating the identity rule.
export function buildingSelfPoiEntityIds(places) {
  const features = Array.isArray(places) ? places : places?.features ?? [];
  return new Set(features
    .filter(feature => {
      const properties = feature?.properties ?? {};
      return properties.entityId !== undefined && properties.entityId === properties.buildingEntityId;
    })
    .map(feature => feature.properties.entityId));
}

function poiIndex(places, report, accountedPlaces) {
  const byBuilding = new Map();
  const selfPoiIds = buildingSelfPoiEntityIds(places);
  for (const place of places) {
    const properties = place.properties ?? {};
    if (properties.entityId === undefined) {
      recordAccounting(report, 'poi', properties, 'omitted', [], 'POI has no entityId');
      accountedPlaces.add(place);
      continue;
    }
    if (!selfPoiIds.has(properties.entityId)) {
      recordAccounting(report, 'poi', properties, 'omitted', [],
        `not a self-POI; buildingEntityId is ${properties.buildingEntityId ?? 'absent'}`);
      accountedPlaces.add(place);
      continue;
    }
    if (byBuilding.has(properties.entityId)) {
      const reason = 'more than one place claims this building identity';
      recordUnconverted(report, 'poi', properties, reason);
      recordAccounting(report, 'poi', properties, 'omitted', [], reason);
      accountedPlaces.add(place);
      continue;
    }
    byBuilding.set(properties.entityId, place);
  }
  return byBuilding;
}

function mergeLabel(target, sourceBuilding, label, rings, rules, report) {
  if (!label) return undefined;
  const stored = [];
  const refusals = [];
  const point = label.geometry?.coordinates;
  if (isAllowedValue(point, rules.properties.labelPoint) && pointInsideRings(point, rings)) {
    target.properties.labelPoint = point;
    stored.push('labelPoint');
  } else {
    const reason = 'labelPoint lies outside the footprint';
    refusals.push(reason);
    recordUnconverted(report, 'building', sourceBuilding.properties, reason);
  }
  const number = label.properties['addr:housenumber'];
  const buildingNumber = target.properties['addr:housenumber'];
  if (number !== undefined) {
    if (buildingNumber !== undefined) {
      if (buildingNumber !== number) {
        report.houseNumberConflicts.push({
          entityId: target.properties.entityId,
          buildingNumber,
          labelNumber: number
        });
      }
    } else if (target.properties.nohousenumber !== undefined) {
      const reason = 'label number conflicts with nohousenumber';
      refusals.push(reason);
      recordUnconverted(report, 'building', sourceBuilding.properties, reason);
    } else if (!isAllowedValue(number, rules.properties['addr:housenumber'])) {
      const reason = 'label house number is not a version-5 value';
      refusals.push(reason);
      recordUnconverted(report, 'building', sourceBuilding.properties, reason);
    } else {
      target.properties['addr:housenumber'] = number;
      stored.push('addr:housenumber');
      recordDropped(report, 'address_sources');
    }
  }
  return {stored, refusals};
}

function mergePoi(target, place, rings, rules, report) {
  const properties = place?.properties ?? {};
  if (!rules.properties.poiKind.enum.includes(properties.kind)) {
    const reason = 'poiKind is not in the version-5 vocabulary';
    recordUnconverted(report, 'poi', properties, reason);
    return {stored: false, reason};
  }
  const point = place.geometry?.coordinates;
  if (!isAllowedValue(point, rules.properties.iconPoint) || !pointInsideRings(point, rings)) {
    const reason = 'iconPoint lies outside the building';
    recordUnconverted(report, 'poi', properties, reason);
    return {stored: false, reason};
  }
  copyFields(target.properties, properties, businessFields, rules, report, 'poi');
  target.properties.poiKind = properties.kind;
  target.properties.iconPoint = point;
  report.poiProvenance[target.properties.entityId] = {
    entityId: properties.entityId,
    entityVersion: properties.entityVersion,
    kind: properties.kind,
    name: properties.name ?? null,
    source: properties.source ?? null
  };
  return {stored: true, reason: 'stored business tags and iconPoint on its building'};
}

function seedBuildingFeatures(sources, context) {
  const {rules, streetIndex, labels, pois, report, contractsDirectory, accountedLabels, accountedPlaces,
    omittedBuildingReasons} = context;
  const features = [];
  for (const source of sources.buildings.features) {
    const properties = source?.properties ?? {};
    const rings = polygonRings(source?.geometry);
    const place = pois.get(properties.entityId);
    const copiedNames = Object.keys(properties).filter(name =>
      !identityFields.has(name) && !droppedFields.has(name) && name !== 'building' && !poiOnlyFields.has(name));
    const target = {
      type: 'Feature',
      geometry: source.geometry,
      properties: Object.fromEntries(['entityId', 'entityVersion', 'entityPart']
        .filter(name => properties[name] !== undefined).map(name => [name, properties[name]]))
    };
    target.properties.kind = properties.kind;
    copyFields(target.properties, properties, copiedNames, rules, report, 'building');
    for (const field of Object.keys(properties).filter(name => droppedFields.has(name) || poiOnlyFields.has(name))) {
      recordDropped(report, field);
      if (poiOnlyFields.has(field) && !place) {
        recordUnconverted(report, 'building', properties, `${field} has no version-5 POI`);
      }
    }
    if (rings.length === 0) {
      omitBuilding(report, omittedBuildingReasons, properties, 'no polygon in buildings.geojson');
      continue;
    }
    if (!isAllowedValue(properties.building, rules.properties.building)) {
      const reason = 'building kind is not in the version-5 vocabulary';
      omitBuilding(report, omittedBuildingReasons, properties, reason,
        contractRuleLocation(contractsDirectory, 'building'));
      continue;
    }
    target.properties.building = properties.building;
    const label = labels.get(properties.entityId);
    const labelPosition = label?.geometry?.coordinates;
    const validLabelPosition = labelPosition !== undefined &&
      isAllowedValue(labelPosition, rules.properties.labelPoint) &&
      pointInsideRings(labelPosition, rings);
    const buildingOwnsAddress = properties['addr:street'] !== undefined;
    const addressProperties = buildingOwnsAddress ? properties : place?.properties ?? properties;
    const poiOwnsAddress = !buildingOwnsAddress && typeof place?.properties?.['addr:street'] === 'string';
    const addressPosition = poiOwnsAddress
      ? place.geometry?.coordinates
      : validLabelPosition ? labelPosition : representativePoint(source.geometry);
    withStreetLink(target, addressProperties, streetIndex, report, addressPosition);
    const labelResult = mergeLabel(target, source, label, rings, rules, report);
    if (label && labelResult) recordLabelMerge(report, label, properties.entityId, labelResult, accountedLabels);
    if (place) recordPoiMerge(report, place, properties.entityId, mergePoi(target, place, rings, rules, report),
      accountedPlaces);
    features.push(target);
  }
  return features;
}

function seedEntranceFeatures(sources, context) {
  const {rules, streetIndex, buildings, bearings, report} = context;
  const features = [];
  for (const source of sources.entrances.features) {
    const properties = source?.properties ?? {};
    const building = buildings.get(properties.buildingEntityId);
    const rings = polygonRings(building?.geometry);
    const point = source.geometry?.coordinates;
    if (rings.length === 0) {
      const reason = 'buildingEntityId has no building in buildings.geojson';
      recordUnconverted(report, 'entrance', properties, reason);
      recordAccounting(report, 'entrance', properties, 'omitted', [], reason);
      continue;
    }
    if (distanceToOutlineMetres(point, rings) > 1) {
      const reason = 'entrance is not on its building outline';
      recordUnconverted(report, 'entrance', properties, reason);
      recordAccounting(report, 'entrance', properties, 'omitted', [], reason);
      continue;
    }
    const target = {
      type: 'Feature',
      geometry: source.geometry,
      properties: Object.fromEntries(['entityId', 'entityVersion', 'entityPart']
        .filter(name => properties[name] !== undefined).map(name => [name, properties[name]]))
    };
    target.properties.kind = properties.kind;
    target.properties.buildingEntityId = properties.buildingEntityId;
    const copiedNames = Object.keys(properties).filter(name =>
      !identityFields.has(name) && name !== 'buildingEntityId' && !droppedFields.has(name));
    copyFields(target.properties, properties, copiedNames, rules, report, 'entrance');
    for (const field of Object.keys(properties).filter(name => droppedFields.has(name))) recordDropped(report, field);
    withStreetLink(target, properties, streetIndex, report, point);

    const storedBearing = bearings.get(properties.entityId);
    let bearing = storedBearing;
    if (!isAllowedValue(bearing, rules.properties.labelBearing) || bearing === undefined) {
      try {
        bearing = entranceBearing(point, building.geometry);
      } catch {
        bearing = undefined;
      }
    }
    if (!isAllowedValue(bearing, rules.properties.labelBearing) || Number.isNaN(bearing)) {
      const reason = 'no valid labelBearing from labels or today\'s build';
      recordUnconverted(report, 'entrance', properties, reason);
      recordAccounting(report, 'entrance', properties, 'omitted', [], reason);
      continue;
    }
    if (storedBearing === undefined) report.bearingsFromBuild.push(properties.entityId);
    target.properties.labelBearing = bearing;
    features.push(target);
  }
  return features;
}

function emptyReport(sources) {
  const count = collection => collection?.features?.length ?? 0;
  return {
    inputs: {
      buildings: count(sources.buildings),
      entrances: count(sources.entrances),
      labels: count(sources.labels),
      places: count(sources.places),
      roads: count(sources.roads),
      settlementAreas: count(sources.settlementAreas),
      municipalities: count(sources.municipalities),
      buildingPois: 0
    },
    outputs: {byKind: {building: 0, entrance: 0}, buildingsWithLabels: 0, buildingsWithNumbers: 0,
      buildingsWithBusinessTags: 0},
    inputAccounting: {entries: [], counts: {}, balanced: false},
    unconverted: [],
    unconvertedByReason: {},
    droppedFields: {},
    streetLinks: {},
    addressLinks: {matched: [], unlinked: []},
    poiProvenance: {},
    houseNumberConflicts: [],
    bearingsFromBuild: []
  };
}

function finishReport(report, features) {
  const count = kind => features.filter(feature => feature.properties.kind === kind).length;
  report.outputs.byKind = {building: count('building'), entrance: count('entrance')};
  report.outputs.buildingsWithLabels = features.filter(feature => feature.properties.labelPoint !== undefined).length;
  report.outputs.buildingsWithNumbers = features
    .filter(feature => feature.properties['addr:housenumber'] !== undefined).length;
  report.outputs.buildingsWithBusinessTags = features
    .filter(feature => feature.properties.poiKind !== undefined).length;
  return report;
}

// A source object is either a same-ID output or a named entry explaining where its facts went and why it has no
// separate feature. The equality below is what makes the report complete rather than a collection of anecdotes.
function finishInputAccounting(report, features) {
  const outputIds = {
    buildings: new Set(features.filter(feature => feature.properties.kind === 'building')
      .map(feature => feature.properties.entityId)),
    entrances: new Set(features.filter(feature => feature.properties.kind === 'entrance')
      .map(feature => feature.properties.entityId))
  };
  const counts = {};
  let balanced = true;
  for (const [inputName, entryType] of [['buildings', 'building'], ['entrances', 'entrance'],
    ['labels', 'label'], ['places', 'poi']]) {
    const inputs = report.inputs[inputName];
    const sameIdOutput = outputIds[inputName]?.size ?? 0;
    const accounted = report.inputAccounting.entries.filter(entry => entry.type === entryType).length;
    counts[inputName] = {inputs, sameIdOutput, accounted};
    if (inputs !== sameIdOutput + accounted) balanced = false;
  }
  report.inputAccounting.counts = counts;
  report.inputAccounting.balanced = balanced;
  requireRule(balanced, 'input accounting does not reconcile source objects with outputs and named entries');
}

// Sources are plain feature collections so the tests can use small fixtures; the CLI reads them from a directory.
export function seedBuildingsWithReport(sources, {contractsDirectory} = {}) {
  requireRule(contractsDirectory, 'a contracts directory is required');
  const rules = loadBuildingRules(contractsDirectory);
  for (const name of ['buildings', 'entrances', 'labels', 'places', 'roads', 'settlementAreas', 'municipalities']) {
    requireRule(Array.isArray(sources?.[name]?.features), `${name}.geojson has no features`);
  }
  const report = emptyReport(sources);
  const labels = sources.labels.features;
  const accountedLabels = new Set();
  const accountedPlaces = new Set();
  const omittedBuildingReasons = new Map();
  const context = {
    rules,
    report,
    contractsDirectory,
    accountedLabels,
    accountedPlaces,
    omittedBuildingReasons,
    streetIndex: streetIdentityIndex(sources),
    labels: labelIndex(labels, report, accountedLabels),
    bearings: entranceBearingIndex(labels),
    pois: poiIndex(sources.places.features, report, accountedPlaces),
    buildings: new Map(sources.buildings.features.map(feature => [feature.properties.entityId, feature]))
  };
  report.inputs.buildingPois = context.pois.size;
  const buildingFeatures = seedBuildingFeatures(sources, context);
  const entranceFeatures = seedEntranceFeatures(sources, context);
  for (const label of labels) {
    if (accountedLabels.has(label)) continue;
    const reason = omittedTargetReason(omittedBuildingReasons, label.properties?.entityId);
    recordAccounting(report, 'label', label.properties ?? {}, 'omitted', [], reason);
    accountedLabels.add(label);
  }
  for (const place of sources.places.features) {
    if (accountedPlaces.has(place)) continue;
    const properties = place.properties ?? {};
    const reason = omittedTargetReason(omittedBuildingReasons, properties.buildingEntityId);
    recordUnconverted(report, 'poi', properties, reason);
    recordAccounting(report, 'poi', properties, 'omitted', [], reason);
    accountedPlaces.add(place);
  }
  const features = [...buildingFeatures, ...entranceFeatures];
  finishReport(report, features);
  finishInputAccounting(report, features);
  const seededRoadStreetIds = sources.seededRoads
    ? new Set(sources.seededRoads.features
      .filter(feature => feature.properties?.kind === 'street')
      .map(feature => feature.properties.entityId))
    : undefined;
  report.contractValidation = validateBuildingFeatures(features, {
    contractsDirectory,
    rules,
    streetEntityIds: new Set(Object.keys(report.streetLinks)),
    seededRoadStreetIds
  });
  return {features, report, collection: {type: 'FeatureCollection', entitySchemaVersion: 1, features}};
}

export function seedBuildings(sources, options) {
  return seedBuildingsWithReport(sources, options).features;
}

// Resolve symlinks even in missing ancestors: a link to data/sources must not pass the guard just because the final
// directory has not been created yet.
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

function assertOutputDirectory(outputDirectory) {
  requireRule(outputDirectory, 'Usage: seed-buildings.mjs --output-directory <directory> --contracts-directory <directory>');
  const guarded = canonicalPath(defaultSourcesDirectory);
  const resolved = canonicalPath(outputDirectory);
  requireRule(resolved !== guarded && !resolved.startsWith(`${guarded}${path.sep}`),
    'outputDirectory must never write into data/sources');
  return resolved;
}

function sourceHash(directory, filename) {
  return createHash('sha256').update(fs.readFileSync(path.join(directory, filename))).digest('hex');
}

function readCliSources(sourceDirectory, seededRoadsDirectory) {
  const filenames = {
    buildings: 'buildings.geojson',
    entrances: 'building-entrances.geojson',
    labels: 'building-labels.geojson',
    places: 'places.geojson',
    roads: 'roads.geojson',
    settlementAreas: 'settlement-areas.geojson',
    municipalities: 'municipalities.geojson'
  };
  const sources = {};
  for (const [key, filename] of Object.entries(filenames)) {
    requireRule(fs.existsSync(path.join(sourceDirectory, filename)), `missing source file: ${filename}`);
    sources[key] = readJson(sourceDirectory, filename);
  }
  if (seededRoadsDirectory) sources.seededRoads = readJson(seededRoadsDirectory, 'roads.geojson');
  return sources;
}

function writeOutput(outputDirectory, result, sourceDirectory) {
  fs.mkdirSync(outputDirectory, {recursive: true});
  const buildingsPath = path.join(outputDirectory, 'buildings.geojson');
  const reportPath = path.join(outputDirectory, seedReportFileName);
  const report = {
    ...result.report,
    inputs: {
      ...result.report.inputs,
      sources: ['buildings.geojson', 'building-entrances.geojson', 'building-labels.geojson',
        'places.geojson', 'roads.geojson', 'settlement-areas.geojson', 'municipalities.geojson'].map(filename => ({
        filename,
        sha256: sourceHash(sourceDirectory, filename)
      }))
    }
  };
  fs.writeFileSync(buildingsPath, serializeSourceCollection(result.collection));
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  return {buildingsPath, reportPath, report};
}

function formatCounts(counts) {
  return Object.entries(counts).map(([name, count]) => `${name}=${count}`).join(', ') || 'none';
}

function printSummary(buildingsPath, report) {
  console.log(`Buildings written to ${buildingsPath}`);
  console.log(`Input: buildings ${report.inputs.buildings}, entrances ${report.inputs.entrances},` +
    ` labels ${report.inputs.labels}, building POIs ${report.inputs.buildingPois}`);
  console.log(`Output: buildings ${report.outputs.byKind.building} (labels ${report.outputs.buildingsWithLabels},` +
    ` business POIs ${report.outputs.buildingsWithBusinessTags}), entrances ${report.outputs.byKind.entrance}`);
  console.log(`Street addresses: ${report.addressLinks.matched.length} linked,` +
    ` ${report.addressLinks.unlinked.length} unlinked`);
  console.log(`Unconverted ${report.unconverted.length}: ${formatCounts(report.unconvertedByReason)}`);
  const accountingCounts = Object.entries(report.inputAccounting.counts)
    .map(([name, count]) => `${name}: ${count.sameIdOutput} same-id + ${count.accounted} named`).join(', ');
  console.log(`Input accounting: ${report.inputAccounting.entries.length} non-one-to-one inputs,` +
    ` balanced=${report.inputAccounting.balanced} (${accountingCounts})`);
  console.log(`Bearings from today's build: ${report.bearingsFromBuild.length}`);
  console.log(`Contract validation: ${report.contractValidation.status}` +
    ` (${report.contractValidation.checkedFeatures} features,` +
    ` ${report.contractValidation.checkedStreetLinks} street links,` +
    ` ${report.contractValidation.checkedBuildingLinks} entrance links)`);
  for (const problem of report.contractValidation.audit.problems) console.log(`  ${problem.message}`);
  for (const item of report.unconverted) console.log(`  ${item.type} ${item.name} (${item.entityId}): ${item.reason}`);
}

function main() {
  const argv = process.argv.slice(2);
  const contractsDirectory = contractsDirectoryFrom(argv, 'seed-buildings.mjs');
  const outputDirectory = assertOutputDirectory(optionValue(argv, '--output-directory'));
  const sourceDirectory = path.resolve(optionValue(argv, '--source-directory', defaultSourcesDirectory));
  const seededRoadsDirectory = optionValue(argv, '--seeded-roads-directory');
  const sources = readCliSources(sourceDirectory, seededRoadsDirectory && path.resolve(seededRoadsDirectory));
  const result = seedBuildingsWithReport(sources, {contractsDirectory});
  const written = writeOutput(outputDirectory, result, sourceDirectory);
  printSummary(written.buildingsPath, written.report);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
