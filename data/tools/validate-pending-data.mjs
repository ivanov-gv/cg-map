// Structural validation for the pending version-6 lineage and normalized transit documents.
// Published JSON Schemas (read from the caller-supplied contracts directory) are the authority for
// every structural shape; this module adds only the cross-record checks JSON Schema cannot express
// (reference existence, identity uniqueness, timing offsets). It never validates the current version-4
// sources and never replaces check-data. See docs/runbooks/data.md.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import {derivedGeometryProblem, geometryProblem} from './changeset-geometry.mjs';
import {contractsDirectoryFrom, readContract} from './contracts.mjs';
import {sameValue} from './fact-merge.mjs';

const stopFilename = 'transport-stops.geojson';
const routesFilename = 'transit-routes.json';
const monthsPerYear = 12;
const hoursPerDay = 24;
const minutesPerHour = 60;
const secondsPerMinute = 60;
const millisecondsPerSecond = 1000;
const millisecondsPerMinute = secondsPerMinute * millisecondsPerSecond;
const leapYearDivisor = 4;
const centuryYearDivisor = 100;
const gregorianLeapYearDivisor = 400;
const firstLeapSecondYear = 1972;
const leapSecondUtcDates = new Set([
  '1972-06-30', '1972-12-31', '1973-12-31', '1974-12-31', '1975-12-31', '1976-12-31',
  '1977-12-31', '1978-12-31', '1979-12-31', '1981-06-30', '1982-06-30', '1983-06-30',
  '1985-06-30', '1987-12-31', '1989-12-31', '1990-12-31', '1992-06-30', '1993-06-30',
  '1994-06-30', '1995-12-31', '1997-06-30', '1998-12-31', '2005-12-31', '2008-12-31',
  '2012-06-30', '2015-06-30', '2016-12-31'
]);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const schemaFiles = [
  'entity-lineage.schema.json',
  'source-entities-v2.schema.json',
  'transport-stops-v2.schema.json',
  'transit-routes-v2.schema.json',
  'editor-merge-report.schema.json',
  'editor-changeset-v3.schema.json'
];

function isValidDateTime(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?([Zz]|([+-])(\d{2}):(\d{2}))$/u.exec(value);
  if (match === null || match[0] !== value) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const isLeapYear = year % leapYearDivisor === 0
    && (year % centuryYearDivisor !== 0 || year % gregorianLeapYearDivisor === 0);
  const daysInMonth = [31, isLeapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > monthsPerYear || day < 1 || day > daysInMonth[month - 1]) return false;
  if (hour >= hoursPerDay || minute >= minutesPerHour || second > secondsPerMinute) return false;

  let offsetInMinutes = 0;
  if (match[8] !== undefined) {
    const offsetHour = Number(match[9]);
    const offsetMinute = Number(match[10]);
    if (offsetHour >= hoursPerDay || offsetMinute >= minutesPerHour) return false;
    const offsetDirection = match[8] === '+' ? 1 : -1;
    offsetInMinutes = offsetDirection * (offsetHour * minutesPerHour + offsetMinute);
  }

  if (second === secondsPerMinute) {
    return isValidLeapSecond(year, month, day, hour, minute, offsetInMinutes);
  }
  return true;
}

function isValidLeapSecond(year, month, day, hour, minute, offsetInMinutes) {
  if (year < firstLeapSecondYear) return false;
  const lastNormalSecond = secondsPerMinute - 1;
  // Resolve the validated local timestamp's preceding second against the UTC insertion dates.
  const utcSecondBeforeLeap = new Date(
    Date.UTC(year, month - 1, day, hour, minute, lastNormalSecond)
    - offsetInMinutes * millisecondsPerMinute
  );
  const utcDate = utcSecondBeforeLeap.toISOString().slice(0, 10);
  return utcSecondBeforeLeap.getUTCHours() === hoursPerDay - 1
    && utcSecondBeforeLeap.getUTCMinutes() === minutesPerHour - 1
    && utcSecondBeforeLeap.getUTCSeconds() === secondsPerMinute - 1
    && leapSecondUtcDates.has(utcDate);
}

function buildAjv(contractsDirectory) {
  const ajv = new Ajv2020({strict: false, formats: {'date-time': isValidDateTime}});
  for (const filename of schemaFiles) ajv.addSchema(readContract(contractsDirectory, filename));
  return ajv;
}

function schemaErrors(ajv) {
  return (ajv.errors ?? []).map(error => `${error.instancePath || ''} ${error.message}`.trim()).join('; ');
}

function requireSchema(ajv, id, value, label) {
  if (ajv.validate(id, value)) return;
  throw new Error(`${label}: ${schemaErrors(ajv)}`);
}

