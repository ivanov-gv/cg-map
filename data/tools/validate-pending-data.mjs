// Validate complete pending version-6 bundles. Published schemas own structural shapes; this module
// adds stable-ID resolution, identity ownership, source geometry structure and transit semantics, then
// delegates one local-geometry topology batch to Python. It never compares spatial relationships across
// canonical files or current sources.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import {canonicalSourceGeometryProblem} from './changeset-geometry.mjs';
import {contractsDirectoryFrom, readContract} from './contracts.mjs';
import {sameValue} from './fact-merge.mjs';
import {normalizeStreetName} from './street-normalization.mjs';

const stopFilename = 'transport-stops.geojson';
const stopSchemaId = 'https://github.com/ivanov-gv/cg-map/contracts/transport-stops/v2';
const placesFilename = 'places.geojson';
const routesFilename = 'transit-routes.json';
const canonicalBundleSchemaFilename = 'canonical-bundle.schema.json';
const producerCanonicalFilenames = [
  'administrative.geojson',
  'bridges.geojson',
  'buildings.geojson',
  'canyon-rims.geojson',
  'green-areas.geojson',
  'places.geojson',
  'railways.geojson',
  'relief.geojson',
  'roads.geojson',
  'settlements.geojson',
  'surface.geojson',
  'transit-routes.json'
];
const mapCatalogSchemaFilename = 'map-catalog.schema.json';
const mapCatalogSchemaId = 'https://github.com/ivanov-gv/cg-map/contracts/map-catalog/v1';
const canonicalGeometryScript = fileURLToPath(new URL('./canonical_geometry.py', import.meta.url));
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

function buildAjv(contractsDirectory, additionalSchemas = []) {
  const ajv = new Ajv2020({strict: false, formats: {'date-time': isValidDateTime}});
  const schemasById = new Map();
  const supportSchemas = [
    'entity-lineage.schema.json',
    'source-entities-v2.schema.json',
    'editor-merge-report.schema.json',
    'editor-changeset-v3.schema.json'
  ].map(filename => readContract(contractsDirectory, filename));
  for (const schema of [...supportSchemas, ...additionalSchemas]) {
    if (typeof schema.$id !== 'string' || schemasById.has(schema.$id)) continue;
    schemasById.set(schema.$id, schema);
  }
  for (const schema of schemasById.values()) ajv.addSchema(schema);
  return ajv;
}

function schemaErrors(ajv) {
  return (ajv.errors ?? []).map(error => `${error.instancePath || ''} ${error.message}`.trim()).join('; ');
}

function requireSchema(ajv, id, value, label) {
  if (ajv.validate(id, value)) return;
  throw new Error(`${label}: ${schemaErrors(ajv)}`);
}

function assertFilenameSet(label, filenames, expectedFilenames) {
  if (!Array.isArray(filenames)) throw new Error(`${label}: expected a filename array`);
  const actualSet = new Set(filenames);
  const expectedSet = new Set(expectedFilenames);
  const missing = expectedFilenames.filter(filename => !actualSet.has(filename));
  const unexpected = filenames.filter(filename => !expectedSet.has(filename));
  const duplicates = filenames.filter((filename, index) => filenames.indexOf(filename) !== index);
  if (missing.length === 0 && unexpected.length === 0 && duplicates.length === 0) return;
  throw new Error(
    `${label}: canonical v6 filename mismatch; missing ${missing.join(', ') || 'none'}, `
    + `unexpected ${unexpected.join(', ') || 'none'}, duplicates ${duplicates.join(', ') || 'none'}`
  );
}

function readContractSchemaInventory(contractsDirectory) {
  const schemaInventory = new Map();
  const schemaFilenames = fs.readdirSync(contractsDirectory).filter(filename => filename.endsWith('.schema.json'));
  for (const filename of schemaFilenames) {
    const schema = readContract(contractsDirectory, filename);
    if (typeof schema.$id !== 'string') continue;
    if (schemaInventory.has(schema.$id)) {
      throw new Error(`Contract schema ID ${schema.$id} is registered more than once`);
    }
    schemaInventory.set(schema.$id, {filename, schema});
  }
  return schemaInventory;
}

