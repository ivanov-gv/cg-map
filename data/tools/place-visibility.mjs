import crypto from 'node:crypto';
import {serializeSourceCollection} from './source-json.mjs';
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const nonblank = value => typeof value === 'string' && value.trim().length > 0;

function withoutLevel(properties) {
  const copy = {...properties};
  delete copy.visibilityLevel;
  return copy;
}

export function validatePolicy(policy, config, places) {
  const levels = new Set(config.levels.map(entry => entry.level));
  const level = (value, label) => { if (!levels.has(value)) throw new Error(`${label}: unsupported level ${value}`); };
  if (policy?.version !== 1) throw new Error('Visibility policy: unsupported version');
  level(policy.fallbackLevel, 'fallbackLevel');
  if (policy.fallbackLevel === 1) throw new Error('fallbackLevel: level 1 needs an individually reviewed override');
  for (const [kind, value] of Object.entries(policy.kinds ?? {})) {
    level(value, `kind ${kind}`);
    if (value === 1) throw new Error(`kind ${kind}: level 1 needs an individually reviewed override, not a kind rule`);
  }
  for (const [category, value] of Object.entries(policy.categories ?? {})) {
    level(value, `category ${category}`);
    if (value === 1) throw new Error(`category ${category}: level 1 needs an individually reviewed override, not a category rule`);
  }
  if (!Array.isArray(policy.overrides)) throw new Error('Visibility policy: overrides must be an array');
  const byId = new Map(places.map(feature => [feature.properties.id, feature])), seen = new Set();
  for (const override of policy.overrides) {
    const label = `Override ${override?.id}`;
    // A place added in the editor is absent between a fresh extract and the replay of its correction.
    const isAwaitingReplay = override?.id?.startsWith?.('local:') && !byId.has(override.id);
    if (isAwaitingReplay) continue;
    if (!byId.has(override?.id)) throw new Error(`${label}: unknown place id`);
    if (seen.has(override.id)) throw new Error(`${label}: duplicate place id`);
    seen.add(override.id);
    level(override.level, label);
    if (!nonblank(override.reason)) throw new Error(`${label}: missing reason`);
    const {basis, reviewedBy, reviewedAt} = override.provenance ?? {};
    if (!['editorial', 'commercial'].includes(basis) || !nonblank(reviewedBy) || !Number.isFinite(Date.parse(reviewedAt))) throw new Error(`${label}: incomplete provenance`);
    if (typeof override.active !== 'boolean') throw new Error(`${label}: active must be explicit`);
    if (basis === 'commercial' && override.active) throw new Error(`${label}: commercial placements are not active in this release`);
    if (override.level === 1 && (basis !== 'editorial' || byId.get(override.id).properties.category !== 'sights')) throw new Error(`${label}: level 1 is reserved for editorially reviewed landmarks`);
  }
}

// Precedence: active ID override, kind rule, category default, then fallback (unknown or missing kind/category).
export function resolveLevel(properties, policy, overrides = new Map()) {
  if (overrides.has(properties.id)) return overrides.get(properties.id);
  if (typeof properties.kind !== 'string' || !properties.kind) return policy.fallbackLevel;
  if (Object.hasOwn(policy.kinds, properties.kind)) return policy.kinds[properties.kind];
  return Object.hasOwn(policy.categories, properties.category) ? policy.categories[properties.category] : policy.fallbackLevel;
}

export function applyVisibility(collection, policy, config) {
  validatePolicy(policy, config, collection.features);
  const overrides = new Map(policy.overrides.filter(override => override.active).map(override => [override.id, override.level]));
  return {...collection, features: collection.features.map(feature => {
    const properties = withoutLevel(feature.properties);
    return {...feature, properties: {...properties, visibilityLevel: resolveLevel(properties, policy, overrides)}};
  })};
}

export function withoutVisibility(collection) {
  return {...collection, features: collection.features.map(feature => ({...feature, properties: withoutLevel(feature.properties)}))};
}

export const serializePlaces = collection => serializeSourceCollection(collection);
export const placeFactsHash = collection => sha256(serializePlaces(withoutVisibility(collection)));

export function placesProvenance(bytes, collection, policyBytes, configBytes) {
  return {places_bytes: Buffer.byteLength(bytes), places_sha256: sha256(bytes), places_facts_sha256: placeFactsHash(collection), place_visibility_policy_sha256: sha256(policyBytes), place_visibility_config_sha256: sha256(configBytes)};
}
