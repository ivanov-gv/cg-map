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

export const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
export const fingerprint = value => sha256(JSON.stringify(value));

export function pendingSourcesDirectory(pendingRoot) {
  return path.dirname(stagedSourcePath(pendingRoot, 'placeholder.json'));
}

export function createPendingBundle(testContext, sources) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-map-pending-bundle-'));
  testContext.after(() => fs.rmSync(root, {recursive: true, force: true}));
  fs.mkdirSync(pendingSourcesDirectory(root), {recursive: true});
  for (const [filename, content] of Object.entries(sources)) {
    fs.writeFileSync(stagedSourcePath(root, filename), JSON.stringify(content, null, 2) + '\n');
  }
  return root;
}

export function readPendingSource(pendingRoot, filename) {
  return JSON.parse(fs.readFileSync(stagedSourcePath(pendingRoot, filename), 'utf8'));
}

export function snapshotSourceBytes(pendingRoot) {
  const directory = pendingSourcesDirectory(pendingRoot);
  return Object.fromEntries(
    fs.readdirSync(directory).sort().map(filename => [filename, fs.readFileSync(path.join(directory, filename))])
  );
}

export function baseHash(pendingRoot, filename) {
  return sha256(fs.readFileSync(stagedSourcePath(pendingRoot, filename)));
}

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

export function emptyCanonicalCollection() {
  return {type: 'FeatureCollection', entitySchemaVersion: 2, features: []};
}

// The canonical v6 filenames (13 files) - used by street-identity tests
export const canonicalFilenamesV6 = [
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
  'transit-routes.json',
  'transport-stops.geojson'
];

// The 11 base canonical filenames (excludes surface, transit-routes, transport-stops) - used by reviewed-data-updates tests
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

export {validatePendingBundle, applyPendingChangeset, replayPendingCorrections};
export {contractsDirectory, readContractJSON};
export {dataToolURL, stagedSourcePath};