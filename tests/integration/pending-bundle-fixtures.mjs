// Shared fixtures for pending-bundle integration tests.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import {dataToolURL, stagedSourcePath} from '../data-root.mjs';
import {contractsDirectory, readContractJSON} from '../contracts-root.mjs';

const {applyPendingChangeset} = await import(dataToolURL('pending-bundle.mjs'));
const {replayPendingCorrections} = await import(dataToolURL('replay-pending-corrections.mjs'));
const {validatePendingBundle} = await import(dataToolURL('validate-pending-data.mjs'));

// Common AJV instance and changeset validator for createChangeset
const ajv = new Ajv2020({strict: false, formats: {'date-time': /^\d{4}-\d{2}-\d{2}T/}});
ajv.addSchema(readContractJSON('entity-lineage.schema.json'));
const validateChangesetV3 = ajv.compile(readContractJSON('editor-changeset-v3.schema.json'));

/** SHA-256 hex digest of bytes. */
export const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
/** SHA-256 hex digest of JSON-stringified value. */
export const fingerprint = value => sha256(JSON.stringify(value));

/** Returns the pending sources directory for a temp pending root. */
export function pendingSourcesDirectory(pendingRoot) {
  return path.dirname(stagedSourcePath(pendingRoot, 'placeholder.json'));
}

/** Creates a temp pending bundle with the given sources; registers cleanup. Returns the root path. */
export function createPendingBundle(testContext, sources) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-map-pending-bundle-'));
  testContext.after(() => fs.rmSync(root, {recursive: true, force: true}));
  fs.mkdirSync(pendingSourcesDirectory(root), {recursive: true});
  for (const [filename, content] of Object.entries(sources)) {
    fs.writeFileSync(stagedSourcePath(root, filename), JSON.stringify(content, null, 2) + '\n');
  }
  return root;
}

/** Reads and parses a staged source file from a pending root. */
export function readPendingSource(pendingRoot, filename) {
  return JSON.parse(fs.readFileSync(stagedSourcePath(pendingRoot, filename), 'utf8'));
}

/** Returns a map of filename -> raw bytes for all staged sources (sorted keys). */
export function snapshotSourceBytes(pendingRoot) {
  const directory = pendingSourcesDirectory(pendingRoot);
  return Object.fromEntries(
    fs.readdirSync(directory).sort().map(filename => [filename, fs.readFileSync(path.join(directory, filename))])
  );
}

/** SHA-256 of a staged source file's current bytes. */
export function baseHash(pendingRoot, filename) {
  return sha256(fs.readFileSync(stagedSourcePath(pendingRoot, filename)));
}

/** Builds a valid v3 changeset with computed base hashes and schema validation. */
export function createChangeset(options) {
  const bases = {};
  const baseHashes = options.baseHashes ?? {};
  for (const filename of new Set(options.operations.map(operation => operation.filename))) {
    bases[filename] = baseHashes[filename] ?? baseHash(options.pendingRoot, filename);
  }
  const changeset = {
    version: 3,
    id: options.id ?? 'test-changeset',
    createdAt: options.createdAt ?? '2026-12-03T00:00:00Z',
    author: options.author ?? 'Test Author',
    reason: options.reason ?? 'Test reason',
    bases,
    operations: options.operations,
    fieldItems: options.fieldItems ?? []
  };
  assert.equal(validateChangesetV3(changeset), true, JSON.stringify(validateChangesetV3.errors));
  return changeset;
}

/** Empty v2 FeatureCollection with no features. */
export function emptyCanonicalCollection() {
  return {type: 'FeatureCollection', entitySchemaVersion: 2, features: []};
}

// 10 base canonical filenames (the core geography set without transit/surface).
export const baseCanonicalFilenames = [
  'administrative.geojson',
  'bridges.geojson',
  'buildings.geojson',
  'canyon-rims.geojson',
  'green-areas.geojson',
  'places.geojson',
  'railways.geojson',
  'relief.geojson',
  'roads.geojson',
  'settlements.geojson'
];

