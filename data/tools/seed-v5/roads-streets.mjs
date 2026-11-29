// A seeded street is every way with one folded name assigned to one settlement, or one municipality outside
// settlements. Ways need not connect; the local UUID v5 is based on the scope entity and folded name.
import {compareEntityIds, contentVersion, foldName, localStreetEntityId} from './roads-shared.mjs';
import {createStreetScopeIndex, scopeEntityIdForLines} from './street-identity.mjs';

function lowestMember(members) {
  return [...members].sort((first, second) => compareEntityIds(
    first.feature.properties.entityId,
    second.feature.properties.entityId
  ))[0];
}

function groupFacts(members) {
  const orderedMembers = [...members].sort((first, second) => compareEntityIds(
    first.feature.properties.entityId,
    second.feature.properties.entityId
  ));
  return orderedMembers.map(member => ({
    entityId: member.feature.properties.entityId,
    entityVersion: member.feature.properties.entityVersion,
    name: member.feature.properties.name,
    'name:en': member.feature.properties['name:en']
  }));
}

function compareStrings(first, second) {
  if (first < second) return -1;
  if (first > second) return 1;
  return 0;
}

function streetFeature(scopeEntityId, foldedName, members) {
  const representative = lowestMember(members);
  const properties = {
    kind: 'street',
    name: representative.feature.properties.name
  };
  if (representative.feature.properties['name:en']) {
    properties['name:en'] = representative.feature.properties['name:en'];
  }
  properties.entityId = localStreetEntityId(scopeEntityId, foldedName);
  properties.entityVersion = contentVersion({
    ...properties,
    scopeEntityId,
    foldedName,
    members: groupFacts(members)
  });
  return {type: 'Feature', geometry: null, properties};
}

export function buildStreets(source) {
  const features = [];
  const streetOfRoad = new Map();
  const scopeOfRoad = new Map();
  const scopeIndex = createStreetScopeIndex(source.settlementAreas, source.municipalities);
  const waysByIdentity = new Map();

  for (const [index, feature] of source.roads.entries()) {
    const name = feature.properties.name;
    if (typeof name !== 'string' || name.trim().length === 0) continue;
    const foldedName = foldName(name);
    const wayKey = JSON.stringify([feature.properties.entityId, foldedName]);
    if (!waysByIdentity.has(wayKey)) waysByIdentity.set(wayKey, {foldedName, members: []});
    waysByIdentity.get(wayKey).members.push({index, feature});
  }

  const groups = new Map();
  for (const way of waysByIdentity.values()) {
    const geometries = way.members.map(member => member.feature.geometry);
    const scopeEntityId = scopeEntityIdForLines(geometries, scopeIndex);
    if (scopeEntityId === undefined) continue;
    const key = JSON.stringify([scopeEntityId, way.foldedName]);
    if (!groups.has(key)) groups.set(key, {scopeEntityId, foldedName: way.foldedName, members: []});
    groups.get(key).members.push(...way.members);
    for (const member of way.members) scopeOfRoad.set(member.index, scopeEntityId);
  }

  const sortedGroups = [...groups.values()].sort((first, second) =>
    compareStrings(first.scopeEntityId, second.scopeEntityId) || compareStrings(first.foldedName, second.foldedName));
  for (const group of sortedGroups) {
    const street = streetFeature(group.scopeEntityId, group.foldedName, group.members);
    features.push(street);
    for (const member of group.members) streetOfRoad.set(member.index, street.properties.entityId);
  }
  return {features, streetOfRoad, scopeOfRoad};
}
