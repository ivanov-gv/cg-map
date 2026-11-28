// Seeds version-5 roads.geojson once from today's roads, road nodes and turn restrictions. It copies stored facts only:
// street names move to street objects, junctions use stored levels or a content version when no node version was
// published, and restrictions become Points. Nothing here writes into data/sources.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {contractsDirectoryFrom, readContract} from '../contracts.mjs';
import {greenAreaTest} from '../green-areas.mjs';
import {validateSourceEntities} from '../entity-identity.mjs';
import {serializeSourceCollection} from '../source-json.mjs';

const toolDirectory = path.dirname(fileURLToPath(import.meta.url));
const defaultSourcesDirectory = path.resolve(toolDirectory, '../../sources');
const identityFields = new Set(['entityId', 'entityVersion', 'entityPart']);
const forbiddenFields = ['startLevel', 'endLevel', 'inGreenArea'];
const junctionFacts = ['level', 'crossing', 'traffic_signals', 'junctionKind'];
const junctionOnlyFields = ['level', 'crossing', 'traffic_signals', 'junctionKind'];
const restrictionOnlyFields = ['restriction', 'from', 'to', 'viaNodes', 'viaWays'];
const recordKinds = new Set(['street', 'junction', 'restriction']);
const linkFields = ['streetEntityId', 'startNode', 'endNode', 'from', 'to'];

function requireFact(condition, message) {
  if (!condition) throw new Error(message);
}

function samePosition(first, second) {
  return JSON.stringify(first) === JSON.stringify(second);
}

function sortedKeys(value) {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortedKeys(value[key])]));
  }
  return value;
}