function readCanonicalBundleSchema(contractsDirectory) {
  const schemaPath = path.join(contractsDirectory, canonicalBundleSchemaFilename);
  if (!fs.existsSync(schemaPath)) {
    throw new Error(`${canonicalBundleSchemaFilename} is required by the committed Contracts registry`);
  }
  return readContract(contractsDirectory, canonicalBundleSchemaFilename);
}

function validateCanonicalBundleRegistry(schema, schemaInventory) {
  if (typeof schema.$id !== 'string') {
    throw new Error(`${canonicalBundleSchemaFilename} must declare a schema ID`);
  }
  const registeredSchema = schemaInventory.get(schema.$id);
  if (registeredSchema?.filename !== canonicalBundleSchemaFilename) {
    throw new Error(`${canonicalBundleSchemaFilename} is missing from the contract schema inventory`);
  }
  const canonicalFilenames = Object.keys(schema.properties ?? {});
  if (!canonicalFilenames.includes(placesFilename) || !canonicalFilenames.includes(routesFilename)) {
    throw new Error(`${canonicalBundleSchemaFilename} must include ${placesFilename} and ${routesFilename}`);
  }
  // shortcut: allow the legacy stops file; remove when Data pins the bus-stop release (#887).
  const expectedCanonicalFilenames = canonicalFilenames.includes(stopFilename)
    ? [...producerCanonicalFilenames, stopFilename]
    : producerCanonicalFilenames;
  assertFilenameSet(`${canonicalBundleSchemaFilename} files`, canonicalFilenames, expectedCanonicalFilenames);
  assertFilenameSet(`${canonicalBundleSchemaFilename} required`, schema.required, canonicalFilenames);

  const canonicalSchemas = new Map();
  for (const filename of canonicalFilenames) {
    const schemaReference = schema.properties[filename]?.$ref;
    if (typeof schemaReference !== 'string') {
      throw new Error(`${canonicalBundleSchemaFilename}: ${filename} must reference a registered source schema`);
    }
    const sourceSchemaId = schemaReference.split('#')[0];
    const sourceSchema = schemaInventory.get(sourceSchemaId);
    if (sourceSchema === undefined) {
      throw new Error(`${canonicalBundleSchemaFilename}: ${filename} references unregistered schema ID ${sourceSchemaId}`);
    }
    canonicalSchemas.set(filename, {schemaId: schemaReference, schema: sourceSchema.schema});
  }
  return {canonicalSchemas, canonicalFilenames};
}

function filenamesFromEditorBundleSchema(schema) {
  const version6 = schema.oneOf?.find(entry => entry.properties?.version?.const === 6);
  const filenames = version6?.properties?.layers?.items?.properties?.filename?.enum;
  if (!Array.isArray(filenames)) {
    throw new Error('editor-bundle.schema.json has no version-6 filename registration');
  }
  return filenames;
}

