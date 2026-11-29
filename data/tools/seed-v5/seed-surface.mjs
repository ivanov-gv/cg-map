// One-time version-5 surface seeder. Shapely reconciles the frame and links rivers; this module
// owns source selection, property provenance, contract validation, the run report and the CLI.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {contractsDirectoryFrom, readContract} from '../contracts.mjs';
import {validateSourceEntities} from '../entity-identity.mjs';
import {greenAreaLabelLines} from '../green-area-labels.mjs';
import {distanceToOutlineMetres, isAllowedValue, metricOffset, pointInsideRings} from './buildings-validation.mjs';
import {addressStreetLink, streetIdentityIndex} from './merged-shared.mjs';
import {seedShades, validateShadeFeatures} from './seed-shades.mjs';
import {auditVersion5Layer} from './merged-validation.mjs';

const toolDirectory = path.dirname(fileURLToPath(import.meta.url));
const pythonScript = path.join(toolDirectory, 'surface.py');
const repositoryRoot = path.resolve(toolDirectory, '../../..');
const sourcesDirectory = path.join(repositoryRoot, 'data/sources');
const seaIdentity = 'derived:ocean';
const retiredIdentity = 'derived:unassigned-water-1';
const surfaceFile = 'surface.geojson';
const frameKinds = ['municipality', 'context', 'sea'];
const waterLineKinds = ['river', 'stream', 'canal', 'ditch', 'drain'];
const riverLineKinds = ['river', 'stream', 'canal'];
export const lakeAreaKinds = ['lake', 'reservoir', 'pond', 'basin', 'water'];
const waterAreaKinds = ['river', ...lakeAreaKinds];
const riverAreaKinds = ['river', 'canal', 'stream'];
const storedGreenKinds = ['park', 'garden', 'woods', 'meadow', 'grass', 'scrub', 'sports', 'cemetery', 'playground'];
const retiredProperties = ['edges', 'neighbouringMunicipalities', 'left', 'right', 'osmWays'];
const sourceFilenames = [
  'land.geojson',
  'water.geojson',
  'places.geojson',
  'settlement-areas.geojson',
  'context-countries.geojson',
  'municipalities.geojson',
  'border-edges.geojson',
  'protected-areas.geojson',
  'slopes.geojson',
  'roads.geojson',
  'provenance.json',
];
// The version-5 surface fields that carry a lake POI's card. Every stored value must be stated by the POI.
const movedPoiFields = [
  'name', 'name:en', 'name:sr-Latn', 'addr:streetEntityId', 'addr:housenumber', 'phone', 'website', 'email',
  'opening_hours', 'wheelchair', 'level', 'cuisine', 'wikidata', 'wikipedia', 'visibilityOverride',
];
// A stated POI can sit just outside the reviewed, six-decimal lake outline. Snap only that case to the nearest covered
// position so the icon still opens the lake's card, and name the change in the report instead of hiding it.
const iconSnapStepDegrees = 1e-7;
const iconSnapDirections = [
  [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
];

function requireCondition(condition, message) {
  if (!condition) throw new Error(`seedSurface: ${message}`);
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
  const surface = rules.layers?.[surfaceFile];
  requireCondition(surface, `version-5 rules have no ${surfaceFile} layer`);
  requireCondition(Array.isArray(surface.geometries), 'surface rules have no geometry list');
  requireCondition(Array.isArray(surface.editableKinds), 'surface rules have no editable kinds');
  requireCondition(Array.isArray(surface.properties?.kind?.enum), 'surface rules have no kind enum');
  const linkRules = {};
  for (const field of ['greenAreaEntityId', 'riverEntityId']) {
    const rule = surface.properties?.[field];
    requireCondition(rule?.reference === surfaceFile, `${field} must reference ${surfaceFile}`);
    requireCondition(typeof rule.pattern === 'string', `${field} has no contract pattern`);
    linkRules[field] = {pattern: new RegExp(rule.pattern), reference: rule.reference};
  }
  return {surface, linkRules};
}

function validateInputs(sources, {contractsDirectory}) {
  const collections = {
    'land.geojson': sources.land,
    'water.geojson': sources.water,
    'places.geojson': sources.places,
    'settlement-areas.geojson': sources.settlementAreas,
    'context-countries.geojson': sources.contextCountries,
    'municipalities.geojson': sources.municipalities,
    'border-edges.geojson': sources.borderEdges,
    'protected-areas.geojson': sources.protectedAreas,
  };
  if (sources.roads) collections['roads.geojson'] = sources.roads;
  for (const [label, collection] of Object.entries(collections)) {
    validateSourceEntities(collection, {label, contractsDirectory});
  }
  requireCondition(
    Array.isArray(sources.greenKinds) && sources.greenKinds.length > 0,
    'greenKinds must list the reviewed land kinds'
  );
  requireCondition(sources.slopes, 'slopes.geojson is required for the shade seeder');
}

// The frame sources arrive in owner order: municipalities, neighbours, then the sea and retired water.
function frameSources(sources) {
  const municipalities = sources.municipalities.features;
  return [
    ...municipalities.filter(feature => feature.properties.kind === 'municipality'),
    ...sources.contextCountries.features,
    ...sources.water.features.filter(feature => feature.properties.kind === 'ocean'),
    ...municipalities.filter(feature => feature.properties.entityId === retiredIdentity),
  ];
}

function retainedProperties(source, {drop = []} = {}) {
  const properties = {};
  for (const [field, value] of Object.entries(source.properties)) {
    if (retiredProperties.includes(field) || drop.includes(field) || field === 'entityId') continue;
    properties[field] = value;
  }
  return properties;
}

function featureOf(source, properties, geometry = source.geometry) {
  return {
    type: 'Feature',
    geometry,
    properties: {entityId: source.properties.entityId, ...properties},
  };
}

function byIdentity(features) {
  return new Map(features.map(feature => [feature.properties.entityId, feature]));
}

// The one lake/POI match: a POI is a lake object only when it is the same OSM entity as a stored lake area. The
// contract allows POI fields only on kind lake; same-ID POIs on other water kinds are reported, not written. Both
// seeders call this; the surface writes the POI's stated facts and the places seed drops the POI.
export function lakePoiMatches(places, waterAreas) {
  const features = Array.isArray(places) ? places : places?.features ?? [];
  const areas = Array.isArray(waterAreas) ? waterAreas : waterAreas?.features ?? [];
  const lakeIds = new Set(areas
    .filter(feature => feature?.properties?.kind === 'lake')
    .map(feature => feature.properties.entityId));
  return new Map(features
    .filter(feature => lakeIds.has(feature?.properties?.entityId))
    .map(feature => [feature.properties.entityId, feature]));
}

function frameFeatures(sources, geometryResult) {
  const originals = byIdentity(frameSources(sources).map(feature => feature));
  return geometryResult.frame.filter(stored => stored.entityId !== retiredIdentity).map(stored => {
    const original = originals.get(stored.entityId);
    requireCondition(original, `${stored.entityId}: frame geometry has no source feature`);
    const properties = stored.entityId === seaIdentity
      ? {kind: 'sea', entityVersion: stored.entityVersion}
      : retainedProperties(original);
    return featureOf(original, properties, stored.geometry);
  });
}

// greenAreaLabelLines is the tile builder's derivation. A multipart area can yield several lines;
// the seed stores the longest one once, because a surface feature has one labelLine property.
function storedLabelLines(sources) {
  const lines = greenAreaLabelLines(
    sources.land.features,
    sources.greenKinds,
    sources.protectedAreas.features
  );
  const stored = new Map();
  const consolidated = [];
  for (const line of lines) {
    const identity = line.properties.entityId;
    const length = lineLength(line.geometry.coordinates);
    const previous = stored.get(identity);
    if (!previous || length > previous.length) {
      if (previous) {
        consolidated.push({
          entityId: identity,
          reason: 'one stored labelLine per area; kept the longest polygon part',
        });
      }
      stored.set(identity, {length, coordinates: line.geometry.coordinates});
    } else {
      consolidated.push({
        entityId: identity,
        reason: 'one stored labelLine per area; kept the longest polygon part',
      });
    }
  }
  return {stored, consolidated};
}

function lineLength(coordinates) {
  return coordinates.slice(1).reduce((total, point, index) => {
    const previous = coordinates[index];
    return total + Math.hypot(point[0] - previous[0], point[1] - previous[1]);
  }, 0);
}

function landFeatures(sources, labelLines) {
  return sources.land.features
    .filter(feature => sources.greenKinds.includes(feature.properties.kind))
    .map(feature => {
      const properties = retainedProperties(feature);
      const label = labelLines.get(feature.properties.entityId);
      if (label) properties.labelLine = label.coordinates;
      return featureOf(feature, properties);
    });
}

function protectedFeatures(sources, labelLines) {
  return sources.protectedAreas.features.map(feature => {
    const properties = retainedProperties(feature);
    const label = labelLines.get(feature.properties.entityId);
    if (label) properties.labelLine = label.coordinates;
    return featureOf(feature, properties);
  });
}

function lakeRings(geometry) {
  if (geometry?.type === 'Polygon') return [geometry.coordinates];
  if (geometry?.type === 'MultiPolygon') return geometry.coordinates;
  return [];
}

function lakeIconPointFits(point, rings) {
  return pointInsideRings(point, rings) && distanceToOutlineMetres(point, rings) > 0;
}

// A stated point can sit a metre outside the reviewed, six-decimal outline. Move only that point, to the nearest grid
// point in the lake's interior, and record both positions so the change stays visible in the report.
function iconPointForLake(statedPoint, geometry, entityId, lakePoiTags) {
  const outlines = lakeRings(geometry);
  if (outlines.some(rings => lakeIconPointFits(statedPoint, rings))) return statedPoint;
  let nearest = null;
  let nearestDistance = Infinity;
  for (let step = 1; step <= 200; step += 1) {
    for (const [east, north] of iconSnapDirections) {
      const candidate = [
        statedPoint[0] + east * step * iconSnapStepDegrees,
        statedPoint[1] + north * step * iconSnapStepDegrees,
      ];
      if (!outlines.some(rings => lakeIconPointFits(candidate, rings))) continue;
      const [eastMetres, northMetres] = metricOffset(candidate, statedPoint);
      const distance = Math.hypot(eastMetres, northMetres);
      if (distance >= nearestDistance) continue;
      nearest = candidate;
      nearestDistance = distance;
    }
  }
  if (!nearest) return null;
  lakePoiTags.adjusted.push({entityId, statedPoint, storedPoint: nearest});
  return nearest;
}

function movedLakePoiAddress(properties, poi, streetIndex, surface, lakePoiTags) {
  const {entityId} = poi.properties;
  const streetName = poi.properties['addr:street'];
  const rule = surface.properties['addr:streetEntityId'];
  if (streetName !== undefined) {
    if (typeof streetName !== 'string') {
      lakePoiTags.findings.push({entityId, reason: 'addr:street is not a version-5 surface value'});
      return;
    }
    const link = addressStreetLink(streetIndex, streetName, poi.geometry?.coordinates);
    if (link.streetEntityId === undefined) {
      const address = {entityId, streetName, reason: link.reason};
      lakePoiTags.addressLinks.unlinked.push(address);
      lakePoiTags.findings.push(address);
      return;
    }
    if (!isAllowedValue(link.streetEntityId, rule)) {
      lakePoiTags.findings.push({entityId, reason: 'addr:streetEntityId is not a version-5 surface value'});
      return;
    }
    properties['addr:streetEntityId'] = link.streetEntityId;
    lakePoiTags.addressLinks.matched.push({entityId, streetName, streetEntityId: link.streetEntityId});
    return;
  }
  if (poi.properties['addr:streetEntityId'] !== undefined) {
    const address = {entityId, streetName: null, reason: 'addr:street name is missing'};
    lakePoiTags.addressLinks.unlinked.push(address);
    lakePoiTags.findings.push(address);
  }
}

// Copy only what the POI states and the surface contract names. A refused value is reported, never repaired.
function movedLakePoiProperties(poi, surface, geometry, lakePoiTags, streetIndex) {
  const {entityId} = poi.properties;
  if (!surface.properties.poiKind.enum.includes(poi.properties.kind)) {
    lakePoiTags.findings.push({entityId, reason: 'poiKind is not in the version-5 surface vocabulary'});
    return {};
  }
  const statedPoint = poi.geometry?.coordinates;
  if (!isPosition(statedPoint)) {
    lakePoiTags.findings.push({entityId, reason: 'iconPoint is not a WGS84 position'});
    return {};
  }
  const iconPoint = iconPointForLake(statedPoint, geometry, entityId, lakePoiTags);
  if (!iconPoint) {
    lakePoiTags.findings.push({entityId, reason: 'iconPoint is not on its lake'});
    return {};
  }
  const properties = {poiKind: poi.properties.kind, iconPoint};
  movedLakePoiAddress(properties, poi, streetIndex, surface, lakePoiTags);
  for (const field of movedPoiFields) {
    if (field === 'addr:streetEntityId') continue;
    const value = poi.properties[field];
    if (value === undefined) continue;
    if (!isAllowedValue(value, surface.properties[field])) {
      lakePoiTags.findings.push({entityId, reason: `${field} is not a version-5 surface value`});
      continue;
    }
    properties[field] = value;
  }
  lakePoiTags.written.push({
    entityId,
    entityVersion: poi.properties.entityVersion ?? null,
    poiKind: properties.poiKind,
    iconPoint,
    statedIconPoint: statedPoint,
    storedFields: Object.keys(properties).sort(),
  });
  return properties;
}

function waterFeatures(sources, geometryResult, {surface, lakePoiTags, streetIndex}) {
  const links = new Map(geometryResult.riverLinks.map(link => [link.entityId, link.riverEntityId]));
  const poiMatches = lakePoiMatches(sources.places, sources.water);
  const placesById = new Map(sources.places.features.map(feature => [feature.properties.entityId, feature]));
  const areas = [];
  const lines = [];
  for (const feature of sources.water.features) {
    const {kind, entityId} = feature.properties;
    if (kind === 'ocean') continue;
    if (kind === 'coastline') continue;
    const properties = retainedProperties(feature);
    if (waterAreaKinds.includes(kind) && feature.geometry.type !== 'LineString') {
      const riverEntityId = links.get(entityId);
      if (riverEntityId) properties.riverEntityId = riverEntityId;
      const poi = poiMatches.get(entityId);
      if (poi) {
        Object.assign(properties, movedLakePoiProperties(poi, surface, feature.geometry, lakePoiTags, streetIndex));
      } else if (lakeAreaKinds.includes(kind) && kind !== 'lake' && placesById.has(entityId)) {
        lakePoiTags.findings.push({
          entityId,
          reason: `${kind} is not lake; POI fields are only written on lake water areas`,
        });
      }
      areas.push(featureOf(feature, properties));
    }
    if (waterLineKinds.includes(kind) && feature.geometry.type === 'LineString') {
      lines.push(featureOf(feature, properties));
    }
  }
  return {areas, lines};
}

function buildFeatures(sources, geometryResult, {contractsDirectory, python, surface, lakePoiTags, streetIndex}) {
  const labelLines = storedLabelLines(sources);
  const water = waterFeatures(sources, geometryResult, {surface, lakePoiTags, streetIndex});
  const shades = seedShades(
    {land: sources.land, slopes: sources.slopes, greenKinds: sources.greenKinds},
    {contractsDirectory, python}
  );
  return {
    features: [
      ...frameFeatures(sources, geometryResult),
      ...landFeatures(sources, labelLines.stored),
      ...protectedFeatures(sources, labelLines.stored),
      ...shades,
      ...water.lines,
      ...water.areas,
    ],
    consolidatedLabelLines: labelLines.consolidated,
  };
}

function isPosition(value) {
  return Array.isArray(value) && value.length === 2 &&
    Number.isFinite(value[0]) && Math.abs(value[0]) <= 180 &&
    Number.isFinite(value[1]) && Math.abs(value[1]) <= 90;
}

function isPositions(value) {
  return Array.isArray(value) && value.length >= 2 &&
    value.every(isPosition) && new Set(value.map(String)).size === value.length;
}

function isRing(value) {
  return Array.isArray(value) && value.length >= 4 && value.every(isPosition) &&
    value[0][0] === value.at(-1)[0] && value[0][1] === value.at(-1)[1];
}

function isPolygonRings(value) {
  return Array.isArray(value) && value.length > 0 && value.every(isRing);
}

function validateStoredGeometry(feature) {
  const label = feature.properties.entityId ?? 'an unnamed surface feature';
  const {type, coordinates} = feature.geometry ?? {};
  if (type === 'Polygon') {
    requireCondition(isPolygonRings(coordinates), `${label}: Polygon needs closed WGS84 rings`);
  } else if (type === 'MultiPolygon') {
    requireCondition(
      Array.isArray(coordinates) && coordinates.length > 0 && coordinates.every(isPolygonRings),
      `${label}: MultiPolygon needs closed WGS84 rings`
    );
  } else if (type === 'LineString') {
    requireCondition(
      Array.isArray(coordinates) && coordinates.length >= 2 && coordinates.every(isPosition),
      `${label}: LineString needs at least two WGS84 positions`
    );
  }
}

function fieldRule(surface, field) {
  return surface.properties?.[field] ?? {};
}

// The released rule shape cannot make a property required for one kind, so data checks the
// kind-specific rules named in the version-5 table before publishing the seed.
function validateContractProperties(features, surface) {
  const kinds = new Set(surface.properties.kind.enum);
  const geometries = new Set(surface.geometries);
  const editableKinds = new Set(surface.editableKinds);
  for (const feature of features) {
    const properties = feature.properties;
    const label = properties.entityId ?? 'an unnamed surface feature';
    requireCondition(kinds.has(properties.kind), `${label}: kind ${properties.kind} is not in the contract`);
    requireCondition(geometries.has(feature.geometry.type), `${label}: geometry type is not in the contract`);
    if (!frameKinds.includes(properties.kind)) {
      requireCondition(editableKinds.has(properties.kind), `${label}: kind is not editable in version 5`);
    }
    validateFrameProperties(feature);
    for (const field of ['name', 'osmTag']) {
      if ((fieldRule(surface, field).requiredForKinds ?? []).includes(properties.kind)) {
        requireCondition(typeof properties[field] === 'string' && properties[field].length > 0,
          `${label}: ${properties.kind} requires ${field}`);
      }
    }
    validatePropertyRules(feature, surface);
  }
}

function validateFrameProperties(feature) {
  const properties = feature.properties;
  const {kind, entityId} = properties;
  const allowed = {
    municipality: ['entityId', 'entityVersion', 'kind', 'ISO3166-2', 'labelPoint', 'name', 'name:en', 'population'],
    context: ['entityId', 'entityVersion', 'kind', 'name'],
    sea: ['entityId', 'entityVersion', 'kind'],
  }[kind];
  if (!allowed) return;
  for (const field of Object.keys(properties)) {
    requireCondition(allowed.includes(field), `${entityId}: ${kind} must not store ${field}`);
  }
}

function validatePropertyRules(feature, surface) {
  const properties = feature.properties;
  const label = properties.entityId ?? 'an unnamed surface feature';
  for (const [field, rule] of Object.entries(surface.properties)) {
    const value = properties[field];
    if (value === undefined) continue;
    const allowed = rule.allowedForKinds;
    if (allowed) {
      requireCondition(allowed.includes(properties.kind), `${label}: ${field} is not allowed on ${properties.kind}`);
    }
    if (rule.enum) requireCondition(rule.enum.includes(value), `${label}: ${field} is not in its contract enum`);
    if (rule.type === 'position') requireCondition(isPosition(value), `${label}: ${field} is not a WGS84 position`);
    if (rule.type === 'positions') requireCondition(isPositions(value), `${label}: ${field} is not a WGS84 line`);
    if (rule.type === 'boolean') requireCondition(typeof value === 'boolean', `${label}: ${field} must be a boolean`);
    if (rule.type === 'integer') requireCondition(Number.isSafeInteger(value), `${label}: ${field} must be an integer`);
    if (typeof rule.minimum === 'number') {
      requireCondition(typeof value === 'number' && value >= rule.minimum, `${label}: ${field} is below its contract minimum`);
    }
    if (typeof rule.maximum === 'number') {
      requireCondition(typeof value === 'number' && value <= rule.maximum, `${label}: ${field} is above its contract maximum`);
    }
    if (typeof rule.maxLength === 'number') {
      requireCondition(typeof value === 'string' && value.length <= rule.maxLength, `${label}: ${field} is too long`);
    }
    if (typeof rule.pattern === 'string') {
      requireCondition(typeof value === 'string' && new RegExp(rule.pattern).test(value),
        `${label}: ${field} does not match its contract pattern`);
    }
    if (Array.isArray(rule.forbiddenValues)) {
      requireCondition(!rule.forbiddenValues.includes(value), `${label}: ${field} is a forbidden value`);
    }
    if (typeof rule.ignoredCharactersPattern === 'string' && typeof value === 'string') {
      const stripped = value.replace(new RegExp(rule.ignoredCharactersPattern, 'gu'), '');
      requireCondition(!Array.isArray(rule.forbiddenValues) || !rule.forbiddenValues.includes(stripped),
        `${label}: ${field} is a forbidden value`);
    }
  }
  for (const [field, rule] of Object.entries(surface.properties)) {
    const anyRule = rule.requiredWithAnyForKinds;
    if (!anyRule?.kinds.includes(properties.kind)) continue;
    const hasTrigger = anyRule.any.some(trigger => properties[trigger] !== undefined);
    if (hasTrigger) {
      requireCondition(properties[field] !== undefined, `${label}: ${anyRule.any.join(' or ')} requires ${field}`);
    }
  }
}

function validateKindGeometry(features) {
  const areaKinds = new Set([
    ...frameKinds, ...storedGreenKinds, 'protected-area', 'shade', 'lake', 'reservoir', 'pond', 'basin', 'water',
  ]);
  const riverKinds = new Set(riverAreaKinds);
  const lineKinds = new Set(['ditch', 'drain']);
  for (const feature of features) {
    const {kind, entityId} = feature.properties;
    const label = entityId ?? 'an unnamed surface feature';
    validateStoredGeometry(feature);
    const isArea = ['Polygon', 'MultiPolygon'].includes(feature.geometry.type);
    const isLine = feature.geometry.type === 'LineString';
    if (areaKinds.has(kind)) requireCondition(isArea, `${label}: ${kind} needs an area`);
    if (lineKinds.has(kind)) requireCondition(isLine, `${label}: ${kind} needs a LineString`);
    if (riverKinds.has(kind)) requireCondition(isArea || isLine, `${label}: ${kind} needs an area or a line`);
    if (feature.properties.iconPoint !== undefined) {
      requireCondition(lakeAreaKinds.includes(kind), `${label}: iconPoint belongs on a lake`);
      requireCondition(isPosition(feature.properties.iconPoint), `${label}: iconPoint is not a WGS84 position`);
      requireCondition(lakeRings(feature.geometry).some(rings => lakeIconPointFits(feature.properties.iconPoint, rings)),
        `${label}: iconPoint is not inside its lake`);
    }
  }
}

// The shared checker resolves link targets. This seed's stricter policy also refuses a river link on a lake or on a
// line, because those objects keep their own card and never claim the river's identity.
function validateRiverLinkOwners(features) {
  for (const feature of features) {
    const {kind, entityId, riverEntityId} = feature.properties;
    if (riverEntityId === undefined) continue;
    requireCondition(
      riverAreaKinds.includes(kind) && ['Polygon', 'MultiPolygon'].includes(feature.geometry?.type),
      `${entityId ?? 'an unnamed surface feature'}: riverEntityId belongs on a polygonal river area`
    );
  }
}

function validateLinks(features, sources, rules, {contractsDirectory, greenKinds}) {
  const targets = byIdentity(features);
  for (const feature of features) {
    const {kind, entityId, greenAreaEntityId, riverEntityId} = feature.properties;
    const label = entityId ?? 'an unnamed surface feature';
    if (greenAreaEntityId !== undefined) {
      requireCondition(rules.greenAreaEntityId.pattern.test(greenAreaEntityId), `${label}: invalid greenAreaEntityId`);
      const area = targets.get(greenAreaEntityId);
      requireCondition(area && greenKinds.includes(area.properties.kind),
        `${label}: greenAreaEntityId has no green area in ${surfaceFile}`);
    }
    if (riverEntityId !== undefined) {
      requireCondition(rules.riverEntityId.pattern.test(riverEntityId), `${label}: invalid riverEntityId`);
      requireCondition(riverAreaKinds.includes(kind) && feature.geometry.type !== 'LineString',
        `${label}: riverEntityId belongs on a polygonal river area`);
      const river = targets.get(riverEntityId);
      requireCondition(river && riverLineKinds.includes(river.properties.kind) && river.geometry.type === 'LineString',
        `${label}: riverEntityId has no waterway line in ${surfaceFile}`);
    }
  }
  const shades = features.filter(feature => feature.properties.kind === 'shade');
  validateShadeFeatures(shades, sources.land, {contractsDirectory, greenKinds});
}

function validateRetiredFacts(features) {
  for (const feature of features) {
    const properties = feature.properties;
    const {kind, entityId} = properties;
    const label = entityId ?? 'an unnamed surface feature';
    requireCondition(!['country', 'ocean', 'coastline', 'unassigned-water'].includes(kind),
      `${label}: retired kind ${kind} is still present`);
    requireCondition(entityId !== retiredIdentity, `${label}: retired identity is still present`);
    for (const field of retiredProperties) {
      requireCondition(!Object.hasOwn(properties, field), `${label}: retired field ${field} is still present`);
    }
  }
}

function validateSourceProvenance(features, sources) {
  const originals = new Map();
  for (const collection of [sources.land, sources.water, sources.contextCountries, sources.municipalities, sources.protectedAreas]) {
    for (const feature of collection.features) {
      originals.set(feature.properties.entityId, feature.properties);
    }
  }
  for (const feature of features) {
    const {entityId, entityVersion} = feature.properties;
    if (entityId === seaIdentity || entityId.startsWith('derived:shade-')) continue;
    const original = originals.get(entityId);
    requireCondition(original, `${entityId}: output feature has no source identity`);
    requireCondition(
      JSON.stringify(entityVersion) === JSON.stringify(original.entityVersion),
      `${entityId}: source entityVersion was not preserved`
    );
  }
}

// Every rule with a reference is a within-file link here. Roads supply street identity for lake POI addresses, not
// link targets in the surface file.
export function validateSurfaceFeatures(features, sources, options) {
  const {contractsDirectory, greenKinds} = options;
  const {surface, linkRules} = loadSurfaceRules(contractsDirectory);
  validateSourceEntities({type: 'FeatureCollection', entitySchemaVersion: 1, features}, {
    label: surfaceFile,
    contractsDirectory,
  });
  validateRetiredFacts(features);
  validateKindGeometry(features);
  validateContractProperties(features, surface);
  validateRiverLinkOwners(features);
  validateLinks(features, sources, linkRules, {contractsDirectory, greenKinds});
  validateSourceProvenance(features, sources);
  const shades = features.filter(feature => feature.properties.kind === 'shade');
  validateShadeFeatures(shades, sources.land, {contractsDirectory, greenKinds});
  const audit = auditVersion5Layer(surfaceFile, {type: 'FeatureCollection', entitySchemaVersion: 1, features},
    contractsDirectory);
  return {
    status: audit.problems.length === 0 ? 'passed' : 'problems',
    checkedFeatures: features.length,
    checkedLinks: features.filter(feature =>
      feature.properties.greenAreaEntityId || feature.properties.riverEntityId).length,
    checkedPois: features.filter(feature => feature.properties.poiKind !== undefined).length,
    rules: 'editor-layers.json bundleRules.5 surface.geojson, source identity, shade containment and lake icon points',
    audit,
  };
}

function runGeometry(sources, python) {
  let stdout;
  try {
    stdout = execFileSync(python, [pythonScript], {
      input: JSON.stringify({
        seaEntityId: seaIdentity,
        frameSources: frameSources(sources).map(feature => ({
          properties: feature.properties,
          geometry: feature.geometry,
        })),
        waterAreas: sources.water.features.filter(feature => feature.geometry.type !== 'LineString'),
        waterLines: sources.water.features.filter(feature => feature.geometry.type === 'LineString'),
      }),
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    });
  } catch (error) {
    const detail = error.stderr ? `\n${error.stderr}` : '';
    throw new Error(`seedSurface: geometry helper failed: ${error.message}${detail}`, {cause: error});
  }
  try {
    const result = JSON.parse(stdout);
    requireCondition(
      Array.isArray(result.frame) && Array.isArray(result.riverLinks) &&
        Array.isArray(result.ambiguousRivers) && result.riverLinkCounts &&
        result.frameCheck?.status === 'passed',
      'geometry helper returned an incomplete result'
    );
    requireCondition(
      result.frameCheck.missingAreaSquareMetres <= 1e-6 && result.frameCheck.extraAreaSquareMetres <= 1e-6,
      'frame coverage check did not pass'
    );
    requireCondition(
      result.frameCheck.mismatchedSharedSegments.length === 0,
      'shared frame edges are not equal on both sides'
    );
    return result;
  } catch (error) {
    throw new Error('seedSurface: geometry helper did not return a passing surface', {cause: error});
  }
}

function unconvertedItems(sources, geometryResult, labelLines) {
  const duplicateContexts = sources.land.features
    .filter(feature => feature.properties.kind === 'context')
    .map(feature => ({
      entityId: feature.properties.entityId,
      source: 'land.geojson',
      reason: 'duplicate neighbour country; kept from context-countries.geojson',
    }));
  const country = sources.land.features
    .filter(feature => feature.properties.kind === 'country')
    .map(feature => ({entityId: feature.properties.entityId, source: 'land.geojson', reason: 'country outline retired'}));
  const coastlines = sources.water.features
    .filter(feature => feature.properties.kind === 'coastline')
    .map(feature => ({entityId: feature.properties.entityId, source: 'water.geojson', reason: 'coastline line retired'}));
  const retiredWater = sources.municipalities.features
    .filter(feature => feature.properties.entityId === retiredIdentity)
    .map(feature => ({
      entityId: feature.properties.entityId,
      source: 'municipalities.geojson',
      reason: 'retired identity absorbed by the stored sea',
    }));
  const edges = sources.borderEdges.features.map(feature => ({
    entityId: feature.properties.entityId,
    source: 'border-edges.geojson',
    reason: 'border edge retired; shared frame edge is stored in both polygons',
  }));
  const unlinkedRivers = geometryResult.unlinkedRivers.map(item => ({
    entityId: item.entityId,
    source: 'water.geojson',
    reason: item.reason,
  }));
  return [
    ...duplicateContexts,
    ...country,
    ...coastlines,
    ...retiredWater,
    ...edges,
    ...unlinkedRivers,
    ...labelLines.map(item => ({...item, source: 'green-area-labels'})),
  ].sort((first, second) =>
    `${first.source}:${first.entityId}`.localeCompare(`${second.source}:${second.entityId}`));
}

function countsByKind(features) {
  const counts = {};
  for (const feature of features) {
    counts[feature.properties.kind] = (counts[feature.properties.kind] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([first], [second]) => first.localeCompare(second)));
}

function reasonsByCount(items) {
  const counts = {};
  for (const item of items) counts[item.reason] = (counts[item.reason] ?? 0) + 1;
  return Object.fromEntries(Object.entries(counts).sort(([first], [second]) => first.localeCompare(second)));
}

// The array returned here is what a later reviewed step merges into surface.geojson.
export function seedSurface(sources, options) {
  return seedSurfaceWithReport(sources, options).features;
}

export function seedSurfaceWithReport(
  sources,
  {contractsDirectory, python = process.env.PYTHON || 'python3'} = {}
) {
  requireCondition(contractsDirectory, 'a contracts directory is required');
  validateInputs(sources, {contractsDirectory});
  const {surface} = loadSurfaceRules(contractsDirectory);
  const lakePoiTags = {written: [], adjusted: [], findings: [], addressLinks: {matched: [], unlinked: []}};
  const {addressLinks, ...lakePoiTagsReport} = lakePoiTags;
  const streetIndex = streetIdentityIndex({...sources, roads: sources.roads ?? {features: []}});
  const geometryResult = runGeometry(sources, python);
  const built = buildFeatures(sources, geometryResult, {contractsDirectory, python, surface, lakePoiTags, streetIndex});
  const contractValidation = validateSurfaceFeatures(built.features, sources, {
    contractsDirectory,
    greenKinds: sources.greenKinds,
  });
  const unconverted = unconvertedItems(sources, geometryResult, built.consolidatedLabelLines);
  return {
    features: built.features,
    report: {
      inputs: {
        sources: sourceFilenames,
        land: sources.land.features.length,
        water: sources.water.features.length,
        places: sources.places.features.length,
        contextCountries: sources.contextCountries.features.length,
        municipalities: sources.municipalities.features.length,
        borderEdges: sources.borderEdges.features.length,
        protectedAreas: sources.protectedAreas.features.length,
        slopes: sources.slopes.features.length,
        roads: sources.roads?.features?.length ?? 0,
      },
      outputs: {
        features: built.features.length,
        byKind: countsByKind(built.features),
      },
      frame: geometryResult.frameCheck,
      riverLinks: geometryResult.riverLinks,
      ambiguousRivers: geometryResult.ambiguousRivers,
      riverLinkCounts: geometryResult.riverLinkCounts,
      lakePoiTags: lakePoiTagsReport,
      addressLinks,
      unconverted,
      unconvertedByReason: reasonsByCount(unconverted),
      contractValidation,
    },
  };
}

// Resolve symlinks and /proc-style aliases before comparing paths. A writable alias for data/sources
// would otherwise pass a lexical check and still let the CLI overwrite reviewed sources.
function canonicalPath(candidate) {
  let current = path.resolve(candidate);
  const missing = [];
  while (!fs.existsSync(current)) {
    missing.unshift(path.basename(current));
    const parent = path.dirname(current);
    requireCondition(parent !== current, `cannot resolve ${candidate}`);
    current = parent;
  }
  return path.join(fs.realpathSync(current), ...missing);
}

function assertOutputDirectory(outputDirectory) {
  requireCondition(outputDirectory, 'Usage: seed-surface.mjs --output-directory <directory> --contracts-directory <directory>');
  const resolved = canonicalPath(outputDirectory);
  const guarded = canonicalPath(sourcesDirectory);
  requireCondition(
    resolved !== guarded && !resolved.startsWith(`${guarded}${path.sep}`),
    'outputDirectory must never write into data/sources'
  );
  return resolved;
}

function readSources(sourceDirectory) {
  const contents = {};
  for (const filename of sourceFilenames) {
    const filenameOnDisk = path.join(sourceDirectory, filename);
    requireCondition(fs.existsSync(filenameOnDisk), `missing source file: ${filenameOnDisk}`);
    contents[filename] = fs.readFileSync(filenameOnDisk, 'utf8');
  }
  const provenance = JSON.parse(contents['provenance.json']);
  const greenKinds = provenance?.relief?.buildParameters?.greenKinds;
  requireCondition(Array.isArray(greenKinds), 'provenance has no relief.buildParameters.greenKinds');
  return {
    land: JSON.parse(contents['land.geojson']),
    water: JSON.parse(contents['water.geojson']),
    places: JSON.parse(contents['places.geojson']),
    settlementAreas: JSON.parse(contents['settlement-areas.geojson']),
    contextCountries: JSON.parse(contents['context-countries.geojson']),
    municipalities: JSON.parse(contents['municipalities.geojson']),
    borderEdges: JSON.parse(contents['border-edges.geojson']),
    protectedAreas: JSON.parse(contents['protected-areas.geojson']),
    slopes: JSON.parse(contents['slopes.geojson']),
    roads: JSON.parse(contents['roads.geojson']),
    greenKinds,
  };
}

function fileHash(filename) {
  return createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
}

function writeOutput(outputDirectory, result, sourceDirectory) {
  fs.mkdirSync(outputDirectory, {recursive: true});
  const collection = {type: 'FeatureCollection', entitySchemaVersion: 1, features: result.features};
  const surfacePath = path.join(outputDirectory, surfaceFile);
  const reportPath = path.join(outputDirectory, 'seed-v5-surface-report.json');
  const report = {
    ...result.report,
    inputs: {
      ...result.report.inputs,
      sources: sourceFilenames.map(filename => ({
        filename,
        sha256: fileHash(path.join(sourceDirectory, filename)),
      })),
    },
  };
  fs.writeFileSync(surfacePath, `${JSON.stringify(collection, null, 2)}\n`);
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  return {surfacePath, reportPath, report};
}

function formatCounts(counts) {
  return Object.entries(counts).map(([name, count]) => `${name}=${count}`).join(', ') || 'none';
}

function printSummary(surfacePath, reportPath, report) {
  console.log(`Surface written to ${surfacePath}`);
  console.log(`Report written to ${reportPath}`);
  console.log(`Output: ${report.outputs.features} features (${formatCounts(report.outputs.byKind)})`);
  console.log(`Frame: ${report.frame.checkedPolygons} polygons, ${report.frame.sharedSegments} shared segments,` +
    ` ${report.frame.mismatchedSharedSegments.length} mismatches`);
  const links = report.riverLinkCounts;
  console.log(`River areas: linkedByName=${links.linkedByName},` +
    ` linkedBySingleCrossing=${links.linkedBySingleCrossing},` +
    ` ambiguous=${links.ambiguous}, unlinked=${links.unlinked}`);
  console.log(`Lake POIs: written=${report.lakePoiTags.written.length},` +
    ` snapped=${report.lakePoiTags.adjusted.length}, findings=${report.lakePoiTags.findings.length}`);
  console.log(`Lake POI street links: ${report.addressLinks.matched.length} linked,` +
    ` ${report.addressLinks.unlinked.length} unlinked`);
  console.log(`Unconverted ${report.unconverted.length}: ${formatCounts(report.unconvertedByReason)}`);
  console.log(`Contract validation: ${report.contractValidation.status}` +
    ` (${report.contractValidation.checkedFeatures} features, ${report.contractValidation.checkedLinks} links,` +
    ` ${report.contractValidation.checkedPois} lake POIs)`);
  for (const problem of report.contractValidation.audit.problems) console.log(`  ${problem.message}`);
}

function main() {
  const argv = process.argv.slice(2);
  const contractsDirectory = contractsDirectoryFrom(argv, 'seed-surface.mjs');
  const outputDirectory = assertOutputDirectory(optionValue(argv, '--output-directory'));
  const sourceDirectory = path.resolve(optionValue(argv, '--source-directory', sourcesDirectory));
  const python = optionValue(argv, '--python', process.env.PYTHON || 'python3');
  const sources = readSources(sourceDirectory);
  const result = seedSurfaceWithReport(sources, {contractsDirectory, python});
  const written = writeOutput(outputDirectory, result, sourceDirectory);
  printSummary(written.surfacePath, written.reportPath, written.report);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