// Select the pending model only from the published v6 rules; released rules are not a fallback.
export function pendingModel(contractsDirectory) {
  const ajv = buildAjv(contractsDirectory);
  const editorLayers = readContract(contractsDirectory, 'editor-layers.json');
  const validateEditorLayers = ajv.compile(readContract(contractsDirectory, 'editor-layers.schema.json'));
  if (!validateEditorLayers(editorLayers)) {
    throw new Error(`editor-layers.json: ${schemaErrors(validateEditorLayers)}`);
  }
  const rules = editorLayers.bundleRules?.['6'];
  if (rules === undefined) throw new Error('editor-layers.json has no pending version-6 rules');
  const transitSchema = readContract(contractsDirectory, 'transit-routes-v2.schema.json');
  return {
    ajv,
    rules,
    transitSchema,
    recordCollections: transitRecordCollections(transitSchema)
  };
}

export function validateEditorChangeset(changeset, {contractsDirectory} = {}) {
  const ajv = buildAjv(contractsDirectory);
  requireSchema(ajv, 'https://github.com/ivanov-gv/cg-map/contracts/editor-changeset/v3', changeset, 'changeset');
  for (const operation of changeset.operations) {
    if (operation.operation === 'add') continue;
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify(operation.before)).digest('hex');
    if (fingerprint !== operation.beforeFingerprint) {
      throw new Error(`${operation.filename}: reviewed before fingerprint does not match`);
    }
  }
  return changeset;
}

export function validateEditorMergeReport(report, {contractsDirectory} = {}) {
  const ajv = buildAjv(contractsDirectory);
  requireSchema(ajv, 'https://github.com/ivanov-gv/cg-map/contracts/editor-merge-report/v1', report, 'merge report');
  return report;
}

export function validateEditorCorrections(corrections, {contractsDirectory, ajv} = {}) {
  const validator = ajv ?? buildAjv(contractsDirectory);
  const validateCorrections = validator.compile(readContract(contractsDirectory, 'editor-corrections.schema.json'));
  if (!validateCorrections(corrections)) {
    throw new Error(`editor-corrections.json: ${schemaErrors(validateCorrections)}`);
  }
  return corrections;
}

function propertiesOf(record) {
  return isObject(record?.properties) ? record.properties : record;
}

function checkMemberships(properties, label) {
  const memberships = properties.sourceMemberships;
  const seenSourceIds = new Set();
  let previousSourceId;
  for (const membership of memberships) {
    const sourceId = membership.sourceEntityId;
    if (seenSourceIds.has(sourceId)) throw new Error(`${label}: duplicate sourceEntityId ${sourceId}`);
    if (previousSourceId !== undefined && previousSourceId >= sourceId) {
      throw new Error(`${label}: sourceMemberships must be sorted by sourceEntityId`);
    }
    seenSourceIds.add(sourceId);
    previousSourceId = sourceId;
  }
}

// Collection constraints JSON Schema cannot express: parts are distinct and share all lineage metadata.
function checkSplitEntities(records, label) {
  const entities = new Map();
  for (const [index, record] of records.entries()) {
    const properties = propertiesOf(record);
    const {entityId, entityVersion, entityPart, sourceMemberships} = properties;
    checkMemberships(properties, `${label}[${index}]`);
    const previous = entities.get(entityId);
    if (previous === undefined) {
      entities.set(entityId, {version: entityVersion, sourceMemberships, parts: new Set([entityPart])});
      continue;
    }
    const hasDistinctPart = entityPart !== undefined && !previous.parts.has(undefined) && !previous.parts.has(entityPart);
    if (!hasDistinctPart) throw new Error(`${label}[${index}]: duplicate entityId or entityPart: ${entityId}`);
    if (previous.version !== entityVersion) throw new Error(`${label}[${index}]: split entity versions differ: ${entityId}`);
    if (!sameValue(previous.sourceMemberships, sourceMemberships)) {
      throw new Error(`${label}[${index}]: split entity source memberships differ: ${entityId}`);
    }
    previous.parts.add(entityPart);
  }
}

export function validateLineageCollection(collection, {contractsDirectory, label = 'GeoJSON', ajv} = {}) {
  const validator = ajv ?? buildAjv(contractsDirectory);
  requireSchema(validator, 'https://github.com/ivanov-gv/cg-map/contracts/source-entities/v2', collection, label);
  checkSplitEntities(collection.features, label);
  return collection.features.length;
}

export function validateCanonicalStops(collection, {contractsDirectory, label = stopFilename, ajv} = {}) {
  const validator = ajv ?? buildAjv(contractsDirectory);
  requireSchema(validator, 'https://github.com/ivanov-gv/cg-map/contracts/transport-stops/v2', collection, label);
  const stopIds = new Set();
  for (const [index, feature] of collection.features.entries()) {
    const stopId = feature.properties.entityId;
    checkMemberships(feature.properties, `${label}[${index}]`);
    if (stopIds.has(stopId)) throw new Error(`${label}[${index}]: duplicate canonical stop entityId ${stopId}`);
    stopIds.add(stopId);
  }
  return stopIds;
}