// Full v6 canonical set = base + surface + transit-routes (12 files).
export const canonicalFilenamesV6 = [
  ...baseCanonicalFilenames,
  'surface.geojson',
  'transit-routes.json'
];

/** Builds a valid full canonical bundle; callers replace only the documents their scenario exercises. */
export function buildPendingSources({placesCollection, transitDocument} = {}) {
  const sources = Object.fromEntries(
    canonicalFilenamesV6.map(filename => [filename, emptyCanonicalCollection()])
  );
  sources['surface.geojson'] = {
    ...emptyCanonicalCollection(),
    coverageExtent: [19.26, 42.44, 19.27, 42.45],
    features: [{
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [[
          [19.26, 42.44],
          [19.27, 42.44],
          [19.27, 42.45],
          [19.26, 42.45],
          [19.26, 42.44]
        ]]
      },
      properties: {
        entityId: 'local:66666666-6666-4666-8666-666666666666',
        entityVersion: `sha256:${sha256('surface-fixture')}`,
        sourceMemberships: [],
        kind: 'land'
      }
    }]
  };
  const defaultBusStopPlaceId = 'epodgorica:17';
  sources['places.geojson'] = placesCollection ?? {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    features: [{
      type: 'Feature',
      geometry: {type: 'Point', coordinates: [19.26, 42.44]},
      properties: {
        entityId: defaultBusStopPlaceId,
        entityVersion: `sha256:${sha256('test-stop')}`,
        sourceMemberships: [{sourceEntityId: defaultBusStopPlaceId, sourceEntityVersion: `sha256:${sha256('test-stop')}`}],
        kind: 'place',
        highway: 'bus_stop',
        name: 'Test Stop',
        'name:en': 'Test Stop'
      }
    }]
  };
  sources['transit-routes.json'] = transitDocument ?? buildTransitDocument([defaultBusStopPlaceId]);
  return sources;
}

/** Builds a valid transit document for one or two stop identities, with scenario-specific overrides. */
export function buildTransitDocument(busStopPlaceIds, overrides = {}) {
  const lineId = overrides.lineEntityId ?? 'local:11111111-1111-4111-8111-111111111111';
  const directionId = overrides.directionEntityId ?? 'relation/100';
  const variantId = overrides.variantEntityId ?? 'local:22222222-2222-4222-8222-222222222222';
  const timingId = overrides.timingEntityId ?? 'local:33333333-3333-4333-8333-333333333333';
  const stops = busStopPlaceIds.length === 1
    ? [busStopPlaceIds[0], busStopPlaceIds[0]]
    : [busStopPlaceIds[0], busStopPlaceIds[1], busStopPlaceIds[0]];
  return {
    version: 2,
    retrievedAt: '2026-12-03T00:00:00Z',
    source: 'ePodgorica',
    lines: [{
      entityId: lineId,
      entityVersion: `sha256:${'b'.repeat(64)}`,
      sourceMemberships: overrides.lineSourceMemberships ?? [],
      number: '6',
      name: 'Line 6',
      network: 'bus',
      colour: '#123456',
      ...overrides.line
    }],
    directions: [{
      entityId: directionId,
      entityVersion: 12,
      sourceMemberships: overrides.directionSourceMemberships ?? [{sourceEntityId: directionId, sourceEntityVersion: 12}],
      lineEntityId: lineId,
      headsign: 'Centre',
      ...overrides.direction
    }],
    variants: [{
      entityId: variantId,
      entityVersion: `sha256:${'c'.repeat(64)}`,
      sourceMemberships: [],
      directionEntityId: directionId,
      stops,
      ...overrides.variant
    }],
    timingProfiles: [{
      entityId: timingId,
      entityVersion: `sha256:${'d'.repeat(64)}`,
      sourceMemberships: [],
      variantEntityId: variantId,
      offsets: stops.map((_, index) => index * 120),
      provenance: {source: 'ePodgorica', sampleTrip: 'sample-6-AB'},
      ...overrides.timingProfile
    }]
  };
}

export {validatePendingBundle, applyPendingChangeset, replayPendingCorrections};
export {contractsDirectory, readContractJSON};
export {dataToolURL, stagedSourcePath};
