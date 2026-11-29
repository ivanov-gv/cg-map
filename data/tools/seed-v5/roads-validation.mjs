// Checks the pending version-5 roads rules from the shared contract and the within-file checks the contract names. A
// link names one entityId and selects every feature carrying it, so every part of a split road satisfies that link.
import {readContract} from '../contracts.mjs';
import {validateSourceEntities} from '../entity-identity.mjs';
import {
  forbiddenFields,
  identityFields,
  junctionFacts,
  junctionOnlyFields,
  linkFields,
  recordKinds,
  requireFact,
  restrictionOnlyFields,
  samePosition
} from './roads-shared.mjs';

const isKind = (entry, kind) => entry?.feature?.properties.kind === kind;
const isRoadLine = entry =>
  entry?.feature?.geometry?.type === 'LineString' && !recordKinds.has(entry.feature.properties.kind);
const listOf = value => (Array.isArray(value) ? value : value === undefined ? [] : [value]);
const entriesOf = (byId, entityId) => byId.get(entityId) ?? [];
const hasKind = (byId, entityId, kind) => entriesOf(byId, entityId).some(entry => isKind(entry, kind));
const areRoadLines = entries => entries.length > 0 && entries.every(isRoadLine);

function propertyProblem(properties, geometry, rules) {
  const forbidden = forbiddenFields.find(field => properties[field] !== undefined);
  if (forbidden) return `${forbidden} is not a stored version-5 fact`;
  const {kind} = properties;
  if (!kind || !rules.kind.enum.includes(kind)) return 'missing or unsupported kind';
  if (kind === 'street' && !properties.name) return 'a street needs a name';
  if (kind !== 'street' && (properties.name !== undefined || properties['name:en'] !== undefined)) {
    return 'only a street stores a name';
  }
  for (const field of junctionOnlyFields) {
    if (kind !== 'junction' && properties[field] !== undefined) return `${field} belongs to a junction`;
  }
  for (const field of restrictionOnlyFields) {
    if (kind !== 'restriction' && properties[field] !== undefined) return `${field} belongs to a turn rule`;
  }
  if (kind === 'street' && geometry !== null) return 'a street has no geometry';
  if (kind === 'junction' && geometry?.type !== 'Point') return 'a junction needs a Point';
  if (kind === 'restriction' && geometry?.type !== 'Point') return 'a turn rule needs a Point';
  if (!recordKinds.has(kind) && geometry?.type !== 'LineString') return 'a road needs a line';
  return null;
}

function validatePropertyRules(properties, label, rules) {
  const allowed = new Set([...Object.keys(rules.properties), ...identityFields]);
  for (const field of Object.keys(properties)) {
    if (!allowed.has(field)) throw new Error(`${label}: ${field} is not a version-5 roads field`);
  }
  for (const [field, definition] of Object.entries(rules.properties)) {
    const value = properties[field];
    if (value === undefined) {
      if (definition.required || definition.requiredForKinds?.includes(properties.kind)) {
        throw new Error(`${label}: missing ${field}`);
      }
      continue;
    }
    if (definition.allowedForKinds && !definition.allowedForKinds.includes(properties.kind)) {
      throw new Error(`${label}: ${field} belongs to another kind`);
    }
    if (definition.enum && !definition.enum.includes(value)) throw new Error(`${label}: invalid ${field}`);
    if (definition.maxLength && (typeof value !== 'string' || value.length > definition.maxLength)) {
      throw new Error(`${label}: invalid ${field}`);
    }
    if (definition.type === 'integer' && !Number.isInteger(value)) throw new Error(`${label}: invalid ${field}`);
    if (definition.type === 'identifiers') {
      if (!Array.isArray(value) || value.some(item => !new RegExp(definition.pattern).test(item))) {
        throw new Error(`${label}: invalid ${field}`);
      }
    } else if (definition.pattern && !new RegExp(definition.pattern).test(value)) {
      throw new Error(`${label}: invalid ${field}`);
    }
  }
}

function roadEndsOf(entry) {
  const coordinates = entry.feature.geometry?.coordinates ?? [];
  return [
    {node: entry.feature.properties.startNode, coordinate: coordinates[0]},
    {node: entry.feature.properties.endNode, coordinate: coordinates.at(-1)}
  ].filter(end => end.coordinate !== undefined);
}