function transitRecordCollections(transitSchema) {
  const collections = new Map();
  for (const [collectionName, collectionRule] of Object.entries(transitSchema.properties)) {
    const recordReference = collectionRule.items?.$ref;
    const recordKind = recordReference?.match(/#\/\$defs\/([A-Za-z]+)$/)?.[1];
    if (recordKind !== undefined) collections.set(recordKind, collectionName);
  }
  return collections;
}

function requireRecordReferences(recordsById, entityId, expectedKind, label) {
  const matches = recordsById.get(entityId) ?? [];
  if (matches.length === 0 || matches.some(({kind}) => kind !== expectedKind)) {
    throw new Error(`${label}: ${expectedKind} reference ${entityId} does not resolve to that kind`);
  }
  return matches.map(({record}) => record);
}

function validateTransitSemantics(document, {stopIds, recordCollections}) {
  const recordsById = new Map();
  const records = [];
  for (const [kind, collectionName] of recordCollections) {
    for (const record of document[collectionName]) {
      records.push({kind, record});
      const entries = recordsById.get(record.entityId) ?? [];
      entries.push({kind, record});
      recordsById.set(record.entityId, entries);
    }
  }
  for (const [entityId, entries] of recordsById) {
    const recordKinds = new Set(entries.map(({kind}) => kind));
    if (recordKinds.size > 1) throw new Error(`transit-routes: duplicate entityId across record kinds ${entityId}`);
  }
  checkSplitEntities(records.map(({record}) => record), 'transit-routes');

  let hasStopReferences = false;
  for (const direction of document.directions) {
    requireRecordReferences(recordsById, direction.lineEntityId, 'line', `transit-routes direction ${direction.entityId}`);
  }
  for (const variant of document.variants) {
    requireRecordReferences(recordsById, variant.directionEntityId, 'direction', `transit-routes variant ${variant.entityId}`);
    for (const [index, stop] of variant.stops.entries()) {
      if (typeof stop !== 'string') continue;
      hasStopReferences = true;
      if (stopIds === undefined || !stopIds.has(stop)) {
        throw new Error(`transit-routes: variant ${variant.entityId} stop ${index}: stop ${stop} does not exist`);
      }
    }
  }
  for (const timing of document.timingProfiles) {
    const variants = requireRecordReferences(
      recordsById,
      timing.variantEntityId,
      'variant',
      `transit-routes timing profile ${timing.entityId}`
    );
    for (const variant of variants) {
      if (timing.offsets.length !== variant.stops.length) {
        throw new Error(`transit-routes: timing profile ${timing.entityId}: offsets must align with the variant stop occurrences`);
      }
      if (timing.offsets[0] !== 0) throw new Error(`transit-routes: timing profile ${timing.entityId}: offsets must start at zero`);
      for (let index = 1; index < timing.offsets.length; index += 1) {
        if (timing.offsets[index] < timing.offsets[index - 1]) {
          throw new Error(`transit-routes: timing profile ${timing.entityId}: offsets must never decrease`);
        }
      }
    }
  }
  return hasStopReferences;
}

// Validate a normalized route document using its published schema and its contract-declared record collections.
export function validateTransitDocument(document, {contractsDirectory, stopIds, ajv, transitSchema} = {}) {
  const model = ajv && transitSchema ? {ajv, transitSchema} : pendingModel(contractsDirectory);
  requireSchema(model.ajv, 'https://github.com/ivanov-gv/cg-map/contracts/transit-routes/v2', document, 'transit-routes');
  const hasStopReferences = validateTransitSemantics(document, {
    stopIds,
    recordCollections: transitRecordCollections(model.transitSchema)
  });
  if (hasStopReferences && stopIds === undefined) {
    throw new Error(`transit-routes: ${stopFilename} is required for stop references`);
  }
  return document;
}

function geometryTypesForFeature(feature, layerRules) {
  const geometryType = feature.geometry?.type;
  const geometryRole = ['Polygon', 'MultiPolygon'].includes(geometryType)
    ? 'area'
    : geometryType === 'LineString' ? 'line' : undefined;
  const kindRule = layerRules.geometriesForKinds?.[feature.properties?.kind];
  return geometryRole === undefined ? layerRules.geometries : kindRule?.[geometryRole] ?? layerRules.geometries;
}

function validateSourceGeometry(filename, feature, layerRules, index) {
  const allowedTypes = geometryTypesForFeature(feature, layerRules);
  const findProblem = layerRules.derivedGeometry ? derivedGeometryProblem : geometryProblem;
  const problem = findProblem(feature.geometry, allowedTypes);
  if (problem !== null) throw new Error(`${filename}.features[${index}]: ${problem}`);
}

function parseJSONFile(directory, filename, overrides) {
  if (overrides.has(filename)) return overrides.get(filename);
  try {
    return JSON.parse(fs.readFileSync(path.join(directory, filename), 'utf8'));
  } catch (error) {
    throw new Error(`${filename}: ${error.message}`, {cause: error});
  }
}

function fileRecords(document) {
  if (Array.isArray(document?.features)) return document.features;
  if (isObject(document)) return Object.values(document).filter(Array.isArray).flat();
  return [];
}

function validateCrossFileReferences(documents, rules) {
  const recordsByFile = new Map(
    [...documents].map(([filename, document]) => [filename, fileRecords(document)])
  );
  for (const [filename, document] of documents) {
    const layerRules = rules.layers[filename];
    if (!filename.endsWith('.geojson')) continue;
    for (const [index, feature] of document.features.entries()) {
      for (const [propertyName, propertyRule] of Object.entries(layerRules.properties)) {
        if (propertyRule.reference === undefined || feature.properties[propertyName] === undefined) continue;
        const values = Array.isArray(feature.properties[propertyName])
          ? feature.properties[propertyName]
          : [feature.properties[propertyName]];
        const targets = recordsByFile.get(propertyRule.reference) ?? [];
        for (const value of values) {
          const matches = targets.filter(target => propertiesOf(target).entityId === value);
          if (matches.length === 0) {
            throw new Error(`${filename}.features[${index}].properties.${propertyName}: reference ${value} does not exist in ${propertyRule.reference}`);
          }
          const kindRestrictions = propertyRule.referenceKinds;
          if (kindRestrictions !== undefined) {
            for (const target of matches) {
              const geometryType = target.geometry?.type;
              const geometryRole = ['Polygon', 'MultiPolygon'].includes(geometryType)
                ? 'area'
                : geometryType === 'LineString' ? 'line' : undefined;
              const allowedKinds = geometryRole === undefined ? [] : kindRestrictions[geometryRole] ?? [];
              if (!allowedKinds.includes(propertiesOf(target).kind)) {
                throw new Error(`${filename}.features[${index}].properties.${propertyName}: reference ${value} has an unsupported kind`);
              }
            }
          }
        }
      }
    }
  }
}

// A document is accepted only when the v6 rules name it and its published structural contract validates it.
export function validatePendingBundle(directory, {contractsDirectory, documents = new Map()} = {}) {
  const {ajv, rules, transitSchema} = pendingModel(contractsDirectory);
  const entries = fs.readdirSync(directory, {withFileTypes: true});
  for (const entry of entries) {
    if (!entry.isFile()) throw new Error(`${entry.name}: pending bundle entries must be regular files`);
  }
  const filenames = new Set([...entries.map(({name}) => name), ...documents.keys()]);
  const parsedDocuments = new Map();
  for (const filename of filenames) {
    if (filename === 'editor-corrections.json') {
      validateEditorCorrections(parseJSONFile(directory, filename, documents), {contractsDirectory, ajv});
      continue;
    }
    if (!Object.hasOwn(rules.layers, filename)) {
      throw new Error(`${filename}: not part of the pending v6 model`);
    }
    const document = parseJSONFile(directory, filename, documents);
    if (!isObject(document)) throw new Error(`${filename}: expected a JSON object`);
    parsedDocuments.set(filename, document);
  }

  let stopIds;
  for (const [filename, document] of parsedDocuments) {
    if (filename.endsWith('.geojson')) {
      const layerRules = rules.layers[filename];
      if (filename === stopFilename) {
        stopIds = validateCanonicalStops(document, {contractsDirectory, label: filename, ajv});
      } else {
        validateLineageCollection(document, {contractsDirectory, label: filename, ajv});
      }
      for (const [index, feature] of document.features.entries()) {
        validateSourceGeometry(filename, feature, layerRules, index);
      }
      continue;
    }
    if (filename !== routesFilename) throw new Error(`${filename}: no pending document schema is defined`);
  }
  const routes = parsedDocuments.get(routesFilename);
  if (routes !== undefined) {
    validateTransitDocument(routes, {contractsDirectory, stopIds, ajv, transitSchema});
  }
  validateCrossFileReferences(parsedDocuments, rules);
  return {stops: stopIds?.size ?? 0};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const contractsDirectory = contractsDirectoryFrom(argv, 'check-pending-data.mjs');
  const directory = argv.find((argument, index) => !argument.startsWith('--') && argv[index - 1] !== '--contracts-directory');
  if (!directory) throw new Error('Usage: check-pending-data.mjs <pending-directory> --contracts-directory <directory>');
  const {stops} = validatePendingBundle(directory, {contractsDirectory});
  console.log(`Validated pending lineage and normalized transit documents with ${stops} canonical stops.`);
}
