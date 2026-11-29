// Shared rules and small helpers for the version-5 roads seeder. Every value here either comes from a stored source or
// names a contract rule; none supplies a missing fact.
import {Buffer} from 'node:buffer';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const identityFields = new Set(['entityId', 'entityVersion', 'entityPart']);
export const forbiddenFields = ['startLevel', 'endLevel', 'inGreenArea'];
export const junctionFacts = ['level', 'crossing', 'traffic_signals', 'junctionKind'];
export const junctionOnlyFields = ['level', 'crossing', 'traffic_signals', 'junctionKind'];
export const restrictionOnlyFields = ['restriction', 'from', 'to', 'viaNodes', 'viaWays'];
export const recordKinds = new Set(['street', 'junction', 'restriction']);
export const linkFields = ['streetEntityId', 'startNode', 'endNode', 'from', 'to'];

export function requireFact(condition, message) {
  if (!condition) throw new Error(message);
}

export function readJson(directory, filename) {
  return JSON.parse(fs.readFileSync(path.join(directory, filename), 'utf8'));
}

export function samePosition(first, second) {
  return JSON.stringify(first) === JSON.stringify(second);
}

export function sortedKeys(value) {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortedKeys(value[key])]));
  }
  return value;
}

// A computed object such as a junction or street has no published OSM version. A content version records exactly the
// stored facts used, without claiming a version the reviewed sources do not hold
// ([ADR 0010](../../../docs/decisions/0010-versioned-source-entity-identity.md)).
export function contentVersion(record) {
  const bytes = JSON.stringify(sortedKeys(record));
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

// Entity IDs that name OSM ways are compared as BigInt. Number() would round IDs above Number.MAX_SAFE_INTEGER,
// which the identity contract accepts ([entity-identity.schema.json](../../../packages/contracts/entity-identity.schema.json)).
export function roadNumber(entityId) {
  const match = /^way\/(\d+)$/.exec(entityId ?? '');
  return match === null ? undefined : BigInt(match[1]);
}

// A seeded street is a new object with no upstream identity, so it takes a local UUID. The namespace is fixed and
// project-specific: UUID v5 over the lowest way entity ID makes a re-seed reproduce the same identity and keeps it
// separate from the random local IDs the Editor creates.
const streetNamespaceUuid = 'd5f3a1c2-7b4e-4f6a-9c8d-0e1b2a3c4d5e';
const streetNamespaceBytes = Buffer.from(streetNamespaceUuid.replaceAll('-', ''), 'hex');

export function localStreetEntityId(lowestWayId) {
  const digest = createHash('sha1').update(streetNamespaceBytes).update(lowestWayId).digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `local:${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function compareEntityIds(first, second) {
  const firstNumber = roadNumber(first);
  const secondNumber = roadNumber(second);
  if (firstNumber !== undefined && secondNumber !== undefined) {
    if (firstNumber < secondNumber) return -1;
    if (firstNumber > secondNumber) return 1;
    return 0;
  }
  return String(first).localeCompare(String(second));
}

// The level along a road is its layer tag, default 0; a bridge without one is +1 and a tunnel is -1.
export function roadLevel(properties) {
  if (properties.layer !== undefined) return Number(properties.layer);
  if (properties.bridge !== undefined && properties.bridge !== false && properties.bridge !== 'no') return 1;
  if (properties.tunnel !== undefined && properties.tunnel !== false && properties.tunnel !== 'no') return -1;
  return 0;
}

// Names are folded for matching only: whitespace and case never change a stored value.
export function foldName(name) {
  return name.trim().split(/\s+/u).join(' ').toLowerCase();
}

// A stored value the version-5 contract cannot name is omitted, never guessed at or rewritten to a nearby value.
export function allowedCopiedValue(value, definition) {
  if (definition.enum && !definition.enum.includes(value)) return false;
  if (definition.maxLength && (typeof value !== 'string' || value.length > definition.maxLength)) return false;
  if (definition.type === 'integer' && !Number.isInteger(value)) return false;
  if (definition.type === 'identifiers') {
    return Array.isArray(value) && value.every(item => new RegExp(definition.pattern).test(item));
  }
  return !definition.pattern || new RegExp(definition.pattern).test(value);
}

export function sourceFacts(feature) {
  return Object.fromEntries(
    Object.entries(feature.properties).filter(([field]) => field !== 'entityId')
  );
}

export function formatFacts(facts) {
  return JSON.stringify(sortedKeys(facts));
}