function meetsEnd(entry, end) {
  return roadEndsOf(entry).some(candidate =>
    (candidate.node && candidate.node === end.node) || samePosition(candidate.coordinate, end.coordinate)
  );
}

function openEndsOf(ends) {
  const counts = new Map();
  for (const end of ends) {
    const key = JSON.stringify(end.coordinate);
    counts.set(key, {...end, count: (counts.get(key)?.count ?? 0) + 1});
  }
  const isChain = ends.every(end => counts.get(JSON.stringify(end.coordinate)).count <= 2);
  const openEnds = ends.filter(end => counts.get(JSON.stringify(end.coordinate)).count === 1);
  return isChain && openEnds.length === 2 ? openEnds : null;
}

function objectEnds(roadEntries) {
  return openEndsOf(roadEntries.flatMap(roadEndsOf));
}

function viaEnds(viaGroups) {
  const objectOpenEnds = viaGroups.map(objectEnds);
  return objectOpenEnds.some(ends => ends === null) ? null : openEndsOf(objectOpenEnds.flat());
}

function validateLinks(entries, allIds, byId) {
  for (const entry of entries) {
    const {properties} = entry.feature;
    const label = `version-5 roads feature ${entry.key}`;
    for (const field of linkFields) {
      const value = properties[field];
      if (value === undefined) continue;
      requireFact(allIds.has(value), `${label}: unresolved ${field} ${value}`);
    }
    if (properties.streetEntityId !== undefined) {
      requireFact(hasKind(byId, properties.streetEntityId, 'street'), `${label}: streetEntityId is not a street`);
    }
    for (const field of ['startNode', 'endNode']) {
      if (properties[field] === undefined) continue;
      requireFact(hasKind(byId, properties[field], 'junction'), `${label}: ${field} is not a junction`);
    }
    if (properties.kind !== 'restriction') continue;
    for (const field of ['from', 'to']) {
      requireFact(areRoadLines(entriesOf(byId, properties[field])), `${label}: ${field} is not a road`);
    }
    for (const field of ['viaNodes', 'viaWays']) {
      for (const value of listOf(properties[field])) {
        requireFact(allIds.has(value), `${label}: unresolved ${field} ${value}`);
        const isTarget = field === 'viaNodes'
          ? hasKind(byId, value, 'junction')
          : areRoadLines(entriesOf(byId, value));
        requireFact(isTarget, `${label}: ${field} does not name a ${field === 'viaNodes' ? 'junction' : 'road'}`);
      }
    }
  }
}

function validateJunctions(entries) {
  const endsByJunction = new Map();
  for (const entry of entries) {
    if (!isRoadLine(entry)) continue;
    for (const end of roadEndsOf(entry)) {
      if (end.node === undefined) continue;
      endsByJunction.set(end.node, [...(endsByJunction.get(end.node) ?? []), end.coordinate]);
    }
  }
  for (const entry of entries) {
    if (!isKind(entry, 'junction')) continue;
    const label = `version-5 roads feature ${entry.key}`;
    const hasFact = junctionFacts.some(field => entry.feature.properties[field] !== undefined);
    requireFact(hasFact, `${label}: a junction must state a fact`);
    const ends = endsByJunction.get(entry.feature.properties.entityId) ?? [];
    requireFact(ends.length > 0, `${label}: a junction must be where a road ends`);
    requireFact(
      ends.every(coordinate => samePosition(coordinate, entry.feature.geometry.coordinates)),
      `${label}: a junction must stay where its roads end`
    );
  }
  for (const [nodeId, coordinates] of endsByJunction) {
    requireFact(
      coordinates.every(coordinate => samePosition(coordinate, coordinates[0])),
      `version-5 roads: roads end at ${nodeId} in different places`
    );
  }
}

function runsThroughViaWays(fromEntries, toEntries, firstEnd, secondEnd) {
  const forward = fromEntries.some(entry => meetsEnd(entry, firstEnd))
    && toEntries.some(entry => meetsEnd(entry, secondEnd));
  const backward = fromEntries.some(entry => meetsEnd(entry, secondEnd))
    && toEntries.some(entry => meetsEnd(entry, firstEnd));
  return forward || backward;
}