// Select source schemas from Contracts' v6 registry and require matching manifest and rules.
export function pendingModel(contractsDirectory) {
  const canonicalBundleSchema = readCanonicalBundleSchema(contractsDirectory);
  const schemaInventory = readContractSchemaInventory(contractsDirectory);
  const {canonicalSchemas, canonicalFilenames} = validateCanonicalBundleRegistry(canonicalBundleSchema, schemaInventory);
  const inventorySchemas = [...schemaInventory.values()].map(({schema}) => schema);
  const ajv = buildAjv(contractsDirectory, inventorySchemas);
  const editorLayers = readContract(contractsDirectory, 'editor-layers.json');
  const editorLayersSchema = readContract(contractsDirectory, 'editor-layers.schema.json');
  const validateEditorLayers = ajv.compile(editorLayersSchema);
  if (!validateEditorLayers(editorLayers)) {
    throw new Error(`editor-layers.json: ${schemaErrors(validateEditorLayers)}`);
  }
  const rules = editorLayers.bundleRules?.['6'];
  if (rules === undefined) throw new Error('editor-layers.json has no pending version-6 rules');
  const editorBundleSchema = readContract(contractsDirectory, 'editor-bundle.schema.json');
  assertFilenameSet(
    'editor-bundle.schema.json version 6',
    filenamesFromEditorBundleSchema(editorBundleSchema),
    canonicalFilenames
  );
  assertFilenameSet(
    'editor-layers.json bundleRules["6"]',
    Object.keys(rules.layers ?? {}),
    canonicalFilenames
  );
  const transitSchema = canonicalSchemas.get(routesFilename).schema;
  return {
    ajv,
    rules,
    transitSchema,
    stopSchema: canonicalSchemas.get(stopFilename)?.schema ?? schemaInventory.get(stopSchemaId)?.schema,
    canonicalBundleSchema,
    canonicalSchemas,
    canonicalFilenames,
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

export function validateCanonicalStops(collection, {contractsDirectory, label = stopFilename, ajv, stopSchema} = {}) {
  const defaultModel = ajv && stopSchema ? undefined : pendingModel(contractsDirectory);
  const schema = stopSchema ?? defaultModel.stopSchema;
  const validator = ajv ?? defaultModel.ajv;
  requireSchema(validator, schema.$id, collection, label);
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
      const servedStopOccurrences = variant.stops.filter(stop => typeof stop === 'string').length;
      if (timing.offsets.length !== servedStopOccurrences) {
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
  requireSchema(model.ajv, model.transitSchema.$id, document, 'transit-routes');
  const hasStopReferences = validateTransitSemantics(document, {
    stopIds,
    recordCollections: transitRecordCollections(model.transitSchema)
  });
  if (hasStopReferences && stopIds === undefined) {
    throw new Error('transit-routes: stop IDs are required for stop references');
  }
  return document;
}

function geometryRoleOf(geometry) {
  if (geometry === null) return 'none';
  const geometryType = geometry?.type;
  if (['Polygon', 'MultiPolygon'].includes(geometryType)) return 'area';
  if (['LineString', 'MultiLineString'].includes(geometryType)) return 'line';
  if (geometryType === 'Point') return 'point';
  return undefined;
}

function geometryTypesForFeature(feature, layerRules) {
  const geometryRole = geometryRoleOf(feature.geometry);
  const kindRule = layerRules.geometriesForKinds?.[feature.properties?.kind];
  return geometryRole === undefined ? layerRules.geometries : kindRule?.[geometryRole] ?? layerRules.geometries;
}

function validateSourceGeometry(filename, feature, layerRules, index) {
  const allowedTypes = geometryTypesForFeature(feature, layerRules);
  const problem = canonicalSourceGeometryProblem(feature.geometry, allowedTypes);
  if (problem !== null) throw new Error(`${filename}.features[${index}]: ${problem}`);
}

function validateSourceFeatureProperties(filename, feature, layerRules, index) {
  const actualGeometryRole = geometryRoleOf(feature.geometry);
  for (const [propertyName, propertyRule] of Object.entries(layerRules.properties)) {
    const allowedKinds = propertyRule.allowedForKinds;
    if (feature.properties[propertyName] === undefined) continue;
    if (Array.isArray(allowedKinds) && !allowedKinds.includes(feature.properties.kind)) {
      throw new Error(
        `${filename}.features[${index}].properties.${propertyName}: kind ${feature.properties.kind} does not own this fact`
      );
    }
    const allowedGeometryRole = propertyRule.allowedGeometryRole;
    if (allowedGeometryRole !== undefined && actualGeometryRole !== allowedGeometryRole) {
      const geometryRole = actualGeometryRole ?? 'unknown';
      throw new Error(
        `${filename}.features[${index}].properties.${propertyName}: geometry role ${geometryRole} does not match allowed role ${allowedGeometryRole}`
      );
    }
  }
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

function recordsByEntityId(document) {
  const records = new Map();
  for (const record of fileRecords(document)) {
    const entityId = propertiesOf(record).entityId;
    if (typeof entityId !== 'string') continue;
    const matchingRecords = records.get(entityId) ?? [];
    matchingRecords.push(record);
    records.set(entityId, matchingRecords);
  }
  return records;
}

function validateCanonicalEntityOwners(documents) {
  const ownersByEntityId = new Map();
  for (const [filename, document] of documents) {
    for (const entityId of recordsByEntityId(document).keys()) {
      const ownerFilenames = ownersByEntityId.get(entityId) ?? new Set();
      ownerFilenames.add(filename);
      ownersByEntityId.set(entityId, ownerFilenames);
    }
  }

  for (const [entityId, ownerFilenames] of ownersByEntityId) {
    if (ownerFilenames.size > 1) {
      throw new Error(
        `canonical entityId ${entityId} is owned by multiple files: ${[...ownerFilenames].join(', ')}`
      );
    }
  }
}

// Throws on the first pair sharing a folded name within one settlement or among unscoped streets; road geometry is
// irrelevant, so address-only streets are valid.
function validateStreetIdentity(roads) {
  const streetIdsBySettlement = new Map();
  for (const feature of roads.features) {
    const properties = feature.properties;
    if (properties.kind !== 'street') continue;
    const name = properties.name;
    if (name.trim().length === 0) {
      throw new Error(`blank-street-name: street ${properties.entityId} has no name`);
    }
    const foldedName = normalizeStreetName(name);
    const settlementEntityId = properties.settlementEntityId ?? null;
    let streetIdsByName = streetIdsBySettlement.get(settlementEntityId);
    if (!streetIdsByName) {
      streetIdsByName = new Map();
      streetIdsBySettlement.set(settlementEntityId, streetIdsByName);
    }

    const existingEntityId = streetIdsByName.get(foldedName);
    if (existingEntityId !== undefined) {
      const isScoped = settlementEntityId !== null;
      const errorCode = isScoped ? 'duplicate-scoped-street-name' : 'duplicate-unscoped-street-name';
      const settlementContext = settlementEntityId === null
        ? 'outside every settlement'
        : `in settlement ${settlementEntityId}`;
      throw new Error(
        `${errorCode}: streets ${existingEntityId} and ${properties.entityId} ` +
        `share folded name "${foldedName}" ${settlementContext}`
      );
    }
    streetIdsByName.set(foldedName, properties.entityId);
  }
}

function validateCrossFileReferences(documents, rules) {
  const recordsByFile = new Map(
    [...documents].map(([filename, document]) => [filename, recordsByEntityId(document)])
  );
  for (const [filename, document] of documents) {
    if (!filename.endsWith('.geojson') || filename === stopFilename) continue;
    const layerRules = rules.layers[filename];
    if (layerRules === undefined) {
      throw new Error(`${filename}: no editor layer rules are registered`);
    }
    for (const [index, feature] of document.features.entries()) {
      for (const [propertyName, propertyRule] of Object.entries(layerRules.properties)) {
        if (propertyRule.reference === undefined || feature.properties[propertyName] === undefined) continue;
        if (propertyRule.reference === filename) continue;
        const values = Array.isArray(feature.properties[propertyName])
          ? feature.properties[propertyName]
          : [feature.properties[propertyName]];
        const targetsById = recordsByFile.get(propertyRule.reference) ?? new Map();
        for (const value of values) {
          const matches = targetsById.get(value) ?? [];
          if (matches.length === 0) {
            throw new Error(`${filename}.features[${index}].properties.${propertyName}: reference ${value} does not exist in ${propertyRule.reference}`);
          }
          const matchingKinds = new Set(matches.map(target => propertiesOf(target).kind));
          const matchingGeometryRoles = new Set(matches.map(target => geometryRoleOf(target.geometry)));
          if (matchingKinds.size > 1 || matchingGeometryRoles.size > 1) {
            throw new Error(`${filename}.features[${index}].properties.${propertyName}: reference ${value} is ambiguous in ${propertyRule.reference}`);
          }
          const kindRestrictions = propertyRule.referenceKinds;
          if (kindRestrictions !== undefined) {
            for (const target of matches) {
              const geometryRole = geometryRoleOf(target.geometry);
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

function requireCanonicalDocumentSet(documents, canonicalFilenames) {
  if (!(documents instanceof Map)) throw new Error('Canonical documents must be supplied as a Map');
  const missing = canonicalFilenames.filter(filename => !documents.has(filename));
  if (missing.length > 0) {
    throw new Error(`canonical bundle is missing canonical document ${missing[0]}`);
  }
  // shortcut: allow the legacy stops file; remove when Data pins the bus-stop release (#887).
  const unexpected = [...documents.keys()].filter(
    filename => !canonicalFilenames.includes(filename) && filename !== stopFilename
  );
  if (unexpected.length > 0) {
    throw new Error(`canonical bundle has unexpected document ${unexpected[0]}`);
  }
}

function validateCanonicalDocument(filename, document, model) {
  const schema = model.canonicalSchemas.get(filename);
  if (schema === undefined) throw new Error(`${filename}: no schema is registered in canonical v6`);
  checkSplitEntities(document.features, filename);
  const layerRules = model.rules.layers[filename];
  for (const [index, feature] of document.features.entries()) {
    validateSourceFeatureProperties(filename, feature, layerRules, index);
    validateSourceGeometry(filename, feature, layerRules, index);
  }
}

function canonicalGeometryFailure(error, pythonExecutable) {
  const output = error.stdout?.toString().trim();
  if (output) {
    try {
      const response = JSON.parse(output);
      if (typeof response.error?.message === 'string') {
        return new Error(`canonical geometry batch failed: ${response.error.message}`, {cause: error});
      }
    } catch {
      // Include the process diagnostic below when stdout is not structured JSON.
    }
  }
  const diagnostic = error.stderr?.toString().trim() || error.message;
  return new Error(
    `canonical geometry batch could not run with ${pythonExecutable}: ${diagnostic}. `
    + 'Set PYTHON to an interpreter with the dependencies in data/tools/requirements.txt.',
    {cause: error}
  );
}

function validateCanonicalGeometryBatch(documents) {
  const geometryCollections = Object.fromEntries(
    [...documents].filter(([filename]) => filename.endsWith('.geojson'))
  );
  const pythonExecutable = process.env.PYTHON || 'python3';
  let output;
  try {
    output = execFileSync(pythonExecutable, [canonicalGeometryScript, '--batch'], {
      input: JSON.stringify(geometryCollections),
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024
    });
  } catch (error) {
    throw canonicalGeometryFailure(error, pythonExecutable);
  }

  let response;
  try {
    response = JSON.parse(output);
  } catch (error) {
    throw new Error(`canonical geometry batch returned invalid JSON: ${error.message}`, {cause: error});
  }
  if (!Array.isArray(response.violations)) {
    throw new Error('canonical geometry batch returned no structured violations array');
  }
  if (response.violations.length === 0) return;

  const findings = response.violations.slice(0, 20).map(({file, entityId, code, message}) => {
    const record = entityId ? `${file} (${entityId})` : file;
    return `${record}: ${code}: ${message}`;
  });
  const remainingCount = response.violations.length - findings.length;
  if (remainingCount > 0) findings.push(`${remainingCount} more geometry finding(s)`);
  throw new Error(`canonical geometry validation failed: ${findings.join('; ')}`);
}

function validateCanonicalDocumentsWithModel(documents, model) {
  requireCanonicalDocumentSet(documents, model.canonicalFilenames);
  const canonicalDocuments = new Map(
    model.canonicalFilenames.map(filename => [filename, documents.get(filename)])
  );
  requireSchema(
    model.ajv,
    model.canonicalBundleSchema.$id,
    Object.fromEntries(canonicalDocuments),
    'canonical bundle v6'
  );

  let stopIds;
  for (const [filename, document] of documents) {
    if (!filename.endsWith('.geojson')) continue;
    if (filename === stopFilename) {
      // shortcut: reads the stops file of contracts ≤ 0.6.0; remove when Data pins the bus-stop release (#887).
      stopIds = validateCanonicalStops(document, {
        label: filename,
        ajv: model.ajv,
        stopSchema: model.stopSchema
      });
      const layerRules = model.rules.layers[filename];
      if (layerRules !== undefined) {
        for (const [index, feature] of document.features.entries()) {
          validateSourceFeatureProperties(filename, feature, layerRules, index);
          validateSourceGeometry(filename, feature, layerRules, index);
        }
      }
      continue;
    }
    validateCanonicalDocument(filename, document, model);
  }

  if (stopIds === undefined) {
    stopIds = new Set();
    for (const feature of documents.get(placesFilename).features) {
      if (feature.properties.highway === 'bus_stop') stopIds.add(feature.properties.entityId);
    }
  }

  validateCanonicalEntityOwners(documents);
  validateStreetIdentity(documents.get('roads.geojson'));
  validateCanonicalGeometryBatch(documents);
  const routes = documents.get(routesFilename);
  validateTransitDocument(routes, {stopIds, ajv: model.ajv, transitSchema: model.transitSchema});
  validateCrossFileReferences(documents, model.rules);
  return {stops: stopIds.size};
}

export function validateCanonicalDocuments(documents, {contractsDirectory} = {}) {
  return validateCanonicalDocumentsWithModel(documents, pendingModel(contractsDirectory));
}

export function validateCanonicalMapCatalog(catalog, {contractsDirectory} = {}) {
  if (!contractsDirectory) {
    throw new Error('validateCanonicalMapCatalog: contractsDirectory is required');
  }
  const catalogSchemaPath = path.join(contractsDirectory, mapCatalogSchemaFilename);
  if (!fs.existsSync(catalogSchemaPath)) {
    throw new Error(`${mapCatalogSchemaFilename} is required to validate canonical app output`);
  }
  const catalogSchema = readContract(contractsDirectory, mapCatalogSchemaFilename);
  if (catalogSchema.$id !== mapCatalogSchemaId) {
    throw new Error(`${mapCatalogSchemaFilename} must declare schema ID ${mapCatalogSchemaId}`);
  }

  const model = pendingModel(contractsDirectory);
  requireSchema(model.ajv, mapCatalogSchemaId, catalog, 'map-catalog.json');
  return catalog;
}

// A staged bundle may add only its optional correction ledger to the complete canonical file set.
export function validatePendingBundle(
  directory,
  {contractsDirectory, documents = new Map(), allowAdditionalFiles = false} = {}
) {
  const model = pendingModel(contractsDirectory);
  const {ajv, rules} = model;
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
      if (allowAdditionalFiles) continue;
      throw new Error(`${filename}: not part of the pending v6 model`);
    }
    const document = parseJSONFile(directory, filename, documents);
    if (!isObject(document)) throw new Error(`${filename}: expected a JSON object`);
    parsedDocuments.set(filename, document);
  }

  return validateCanonicalDocumentsWithModel(parsedDocuments, model);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const contractsDirectory = contractsDirectoryFrom(argv, 'check-pending-data.mjs');
  const directory = argv.find((argument, index) => !argument.startsWith('--') && argv[index - 1] !== '--contracts-directory');
  if (!directory) throw new Error('Usage: check-pending-data.mjs <pending-directory> --contracts-directory <directory>');
  const {stops} = validatePendingBundle(directory, {contractsDirectory});
  console.log(`Validated the selected canonical bundle and normalized transit with ${stops} bus stops.`);
}
