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

// 11 base canonical filenames (the core geography set without transit/surface).
// reviewed-data-updates tests use this set; they add surface, transit-routes, transport-stops separately.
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

// Full v6 canonical set = base + surface + transit-routes + transport-stops (13 files).
// street-identity tests use this set directly.
export const canonicalFilenamesV6 = [
  ...baseCanonicalFilenames,
  'surface.geojson',
  'transit-routes.json',
  'transport-stops.geojson'
];

export {validatePendingBundle, applyPendingChangeset, replayPendingCorrections};
export {contractsDirectory, readContractJSON};
export {dataToolURL, stagedSourcePath};