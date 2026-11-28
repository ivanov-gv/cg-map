// Shared rules and small helpers for the version-5 roads seeder. Every value here either comes from a stored source or
// names a contract rule; none supplies a missing fact.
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

// These are the contract statements that decide a seeded street's identity. The report quotes them verbatim when that
// identity cannot be used, instead of replacing it with a local ID.
export const streetIdentityContractLines = [
  'packages/contracts/README.md:83-85: addr:streetEntityId ... It names the group\'s lowest way ID, and addr:streetEntityIds lists every way in that group;',
  'packages/contracts/README.md:223: A new structure is seeded once and keeps the identity of the object it came from.',
  'packages/contracts/README.md:227-229: Multipart features are the only case where one entityId appears more than once in a file ... Two objects never share an identity, and a separate object never uses entityPart;',
  'packages/contracts/README.md:195: A road\'s streetEntityId names a street in this file; a road split copies it to both parts and never stores a street name itself.'
];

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

// A derived junction has no published OSM node version. A content version records exactly the stored facts used,
// without claiming a version the reviewed sources do not hold ([ADR 0010](../../../docs/decisions/0010-versioned-source-entity-identity.md)).
export function contentVersion(record) {
  const bytes = JSON.stringify(sortedKeys(record));
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

// OSM numbers are compared as BigInt. Number() would round IDs above Number.MAX_SAFE_INTEGER, which the identity
// contract accepts ([entity-identity.schema.json](../../../packages/contracts/entity-identity.schema.json)).
export function roadNumber(entityId) {
  const match = /^way\/(\d+)$/.exec(entityId ?? '');
  return match === null ? undefined : BigInt(match[1]);
}

export function compareRoadIds(first, second) {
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

export function foldStreetName(name) {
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