// A derived junction has no published OSM node version. A content version records exactly the stored facts used,
// without claiming a version the reviewed sources do not hold ([ADR 0010](../../../docs/decisions/0010-versioned-source-entity-identity.md)).
function contentVersion(record) {
  const bytes = JSON.stringify(sortedKeys(record));
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

function foldStreetName(name) {
  return name.trim().split(/\s+/u).join(' ').toLowerCase();
}

// A folded name group has no OSM object of its own. Its local identity keeps it separate from the way whose name and
// version it was seeded from, and the version hashes the stored street facts ([ADR 0049](../../../docs/decisions/0049-data-stored-as-shown.md)).
function localIdentifier(kind, key) {
  const bytes = createHash('sha256').update(`${kind}:${key}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `local:${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function numericRoadId(entityId) {
  const match = /^way\/(\d+)$/.exec(entityId ?? '');
  return match ? Number(match[1]) : Number.POSITIVE_INFINITY;
}

function readJson(sourceDirectory, filename) {
  return JSON.parse(fs.readFileSync(path.join(sourceDirectory, filename), 'utf8'));
}

function roadEnds(feature) {
  const {properties, geometry} = feature;
  const coordinates = geometry.coordinates;
  const ends = [];
  if (properties.startNode !== undefined) {
    ends.push({nodeId: properties.startNode, level: properties.startLevel, coordinate: coordinates[0], end: 0});
  }
  if (properties.endNode !== undefined) {
    ends.push({nodeId: properties.endNode, level: properties.endLevel, coordinate: coordinates.at(-1), end: 1});
  }
  return ends;
}

function sourceIndex(sourceDirectory) {
  const roads = readJson(sourceDirectory, 'roads.geojson').features;
  const roadNodes = readJson(sourceDirectory, 'road-nodes.geojson').features;
  const restrictions = readJson(sourceDirectory, 'turn-restrictions.json').restrictions;
  const provenance = readJson(sourceDirectory, 'provenance.json');
  const land = readJson(sourceDirectory, 'land.geojson').features;
  const roadByEntityId = new Map();
  const roadEndNodeIds = new Set();
  const levelsByNodeId = new Map();
  const nodeCoordinates = new Map();
  const roadVertexIndexes = new Map();

  for (const [index, feature] of roads.entries()) {
    const id = feature.properties.entityId;
    requireFact(!roadByEntityId.has(id) || feature.properties.entityPart !== undefined, `duplicate road identity ${id}`);
    if (feature.properties.entityPart === undefined) roadByEntityId.set(id, {feature, index});
    for (const end of roadEnds(feature)) {
      roadEndNodeIds.add(end.nodeId);
      nodeCoordinates.set(end.nodeId, end.coordinate);
      const knownLevel = levelsByNodeId.get(end.nodeId);
      requireFact(knownLevel === undefined || knownLevel === end.level, `conflicting levels at node ${end.nodeId}`);
      levelsByNodeId.set(end.nodeId, end.level);
    }
    for (const coordinate of feature.geometry.coordinates) {
      const key = JSON.stringify(coordinate);
      roadVertexIndexes.set(key, [...(roadVertexIndexes.get(key) ?? []), index]);
    }
  }
  for (const feature of roadNodes) {
    const nodeId = feature.properties.entityId;
    requireFact(!nodeCoordinates.has(nodeId), `road node ${nodeId} has no published coordinate`);
    nodeCoordinates.set(nodeId, feature.geometry.coordinates);
  }

  return {
    roads,
    roadNodes,
    restrictions,
    greenKinds: provenance.relief.buildParameters.greenKinds,
    land,
    roadByEntityId,
    roadEndNodeIds,
    levelsByNodeId,
    nodeCoordinates,
    roadVertexIndexes
  };
}

// Via ways form one chain when their ends meet end to end with exactly two open ends.
function viaChainOpenEnds(ways) {
  const endCounts = new Map();
  for (const way of ways) {
    for (const end of roadEnds(way)) {
      const key = JSON.stringify(end.coordinate);
      endCounts.set(key, {end, count: (endCounts.get(key)?.count ?? 0) + 1});
    }
  }
  const openEnds = [...endCounts.values()].filter(entry => entry.count === 1).map(entry => entry.end);
  const isChain = openEnds.length === 2 && [...endCounts.values()].every(entry => entry.count <= 2);
  return isChain ? openEnds : null;
}

function recordEndRequirement(requirements, conflicts, roadId, end) {
  const previous = requirements.get(roadId);
  if (previous === undefined) requirements.set(roadId, end);
  else if (previous !== end) conflicts.add(roadId);
}

// A restriction names a road, not a split part. The Editor keeps the last feature of a repeated identity, so the part
// that reaches the turn must be numbered last ([ADR 0010](../../../docs/decisions/0010-versioned-source-entity-identity.md)).
function restrictionPlans(source) {
  const plans = [];
  const requirements = new Map();
  const conflicts = new Set();
  const unsplittableRoadIds = new Set();

  for (const restriction of source.restrictions) {
    const viaNodeIds = (restriction.viaNodes ?? []).map(nodeId => `node/${nodeId}`);
    const viaWayIds = (restriction.viaWays ?? []).map(wayId => `way/${wayId}`);
    const viaWays = viaWayIds.map(id => source.roadByEntityId.get(id)?.feature);
    requireFact(viaWays.every(Boolean), `${restriction.entityId}: a via way is missing from roads.geojson`);
    const openEnds = viaWays.length > 0 ? viaChainOpenEnds(viaWays) : null;
    requireFact(viaWays.length === 0 || openEnds !== null, `${restriction.entityId}: via ways do not form one chain`);

    const fromId = `way/${restriction.from}`;
    const toId = `way/${restriction.to}`;
    for (const roadId of viaWayIds) unsplittableRoadIds.add(roadId);
    for (const [roadId, restrictionEnd] of [[fromId, restriction.from], [toId, restriction.to]]) {
      const feature = source.roadByEntityId.get(roadId)?.feature;
      requireFact(feature, `${restriction.entityId}: ${roadId} is missing from roads.geojson`);
      if (viaNodeIds.length > 0) {
        for (const nodeId of viaNodeIds) {
          if (feature.properties.startNode === Number(nodeId.split('/')[1])) {
            recordEndRequirement(requirements, conflicts, roadId, 0);
          }
          if (feature.properties.endNode === Number(nodeId.split('/')[1])) {
            recordEndRequirement(requirements, conflicts, roadId, 1);
          }
        }
      } else {
        const matchingEnd = roadEnds(feature).find(end =>
          openEnds.some(openEnd => samePosition(openEnd.coordinate, end.coordinate))
        );
        if (matchingEnd) recordEndRequirement(requirements, conflicts, roadId, matchingEnd.end);
      }
      requireFact(restrictionEnd !== undefined, `${restriction.entityId}: missing road end`);
    }

    const fromFeature = source.roadByEntityId.get(fromId).feature;
    const matchingOpenEnd = viaNodeIds.length > 0 ? undefined : openEnds.find(openEnd =>
      roadEnds(fromFeature).some(end => samePosition(openEnd.coordinate, end.coordinate))
    );
    const nodeId = viaNodeIds.length > 0
      ? Number(viaNodeIds[0].split('/')[1])
      : matchingOpenEnd?.nodeId;
    requireFact(nodeId !== undefined, `${restriction.entityId}: no junction for its turn`);
    const level = source.levelsByNodeId.get(nodeId);
    requireFact(level !== undefined, `${restriction.entityId}: no stored level at node ${nodeId}`);
    plans.push({
      entityId: restriction.entityId,
      entityVersion: restriction.entityVersion,
      restriction: restriction.restriction,
      fromId,
      toId,
      viaNodeIds,
      viaWayIds,
      nodeId,
      coordinate: source.nodeCoordinates.get(nodeId),
      level
    });
  }
  return {plans, requirements, conflicts, unsplittableRoadIds};
}

function interiorNodePlans(source, unsplittableRoadIds) {
  const plans = [];
  const unconverted = [];
  for (const feature of source.roadNodes) {
    const nodeId = feature.properties.entityId;
    const numericNodeId = Number(nodeId.split('/')[1]);
    if (source.roadEndNodeIds.has(numericNodeId)) continue;
    const coordinate = feature.geometry.coordinates;
    const roadIndexes = source.roadVertexIndexes.get(JSON.stringify(coordinate)) ?? [];
    if (roadIndexes.length === 0) {
      unconverted.push({nodeId, reason: 'no road vertex'});
      continue;
    }
    const splittable = roadIndexes.filter(index => {
      const id = source.roads[index].properties.entityId;
      return !unsplittableRoadIds.has(id);
    });
    if (splittable.length === 0) {
      unconverted.push({nodeId, reason: 'road kept whole for turn rules'});
      continue;
    }
    const levels = new Set(splittable.map(index => {
      const layer = source.roads[index].properties.layer;
      return layer === undefined ? 0 : Number(layer);
    }));
    if (levels.size > 1) {
      unconverted.push({nodeId, reason: 'conflicting road levels'});
      continue;
    }
    const level = [...levels][0];
    plans.push({
      nodeId,
      numericNodeId,
      feature,
      coordinate,
      roadIndexes: splittable,
      level: level === 0 ? undefined : level
    });
  }
  return {plans, unconverted};
}

function junctionPlans(source, restrictions, interiorNodes) {
  const plans = new Map();
  const ensure = (nodeId, coordinate) => {
    const key = String(nodeId);
    const existing = plans.get(key);
    if (existing) {
      requireFact(samePosition(existing.coordinate, coordinate), `junction ${nodeId} has two positions`);
      return existing;
    }
    const plan = {nodeId: key, coordinate, sources: [], facts: {}};
    plans.set(key, plan);
    return plan;
  };
  const noteSource = (plan, label, version) => plan.sources.push(`${label}@${version}`);

  for (const feature of source.roadNodes) {
    const nodeId = feature.properties.entityId;
    const numericNodeId = Number(nodeId.split('/')[1]);
    const isInterior = interiorNodes.plans.some(plan => plan.nodeId === nodeId);
    if (!source.roadEndNodeIds.has(numericNodeId) && !isInterior) continue;
    const plan = ensure(numericNodeId, feature.geometry.coordinates);
    plan.nodeVersion = feature.properties.entityVersion;
    plan.facts.junctionKind = feature.properties.kind;
    for (const field of ['crossing', 'traffic_signals']) {
      if (feature.properties[field] !== undefined) plan.facts[field] = feature.properties[field];
    }
    noteSource(plan, nodeId, feature.properties.entityVersion);
  }
  for (const [nodeId, level] of source.levelsByNodeId) {
    if (level === 0) continue;
    noteSource(ensure(nodeId, source.nodeCoordinates.get(nodeId)), `level:${nodeId}`, level);
  }
  for (const restriction of restrictions.plans) {
    const plan = ensure(restriction.nodeId, restriction.coordinate);
    plan.facts.level = restriction.level;
    noteSource(plan, restriction.entityId, restriction.entityVersion);
  }
  for (const plan of plans.values()) {
    const level = source.levelsByNodeId.get(Number(plan.nodeId));
    if (level !== undefined && plan.facts.level === undefined) plan.facts.level = level;
    const interior = interiorNodes.plans.find(candidate => candidate.nodeId === `node/${plan.nodeId}`);
    if (interior?.level !== undefined && plan.facts.level === undefined) plan.facts.level = interior.level;
  }
  return plans;
}

function junctionFeature(plan) {
  const properties = {
    entityId: `node/${plan.nodeId}`,
    entityVersion: plan.nodeVersion ?? contentVersion({
      entityId: `node/${plan.nodeId}`,
      position: plan.coordinate,
      facts: plan.facts,
      sources: [...plan.sources].sort()
    }),
    kind: 'junction',
    ...plan.facts
  };
  return {type: 'Feature', geometry: {type: 'Point', coordinates: plan.coordinate}, properties};
}

function buildStreets(source) {
  const groups = new Map();
  const streetOfRoad = new Map();
  for (const [index, feature] of source.roads.entries()) {
    const name = feature.properties.name;
    if (typeof name !== 'string' || name.trim().length === 0) continue;
    const key = foldStreetName(name);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({index, feature});
  }
  const features = [];
  for (const [key, members] of groups) {
    const representative = members
      .map(member => ({...member, numericId: numericRoadId(member.feature.properties.entityId)}))
      .sort((first, second) => first.numericId - second.numericId)[0];
    const properties = {
      entityId: localIdentifier('street', key),
      kind: 'street',
      name: representative.feature.properties.name
    };
    if (representative.feature.properties['name:en']) {
      properties['name:en'] = representative.feature.properties['name:en'];
    }
    properties.entityVersion = contentVersion(properties);
    features.push({type: 'Feature', geometry: null, properties});
    for (const member of members) streetOfRoad.set(member.index, properties.entityId);
  }
  return {features, streetOfRoad};
}

function convertPathClass(value, road, isInGreenArea) {
  if (value === 'trail') return 'trail';
  if (value !== 'main') return undefined;
  return isInGreenArea(road) ? 'park' : 'city';
}

// A stored value the version-5 contract cannot name is omitted, never guessed at or rewritten to a nearby value.
function allowedCopiedValue(value, definition) {
  if (definition.enum && !definition.enum.includes(value)) return false;
  if (definition.maxLength && (typeof value !== 'string' || value.length > definition.maxLength)) return false;
  if (definition.type === 'integer' && !Number.isInteger(value)) return false;
  if (definition.type === 'identifiers') {
    return Array.isArray(value) && value.every(item => new RegExp(definition.pattern).test(item));
  }
  return !definition.pattern || new RegExp(definition.pattern).test(value);
}

function splitCoordinates(coordinates, splitIndexes) {
  const segments = [];
  for (const [part, index] of splitIndexes.entries()) {
    const start = index;
    const end = part + 1 < splitIndexes.length ? splitIndexes[part + 1] : coordinates.length - 1;
    segments.push({coordinates: coordinates.slice(start, end + 1), startIndex: start, endIndex: end});
  }
  return segments;
}

function roadParts(feature, context) {
  const {interior, junctions, restrictions, copiedFields, fieldRules, droppedFields, pathClass, streetEntityId} = context;
  const coordinates = feature.geometry.coordinates;
  const nodesByCoordinate = new Map();
  for (const plan of interior.plans) nodesByCoordinate.set(JSON.stringify(plan.coordinate), plan.numericNodeId);
  const splitIndexes = [...new Set(interior.plans
    .flatMap(plan => plan.roadIndexes.includes(context.roadIndex)
      ? [coordinates.findIndex(position => samePosition(position, plan.coordinate))]
      : []))].filter(index => index > 0 && index < coordinates.length - 1).sort((first, second) => first - second);
  const roadId = feature.properties.entityId;
  const segments = splitIndexes.length === 0
    ? [{coordinates, startIndex: 0, endIndex: coordinates.length - 1}]
    : splitCoordinates(coordinates, [0, ...splitIndexes, coordinates.length - 1].slice(0, -1));

  const reservedParts = new Set([feature.properties.entityPart].filter(part => part !== undefined));
  const assignedParts = [];
  let nextPart = 0;
  for (let part = 0; part < segments.length; part += 1) {
    while (reservedParts.has(nextPart)) nextPart += 1;
    assignedParts.push(nextPart);
    nextPart += 1;
  }
  const requiredEnd = restrictions.conflicts.has(roadId) ? undefined : restrictions.requirements.get(roadId);
  const partNumbers = requiredEnd === 0 ? [...assignedParts].reverse() : assignedParts;

  return segments.map((segment, index) => {
    const properties = {entityId: roadId, entityVersion: feature.properties.entityVersion};
    if (segment.startIndex > 0 || segment.endIndex < coordinates.length - 1) {
      properties.entityPart = partNumbers[index];
    } else if (feature.properties.entityPart !== undefined) {
      properties.entityPart = feature.properties.entityPart;
    }
    for (const field of copiedFields) {
      const value = feature.properties[field];
      if (value === undefined) continue;
      if (!allowedCopiedValue(value, fieldRules[field])) {
        droppedFields.push({entityId: roadId, field, value});
        continue;
      }
      properties[field] = value;
    }
    if (pathClass !== undefined) properties.pathClass = pathClass;
    if (streetEntityId !== undefined) properties.streetEntityId = streetEntityId;
    const startNodeId = segment.startIndex === 0
      ? feature.properties.startNode
      : nodesByCoordinate.get(JSON.stringify(segment.coordinates[0]));
    const endNodeId = segment.endIndex === coordinates.length - 1
      ? feature.properties.endNode
      : nodesByCoordinate.get(JSON.stringify(segment.coordinates.at(-1)));
    for (const [field, nodeId] of [['startNode', startNodeId], ['endNode', endNodeId]]) {
      if (junctions.has(String(nodeId))) properties[field] = `node/${nodeId}`;
    }
    return {type: 'Feature', geometry: {type: 'LineString', coordinates: segment.coordinates}, properties};
  });
}

function restrictionFeatures(plans) {
  return plans.map(plan => ({
    type: 'Feature',
    geometry: {type: 'Point', coordinates: plan.coordinate},
    properties: {
      entityId: plan.entityId,
      entityVersion: plan.entityVersion,
      kind: 'restriction',
      restriction: plan.restriction,
      from: plan.fromId,
      to: plan.toId,
      viaNodes: plan.viaNodeIds.length > 0 ? plan.viaNodeIds : undefined,
      viaWays: plan.viaWayIds.length > 0 ? plan.viaWayIds : undefined
    }
  })).map(feature => {
    for (const field of ['viaNodes', 'viaWays']) {
      if (feature.properties[field] === undefined) delete feature.properties[field];
    }
    return feature;
  });
}

export function seedRoads({sourceDirectory = defaultSourcesDirectory, contractsDirectory}) {
  requireFact(contractsDirectory, 'A contracts directory is required to seed version-5 roads');
  const roadRules = readContract(contractsDirectory, 'editor-layers.json').bundleRules['5'].layers['roads.geojson'];
  const source = sourceIndex(sourceDirectory);
  validateSourceEntities(readJson(sourceDirectory, 'roads.geojson'), {
    label: 'roads.geojson',
    contractsDirectory
  });
  const restrictions = restrictionPlans(source);
  const unsplittableRoadIds = new Set([...restrictions.unsplittableRoadIds, ...restrictions.conflicts]);
  const interior = interiorNodePlans(source, unsplittableRoadIds);
  const junctions = junctionPlans(source, restrictions, interior);
  const streets = buildStreets(source);
  const isInGreenArea = greenAreaTest(source.land, source.greenKinds);
  const ownedFields = new Set([
    'name', 'name:en', 'pathClass', 'streetEntityId', 'startNode', 'endNode',
    ...junctionOnlyFields, ...restrictionOnlyFields
  ]);
  const copiedFields = new Set(Object.keys(roadRules.properties).filter(field => !ownedFields.has(field)));
  const droppedFields = [];

  const roadFeatures = [];
  for (const [index, feature] of source.roads.entries()) {
    roadFeatures.push(...roadParts(feature, {
      interior,
      junctions,
      restrictions,
      roadIndex: index,
      copiedFields,
      fieldRules: roadRules.properties,
      droppedFields,
      pathClass: convertPathClass(feature.properties.pathClass, feature, isInGreenArea),
      streetEntityId: streets.streetOfRoad.get(index)
    }));
  }
  const features = [
    ...streets.features,
    ...roadFeatures,
    ...[...junctions.values()].map(junctionFeature),
    ...restrictionFeatures(restrictions.plans)
  ];
  const collection = {entitySchemaVersion: 1, features, type: 'FeatureCollection'};
  const report = {
    streets: streets.features.length,
    roads: source.roads.length,
    roadParts: roadFeatures.length,
    junctions: junctions.size,
    restrictions: restrictions.plans.length,
    splitRoads: interior.plans.reduce((total, plan) => total + plan.roadIndexes.length, 0),
    unconvertedNodes: [...interior.unconverted],
    droppedFields,
    pathClasses: {
      park: roadFeatures.filter(feature => feature.properties.pathClass === 'park').length,
      city: roadFeatures.filter(feature => feature.properties.pathClass === 'city').length,
      trail: roadFeatures.filter(feature => feature.properties.pathClass === 'trail').length
    }
  };
  return {collection, report};
}

const isKind = (entry, kind) => entry?.feature?.properties.kind === kind;
const isRoadLine = entry =>
  entry?.feature?.geometry?.type === 'LineString' && !recordKinds.has(entry.feature.properties.kind);
const listOf = value => (Array.isArray(value) ? value : value === undefined ? [] : [value]);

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
    (candidate.node && candidate.node === end.node) || samePosition(candidate.coordinate, end.coordinate));
}

function chainEnds(wayEntries) {
  const counts = new Map();
  for (const way of wayEntries) {
    for (const end of roadEndsOf(way)) {
      const key = JSON.stringify(end.coordinate);
      counts.set(key, {...end, count: (counts.get(key)?.count ?? 0) + 1});
    }
  }
  const ends = [...counts.values()];
  const openEnds = ends.filter(end => end.count === 1);
  return openEnds.length === 2 && ends.every(end => end.count <= 2) ? openEnds : null;
}

function validateLinks(entries, allIds, byId) {
  for (const entry of entries) {
    const {properties, geometry} = entry.feature;
    const label = `version-5 roads feature ${entry.key}`;
    for (const field of linkFields) {
      const value = properties[field];
      if (value === undefined) continue;
      requireFact(allIds.has(value), `${label}: unresolved ${field} ${value}`);
    }
    if (properties.streetEntityId !== undefined) {
      requireFact(isKind(byId.get(properties.streetEntityId), 'street'), `${label}: streetEntityId is not a street`);
    }
    for (const field of ['startNode', 'endNode']) {
      if (properties[field] === undefined) continue;
      requireFact(isKind(byId.get(properties[field]), 'junction'), `${label}: ${field} is not a junction`);
    }
    if (properties.kind !== 'restriction') continue;
    for (const field of ['from', 'to']) {
      requireFact(isRoadLine(byId.get(properties[field])), `${label}: ${field} is not a road`);
    }
    for (const field of ['viaNodes', 'viaWays']) {
      for (const value of listOf(properties[field])) {
        requireFact(allIds.has(value), `${label}: unresolved ${field} ${value}`);
        const kind = field === 'viaNodes' ? 'junction' : 'road';
        const isTarget = kind === 'junction' ? isKind(byId.get(value), kind) : isRoadLine(byId.get(value));
        requireFact(isTarget, `${label}: ${field} does not name a ${kind}`);
      }
    }
    requireFact(geometry?.type === 'Point', `${label}: a turn rule needs a Point`);
  }
}

function validateJunctions(entries) {
  const endsByJunction = new Map();
  for (const entry of entries) {
    if (!isRoadLine(entry.feature)) continue;
    for (const end of roadEndsOf(entry.feature)) {
      if (end.node === undefined) continue;
      endsByJunction.set(end.node, [...(endsByJunction.get(end.node) ?? []), end.coordinate]);
    }
  }
  for (const entry of entries) {
    if (!isKind(entry.feature, 'junction')) continue;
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

function validateRestrictions(entries, byId) {
  for (const entry of entries) {
    const {properties, geometry} = entry.feature;
    if (!isKind(entry.feature, 'restriction')) continue;
    const label = `version-5 roads feature ${entry.key}`;
    const viaNodes = listOf(properties.viaNodes);
    const viaWays = listOf(properties.viaWays);
    requireFact(viaNodes.length + viaWays.length > 0, `${label}: a turn rule needs a via link`);
    const from = byId.get(properties.from);
    const to = byId.get(properties.to);
    const positions = [
      ...viaNodes.map(node => byId.get(node)?.feature.geometry?.coordinates),
      ...viaWays.flatMap(way => roadEndsOf(byId.get(way)).map(end => end.coordinate))
    ].filter(Boolean);
    requireFact(positions.some(position => samePosition(position, geometry.coordinates)), `${label}: turn is not at a via link`);
    if (viaWays.length === 0) {
      requireFact(
        viaNodes.some(node => roadEndsOf(from).some(end => end.node === node)
          && roadEndsOf(to).some(end => end.node === node)),
        `${label}: both roads must end at its via junction`
      );
      continue;
    }
    const wayEntries = viaWays.map(way => byId.get(way));
    const ends = chainEnds(wayEntries);
    requireFact(ends !== null, `${label}: via ways must form one chain`);
    const [first, second] = ends;
    const runsThrough = meetsEnd(from, first) && meetsEnd(to, second) || meetsEnd(from, second) && meetsEnd(to, first);
    requireFact(runsThrough, `${label}: the turn must run through its via ways`);
    const hasJunctionOnPath = [...byId.values()]
      .filter(candidate => isKind(candidate.feature, 'junction'))
      .some(junction => samePosition(junction.feature.geometry.coordinates, geometry.coordinates));
    requireFact(hasJunctionOnPath, `${label}: a turn rule must stand at a junction on its via path`);
  }
}

// Checks the pending version-5 roads rules from the shared contract, plus the within-file checks the contract names.
// The Editor keeps the last feature of a repeated identity, so link semantics use that entry like the Editor does.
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
    byId.set(feature.properties.entityId, {key: index, feature});
    return {key: index, feature};
  });
  validateLinks(entries, allIds, byId);
  validateJunctions(entries);
  validateRestrictions(entries, byId);
  return {features: entries.length};
}

export function seededRoadsBytes(collection) {
  return serializeSourceCollection(collection);
}

export function main(argv = process.argv.slice(2)) {
  const outputArgument = argv[0];
  requireFact(outputArgument && !outputArgument.startsWith('--'), 'Usage: roads.mjs <output-directory> --contracts-directory <directory> [--sources-directory <directory>]');
  const contractsDirectory = contractsDirectoryFrom(argv, 'roads.mjs');
  const sourcesOption = argv.indexOf('--sources-directory');
  const sourceDirectory = sourcesOption >= 0 ? path.resolve(argv[sourcesOption + 1]) : defaultSourcesDirectory;
  const outputDirectory = path.resolve(outputArgument);
  requireFact(
    outputDirectory !== defaultSourcesDirectory && !outputDirectory.startsWith(`${defaultSourcesDirectory}${path.sep}`),
    'roads.mjs refuses to write into data/sources'
  );
  const {collection, report} = seedRoads({sourceDirectory, contractsDirectory});
  validateSeededRoads(collection, contractsDirectory);
  fs.mkdirSync(outputDirectory, {recursive: true});
  fs.writeFileSync(path.join(outputDirectory, 'roads.geojson'), seededRoadsBytes(collection));
  const unconverted = report.unconvertedNodes.length;
  const omitted = report.droppedFields.length;
  console.log(
    `Seeded ${report.roadParts} road parts, ${report.streets} streets, ${report.junctions} junctions and ` +
    `${report.restrictions} turn rules into ${path.join(outputDirectory, 'roads.geojson')}. ` +
    `${unconverted} road node${unconverted === 1 ? '' : 's'} left unconverted. ` +
    `${omitted} stored value${omitted === 1 ? '' : 's'} outside the version-5 contract omitted. ` +
    'Version-5 validation passed.'
  );
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
