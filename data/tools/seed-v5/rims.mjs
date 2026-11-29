// Seeds version-5 canyon-rims.geojson. A rim no longer names its river in prose: it links the nearest centreline that
// states the same river name in today's water.geojson. Neither geometry nor measured values are changed.
import {readContract} from '../contracts.mjs';
import {compareRoadIds, foldStreetName} from './roads-shared.mjs';
import {collectionOf, copyStoredProperties, featureId} from './merged-shared.mjs';
import {validateV5Layer} from './merged-validation.mjs';

const filename = 'canyon-rims.geojson';
const preservedFields = ['kind', 'method'];
const metresPerLongitudeDegreeAtEquator = 111320;
const metresPerLatitudeDegree = 110540;

function requireCondition(condition, message) {
  if (!condition) throw new Error(`seedRims: ${message}`);
}

function isRiverLine(feature) {
  return feature.properties.kind === 'river' && feature.geometry?.type === 'LineString' &&
    Array.isArray(feature.geometry.coordinates);
}

function riverCandidates(water) {
  return water.features
    .filter(isRiverLine)
    .map(feature => ({
      entityId: feature.properties.entityId,
      name: feature.properties.name,
      coordinates: feature.geometry.coordinates
    }))
    .filter(river => typeof river.name === 'string' && river.name.trim().length > 0);
}

function riverLineIds(water) {
  return new Set(water.features.filter(isRiverLine).map(feature => feature.properties.entityId));
}

function metresPerDegreeAt(rimCoordinates) {
  const meanLatitude = rimCoordinates.reduce((total, point) => total + point[1], 0) / rimCoordinates.length;
  const latitude = meanLatitude * Math.PI / 180;
  return [metresPerLongitudeDegreeAtEquator * Math.cos(latitude), metresPerLatitudeDegree];
}

// A local equirectangular projection keeps the choice in metres, as the relief builder's nearest-river rule does.
function squaredMetresToSegment(point, start, end, scale) {
  const [longitudeScale, latitudeScale] = scale;
  const pointX = point[0] * longitudeScale;
  const pointY = point[1] * latitudeScale;
  const startX = start[0] * longitudeScale;
  const startY = start[1] * latitudeScale;
  const spanX = end[0] * longitudeScale - startX;
  const spanY = end[1] * latitudeScale - startY;
  const lengthSquared = spanX * spanX + spanY * spanY;
  if (lengthSquared === 0) return (pointX - startX) ** 2 + (pointY - startY) ** 2;
  const along = ((pointX - startX) * spanX + (pointY - startY) * spanY) / lengthSquared;
  const fraction = Math.max(0, Math.min(1, along));
  return (pointX - startX - fraction * spanX) ** 2 + (pointY - startY - fraction * spanY) ** 2;
}

function squaredDistanceToRiver(rimCoordinates, riverCoordinates, scale) {
  let nearest = Infinity;
  for (const point of rimCoordinates) {
    for (let index = 0; index < riverCoordinates.length - 1; index += 1) {
      const distance = squaredMetresToSegment(
        point, riverCoordinates[index], riverCoordinates[index + 1], scale);
      if (distance < nearest) nearest = distance;
    }
  }
  return nearest;
}

function nearestRiver(rim, rivers) {
  const statedName = rim.properties.river;
  if (typeof statedName !== 'string' || statedName.trim().length === 0) return undefined;
  const rimCoordinates = rim.geometry?.coordinates;
  if (!Array.isArray(rimCoordinates) || rimCoordinates.length === 0) return undefined;
  const scale = metresPerDegreeAt(rimCoordinates);
  const sameName = rivers.filter(river => foldStreetName(river.name) === foldStreetName(statedName));
  let nearest;
  for (const river of sameName) {
    const distance = squaredDistanceToRiver(rimCoordinates, river.coordinates, scale);
    const isCloser = nearest === undefined || distance < nearest.distance ||
      (distance === nearest.distance && compareRoadIds(river.entityId, nearest.river.entityId) < 0);
    if (isCloser) nearest = {river, distance};
  }
  return nearest?.river;
}

// An unlinked rim is still written, so this is a warning for the source owner, not an omitted feature.
function riverWarning(rim, statedName) {
  const hasName = typeof statedName === 'string' && statedName.trim().length > 0;
  const factsLost = {};
  if (hasName) factsLost.river = statedName;
  factsLost.lengthMetres = rim.properties.lengthMetres;
  return {
    entityId: featureId(rim),
    kind: rim.properties.kind,
    reason: hasName ? `no river line named ${statedName} in water.geojson` : 'no river name in source canyon rim',
    'facts lost': factsLost
  };
}

export function buildRims(sources, {contractsDirectory} = {}) {
  requireCondition(contractsDirectory, 'a contracts directory is required');
  const rules = readContract(contractsDirectory, 'editor-layers.json').bundleRules['5'].layers[filename];
  requireCondition(rules, `${filename} has no version-5 rules`);
  const rivers = riverCandidates(sources.water);
  const features = [];
  const warnings = [];
  const matches = new Map();

  for (const rim of sources.canyonRims.features) {
    const properties = copyStoredProperties(rim.properties, rules, preservedFields);
    const river = nearestRiver(rim, rivers);
    if (river === undefined) {
      warnings.push(riverWarning(rim, rim.properties.river));
    } else {
      properties.riverEntityId = river.entityId;
      matches.set(river.entityId, (matches.get(river.entityId) ?? 0) + 1);
    }
    features.push({type: 'Feature', geometry: rim.geometry, properties});
  }
  warnings.sort((first, second) => first.entityId.localeCompare(second.entityId));
  const report = {
    inputs: {rims: sources.canyonRims.features.length},
    outputs: {canyonRims: features.length},
    linksByRiver: Object.fromEntries([...matches.entries()].sort(([first], [second]) =>
      compareRoadIds(first, second))),
    warnings
  };
  return {collection: collectionOf(features), report};
}

export function validateSeededRims(collection, sources, contractsDirectory) {
  const targetIds = riverLineIds(sources.water);
  return validateV5Layer(collection, filename, contractsDirectory, {
    preservedFields,
    linkTargets: {files: {'surface.geojson': targetIds}}
  });
}

export function seedRims(sources, options = {}) {
  const {collection, report} = buildRims(sources, options);
  report.validation = validateSeededRims(collection, sources, options.contractsDirectory);
  return {collection, report};
}
