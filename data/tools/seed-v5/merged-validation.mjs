// Version-5 structural validation for the merged seeders. The field rules come from bundleRules["5"]; the links and
// uniqueness checks name the within-file rules the contract requires for these four layers.
import {readContract} from '../contracts.mjs';
import {validateSourceEntities} from '../entity-identity.mjs';
import {identityFields, requireFact} from './roads-shared.mjs';

const isPosition = value =>
  Array.isArray(value) && value.length === 2 && value.every(coordinate => Number.isFinite(coordinate)) &&
  Math.abs(value[0]) <= 180 && Math.abs(value[1]) <= 90;

function validateValue(value, definition, label, field) {
  const problem = reason => `${label}: invalid ${field}: ${reason}`;
  if (definition.enum && !definition.enum.includes(value)) throw new Error(problem('unsupported value'));
  if (definition.forbiddenValues?.includes(value)) throw new Error(problem('forbidden value'));
  if (definition.ignoredCharactersPattern) {
    const stripped = String(value).replace(new RegExp(definition.ignoredCharactersPattern, 'gu'), '');
    if (definition.forbiddenValues?.includes(stripped)) throw new Error(problem('forbidden value'));
  }
  if (definition.maxLength && (typeof value !== 'string' || value.length > definition.maxLength)) {
    throw new Error(problem('wrong length or type'));
  }
  if (definition.type === 'integer' && !Number.isInteger(value)) throw new Error(problem('not an integer'));
  if (definition.type === 'number' && !Number.isFinite(value)) throw new Error(problem('not a number'));
  if (definition.type === 'position' && !isPosition(value)) throw new Error(problem('not a WGS84 position'));
  if (definition.type === 'positions' &&
    (!Array.isArray(value) || value.length < 2 || !value.every(isPosition))) {
    throw new Error(problem('not a WGS84 line'));
  }
  if (definition.minimum !== undefined && value < definition.minimum) throw new Error(problem('below minimum'));
  if (definition.maximum !== undefined && value > definition.maximum) throw new Error(problem('above maximum'));
  if (definition.exclusiveMaximum !== undefined && value >= definition.exclusiveMaximum) {
    throw new Error(problem('at or above maximum'));
  }
  if (definition.multipleOf !== undefined && value % definition.multipleOf !== 0) {
    throw new Error(problem('not a multiple'));
  }
}

function hasAnyField(properties, fields) {
  return fields.some(field => properties[field] !== undefined);
}

function validatePresence(properties, field, definition, label) {
  const {kind} = properties;
  const isRequired = definition.required === true || definition.requiredForKinds?.includes(kind) === true;
  if (isRequired && properties[field] === undefined) throw new Error(`${label}: missing ${field}`);
  if (definition.requiredWithAny?.some(other => properties[other] !== undefined) && properties[field] === undefined) {
    throw new Error(`${label}: ${field} is required with ${definition.requiredWithAny.join(', ')}`);
  }
  const kindRule = definition.requiredWithAnyForKinds;
  if (kindRule?.kinds.includes(kind) && hasAnyField(properties, kindRule.any) && properties[field] === undefined) {
    throw new Error(`${label}: ${field} is required with a stated ${kindRule.any.join(', ')}`);
  }
}

function validateAllowedKind(properties, field, definition, label) {
  const {kind} = properties;
  if (definition.allowedForKinds && !definition.allowedForKinds.includes(kind)) {
    throw new Error(`${label}: ${field} belongs to another kind`);
  }
}

function validateProperties(properties, label, filename, rules, preservedFields) {
  const allowed = new Set([...Object.keys(rules.properties), ...identityFields, ...preservedFields]);
  for (const field of Object.keys(properties)) {
    requireFact(allowed.has(field), `${label}: ${field} is not a version-5 ${filename} field`);
  }
  for (const [field, definition] of Object.entries(rules.properties)) {
    const value = properties[field];
    if (value === undefined) {
      validatePresence(properties, field, definition, label);
      continue;
    }
    validatePresence(properties, field, definition, label);
    validateAllowedKind(properties, field, definition, label);
    validateValue(value, definition, label, field);
    if (definition.type === 'identifiers') {
      for (const identifier of value) {
        requireFact(typeof identifier === 'string' && new RegExp(definition.pattern).test(identifier),
          `${label}: invalid ${field}`);
      }
    } else if (definition.pattern) {
      requireFact(new RegExp(definition.pattern).test(value), `${label}: invalid ${field}`);
    }
  }
}

function linkValues(value, definition) {
  if (value === undefined) return [];
  return definition.type === 'identifiers' ? value : [value];
}

function validateLinks(properties, label, rules, allIds, linkTargets) {
  for (const [field, definition] of Object.entries(rules.properties)) {
    if (!definition.reference) continue;
    const targets = definition.reference === linkTargets.filename
      ? allIds
      : linkTargets.files?.[definition.reference] ?? linkTargets[definition.reference];
    requireFact(targets, `${label}: no target identities supplied for ${definition.reference}`);
    for (const value of linkValues(properties[field], definition)) {
      requireFact(targets.has(value), `${label}: unresolved ${field} ${value}`);
    }
  }
}

function validateUniqueFields(entries, fields) {
  for (const field of fields) {
    const seen = new Map();
    for (const {feature} of entries) {
      const value = feature.properties[field];
      if (value === undefined) continue;
      requireFact(!seen.has(value), `version-5 feature ${feature.properties.entityId}: duplicate ${field} ${value}`);
      seen.set(value, true);
    }
  }
}

// Validate one pending layer: identity, geometry, every field rule, links and any layer-specific checks.
export function validateV5Layer(collection, filename, contractsDirectory, options = {}) {
  requireFact(contractsDirectory, `A contracts directory is required to validate ${filename}`);
  const rules = readContract(contractsDirectory, 'editor-layers.json').bundleRules['5'].layers[filename];
  requireFact(rules, `${filename} has no version-5 rules`);
  requireFact(collection?.entitySchemaVersion === 1, `${filename}: missing entitySchemaVersion`);
  validateSourceEntities(collection, {label: `version-5 ${filename}`, contractsDirectory});

  const allIds = new Set(collection.features.map(feature => feature.properties.entityId));
  const preservedFields = options.preservedFields ?? [];
  const entries = collection.features.map((feature, index) => {
    const label = `version-5 ${filename} feature ${index}`;
    requireFact(feature?.type === 'Feature', `${label}: invalid feature`);
    requireFact(feature.id === undefined, `${label}: Feature.id copies entityId`);
    requireFact(rules.geometries.includes(feature.geometry?.type ?? 'None'),
      `${label}: geometry type violates layer contract`);
    validateProperties(feature.properties, label, filename, rules, preservedFields);
    validateLinks(feature.properties, label, rules, allIds, {...options.linkTargets, filename});
    const entry = {feature, index, label};
    options.checkFeature?.(entry, {allIds, rules});
    return entry;
  });
  validateUniqueFields(entries, options.uniqueFields ?? []);
  options.checkCollection?.(entries, {allIds, rules});
  return {
    status: 'passed',
    checkedFeatures: entries.length,
    rules: `editor-layers.json bundleRules.5 ${filename}`,
  };
}
