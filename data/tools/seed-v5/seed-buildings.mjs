// One-time version-5 buildings seed. Today's buildings keep their footprints and identities; labels, entrances and
// building POIs become stored facts on the same feature. Nothing here writes into data/sources.
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {contractsDirectoryFrom} from '../contracts.mjs';
import {entranceBearing} from '../building-entrances.mjs';
import {serializeSourceCollection} from '../source-json.mjs';
import {
  distanceToOutlineMetres,
  isAllowedValue,
  loadBuildingRules,
  polygonRings,
  pointInsideRings,
  requireRule,
  validateBuildingFeatures
} from './buildings-validation.mjs';
import {localStreetEntityId} from './street-identity.mjs';

const toolDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(toolDirectory, '../../..');
const defaultSourcesDirectory = path.join(repositoryRoot, 'data/sources');
export const seedReportFileName = 'seed-v5-buildings-report.json';

const identityFields = new Set(['entityId', 'entityVersion', 'entityPart', 'kind']);
const droppedFields = new Set(['osm_id', 'id', 'footprintIndex', 'addr:street', 'addr:streetEntityIds',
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

function recordUnconverted(report, type, properties, reason) {
  report.unconverted.push({type, entityId: properties.entityId ?? null, name: displayName(properties), reason});
  report.unconvertedByReason[reason] = (report.unconvertedByReason[reason] ?? 0) + 1;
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

function buildStreetIds(sources) {
  const roads = sources.roads?.features ?? [];
  return new Set(roads.map(feature => feature.properties.entityId).filter(Boolean));
}

// Today's join already names the connected group's lowest way ID. Its local identity is the same UUID v5 the roads
// seeder writes for that street, so no name-derived copy is needed.
function withStreetLink(target, source, roadIds, report) {
  const representative = source['addr:streetEntityId'];
  if (representative === undefined) return;
  const members = source['addr:streetEntityIds'];
  const isJoinable = /^way\/[1-9][0-9]*$/.test(representative) && roadIds.has(representative) &&
    (!Array.isArray(members) || members.includes(representative));
  if (!isJoinable) {
    recordUnconverted(report, 'building', source, 'addr:streetEntityId does not name a published road way');
    recordDropped(report, 'addr:streetEntityId');
    delete target.properties['addr:streetEntityId'];
    return;
  }
  const streetId = localStreetEntityId(representative);
  target.properties['addr:streetEntityId'] = streetId;
  report.streetLinks[streetId] = {representativeWayId: representative, memberCount: members?.length ?? 1};
  if (members !== undefined) recordDropped(report, 'addr:streetEntityIds');
}

function labelIndex(labels) {
  const byBuilding = new Map();
  for (const label of labels) {
    const buildingId = label.properties?.entityId;
    if (buildingId === undefined || byBuilding.has(buildingId)) continue;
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

function poiIndex(places, report) {
  const byBuilding = new Map();
  for (const place of places) {
    const properties = place.properties ?? {};
    if (properties.entityId !== properties.buildingEntityId) continue;
    if (byBuilding.has(properties.entityId)) {
      recordUnconverted(report, 'poi', properties, 'more than one place claims this building identity');
      continue;
    }
    byBuilding.set(properties.entityId, place);
  }
  return byBuilding;
}

function mergeLabel(target, sourceBuilding, label, rings, rules, report) {
  if (!label) return;
  const point = label.geometry?.coordinates;
  if (isAllowedValue(point, rules.properties.labelPoint) && pointInsideRings(point, rings)) {
    target.properties.labelPoint = point;
  } else {
    recordUnconverted(report, 'building', sourceBuilding.properties, 'labelPoint lies outside the footprint');
  }
  const number = label.properties['addr:housenumber'];
  if (number === undefined) return;
  if (target.properties.nohousenumber !== undefined) {
    recordUnconverted(report, 'building', sourceBuilding.properties, 'label number conflicts with nohousenumber');
    return;
  }
  if (!isAllowedValue(number, rules.properties['addr:housenumber'])) {
    recordUnconverted(report, 'building', sourceBuilding.properties, 'label house number is not a version-5 value');
    return;
  }
  target.properties['addr:housenumber'] = number;
  recordDropped(report, 'address_sources');
}

function mergePoi(target, place, rings, rules, report) {
  const properties = place?.properties ?? {};
  if (!rules.properties.poiKind.enum.includes(properties.kind)) {
    recordUnconverted(report, 'poi', properties, 'poiKind is not in the version-5 vocabulary');
    return;
  }
  const point = place.geometry?.coordinates;
  if (!isAllowedValue(point, rules.properties.iconPoint) || !pointInsideRings(point, rings)) {
    recordUnconverted(report, 'poi', properties, 'iconPoint lies outside the building');
    return;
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
}

function seedBuildingFeatures(sources, context) {
  const {rules, roadIds, labels, pois, report} = context;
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
      recordUnconverted(report, 'building', properties, 'no polygon in buildings.geojson');
      continue;
    }
    if (!isAllowedValue(properties.building, rules.properties.building)) {
      recordUnconverted(report, 'building', properties, 'building kind is not in the version-5 vocabulary');
      continue;
    }
    target.properties.building = properties.building;
    withStreetLink(target, properties, roadIds, report);
    mergeLabel(target, source, labels.get(properties.entityId), rings, rules, report);
    if (place) mergePoi(target, place, rings, rules, report);
    features.push(target);
  }
  return features;
}

function seedEntranceFeatures(sources, context) {
  const {rules, roadIds, buildings, bearings, report} = context;
  const features = [];
  for (const source of sources.entrances.features) {
    const properties = source?.properties ?? {};
    const building = buildings.get(properties.buildingEntityId);
    const rings = polygonRings(building?.geometry);
    const point = source.geometry?.coordinates;
    if (rings.length === 0) {
      recordUnconverted(report, 'entrance', properties, 'buildingEntityId has no building in buildings.geojson');
      continue;
    }
    if (distanceToOutlineMetres(point, rings) > 1) {
      recordUnconverted(report, 'entrance', properties, 'entrance is not on its building outline');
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
    withStreetLink(target, properties, roadIds, report);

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
      recordUnconverted(report, 'entrance', properties, 'no valid labelBearing from labels or today\'s build');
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
      buildingPois: 0
    },
    outputs: {byKind: {building: 0, entrance: 0}, buildingsWithLabels: 0, buildingsWithNumbers: 0,
      buildingsWithBusinessTags: 0},
    unconverted: [],
    unconvertedByReason: {},
    droppedFields: {},
    streetLinks: {},
    poiProvenance: {},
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

// Sources are plain feature collections so the tests can use small fixtures; the CLI reads them from a directory.
export function seedBuildingsWithReport(sources, {contractsDirectory} = {}) {
  requireRule(contractsDirectory, 'a contracts directory is required');
  const rules = loadBuildingRules(contractsDirectory);
  for (const name of ['buildings', 'entrances', 'labels', 'places', 'roads']) {
    requireRule(Array.isArray(sources?.[name]?.features), `${name}.geojson has no features`);
  }
  const report = emptyReport(sources);
  const labels = sources.labels.features;
  const context = {
    rules,
    report,
    roadIds: buildStreetIds(sources),
    labels: labelIndex(labels),
    bearings: entranceBearingIndex(labels),
    pois: poiIndex(sources.places.features, report),
    buildings: new Map(sources.buildings.features.map(feature => [feature.properties.entityId, feature]))
  };
  report.inputs.buildingPois = context.pois.size;
  const buildingFeatures = seedBuildingFeatures(sources, context);
  const entranceFeatures = seedEntranceFeatures(sources, context);
  for (const place of context.pois.values()) {
    const properties = place.properties;
    const isReported = report.unconverted.some(item => item.type === 'poi' && item.entityId === properties.entityId);
    if (!isReported && report.poiProvenance[properties.buildingEntityId] === undefined) {
      recordUnconverted(report, 'poi', properties, 'no convertible building in buildings.geojson');
    }
  }
  const features = [...buildingFeatures, ...entranceFeatures];
  finishReport(report, features);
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
    roads: 'roads.geojson'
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
        'places.geojson', 'roads.geojson'].map(filename => ({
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
  console.log(`Unconverted ${report.unconverted.length}: ${formatCounts(report.unconvertedByReason)}`);
  console.log(`Bearings from today's build: ${report.bearingsFromBuild.length}`);
  console.log(`Contract validation: ${report.contractValidation.status}` +
    ` (${report.contractValidation.checkedFeatures} features,` +
    ` ${report.contractValidation.checkedStreetLinks} street links,` +
    ` ${report.contractValidation.checkedBuildingLinks} entrance links)`);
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