function validateViaNodes(label, properties, byId, geometry) {
  const viaNodes = listOf(properties.viaNodes);
  const fromEntries = entriesOf(byId, properties.from);
  const toEntries = entriesOf(byId, properties.to);
  requireFact(
    viaNodes.some(node => fromEntries.some(entry => roadEndsOf(entry).some(end => end.node === node))
      && toEntries.some(entry => roadEndsOf(entry).some(end => end.node === node))),
    `${label}: both roads must end at its via junction`
  );
  requireFact(
    viaNodes.some(node => entriesOf(byId, node).some(junction =>
      samePosition(junction.feature.geometry?.coordinates, geometry.coordinates))),
    `${label}: a turn rule must stand at its via junction`
  );
}

function validateViaWays(entries, label, properties, byId, geometry) {
  const viaGroups = listOf(properties.viaWays).map(wayId => entriesOf(byId, wayId));
  const ends = viaEnds(viaGroups);
  requireFact(ends !== null, `${label}: via ways must form one chain`);
  const fromEntries = entriesOf(byId, properties.from);
  const toEntries = entriesOf(byId, properties.to);
  requireFact(
    runsThroughViaWays(fromEntries, toEntries, ends[0], ends[1]),
    `${label}: the turn must run through its via ways`
  );
  const junctions = entries.filter(entry => isKind(entry, 'junction'));
  const pathCoordinates = viaGroups.flatMap(group => group.flatMap(entry =>
    roadEndsOf(entry).map(end => end.coordinate)
  ));
  requireFact(
    pathCoordinates.some(coordinate =>
      samePosition(coordinate, geometry.coordinates)
      && junctions.some(junction => samePosition(junction.feature.geometry.coordinates, coordinate))),
    `${label}: a turn rule must stand at a junction on its via path`
  );
}

function validateRestrictions(entries, byId) {
  for (const entry of entries) {
    const {properties, geometry} = entry.feature;
    if (!isKind(entry, 'restriction')) continue;
    const label = `version-5 roads feature ${entry.key}`;
    const viaNodes = listOf(properties.viaNodes);
    const viaWays = listOf(properties.viaWays);
    requireFact(viaNodes.length + viaWays.length > 0, `${label}: a turn rule needs a via link`);
    const viaPositions = [
      ...viaNodes.flatMap(node => entriesOf(byId, node).map(junction => junction.feature.geometry?.coordinates)),
      ...viaWays.flatMap(wayId => entriesOf(byId, wayId).flatMap(roadEndsOf).map(end => end.coordinate))
    ].filter(Boolean);
    requireFact(
      viaPositions.some(position => samePosition(position, geometry.coordinates)),
      `${label}: turn is not at a via link`
    );
    if (viaWays.length === 0) validateViaNodes(label, properties, byId, geometry);
    else validateViaWays(entries, label, properties, byId, geometry);
  }
}

// Checks the pending version-5 roads rules from the shared contract, plus the within-file checks the contract names.
export function validateSeededRoads(collection, contractsDirectory) {
  requireFact(contractsDirectory, 'A contracts directory is required to validate version-5 roads');
  const rules = readContract(contractsDirectory, 'editor-layers.json').bundleRules['5'].layers['roads.geojson'];
  requireFact(collection?.entitySchemaVersion === 1, 'version-5 roads.geojson: missing entitySchemaVersion');
  validateSourceEntities(collection, {label: 'version-5 roads.geojson', contractsDirectory});
  const allIds = new Set();
  const byId = new Map();
  const entries = collection.features.map((feature, index) => {
    const label = `version-5 roads feature ${index}`;
    requireFact(feature?.type === 'Feature', `${label}: invalid feature`);
    const geometryTypes = new Set(rules.geometries);
    if (feature.geometry === null) requireFact(geometryTypes.has('None'), `${label}: geometry is not allowed`);
    else requireFact(geometryTypes.has(feature.geometry?.type), `${label}: geometry type violates layer contract`);
    const shapeProblem = propertyProblem(feature.properties, feature.geometry, rules.properties);
    requireFact(!shapeProblem, `${label}: ${shapeProblem}`);
    validatePropertyRules(feature.properties, label, rules);
    allIds.add(feature.properties.entityId);
    const entry = {key: index, feature};
    byId.set(feature.properties.entityId, [...(byId.get(feature.properties.entityId) ?? []), entry]);
    return entry;
  });
  validateLinks(entries, allIds, byId);
  validateJunctions(entries);
  validateRestrictions(entries, byId);
  return {features: entries.length};
}
