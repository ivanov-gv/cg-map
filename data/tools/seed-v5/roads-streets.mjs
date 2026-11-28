// A seeded street keeps the identity of the joined road group it came from: the group's lowest way ID. When that ID is
// already a road in the same file, the group is reported rather than given a made-up local identity.
import {compareRoadIds, foldStreetName, streetIdentityContractLines} from './roads-shared.mjs';

function namedGroups(source) {
  const groups = new Map();
  for (const [index, feature] of source.roads.entries()) {
    const name = feature.properties.name;
    if (typeof name !== 'string' || name.trim().length === 0) continue;
    const key = foldStreetName(name);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({index, feature});
  }
  return groups;
}

function connectedComponents(source, members) {
  const byNode = new Map();
  for (const member of members) {
    for (const end of source.endsByRoadIndex.get(member.index) ?? []) {
      byNode.set(end.nodeId, [...(byNode.get(end.nodeId) ?? []), member.index]);
    }
  }
  const visited = new Set();
  const components = [];
  for (const member of members) {
    if (visited.has(member.index)) continue;
    const component = [];
    const waiting = [member.index];
    while (waiting.length > 0) {
      const index = waiting.pop();
      if (visited.has(index)) continue;
      visited.add(index);
      component.push(members.find(candidate => candidate.index === index));
      for (const end of source.endsByRoadIndex.get(index) ?? []) {
        for (const neighbour of byNode.get(end.nodeId) ?? []) {
          if (!visited.has(neighbour)) waiting.push(neighbour);
        }
      }
    }
    components.push(component);
  }
  return components;
}

function lowestMember(component) {
  return [...component].sort((first, second) => compareRoadIds(
    first.feature.properties.entityId,
    second.feature.properties.entityId
  ))[0];
}

function collisionReport(component, streetId) {
  const representative = lowestMember(component);
  return {
    entityId: streetId,
    kind: 'street',
    position: null,
    reason: 'the contract names the lowest way ID of the joined group as the street identity, ' +
      'but that ID is also a road feature in roads.geojson',
    'facts lost': {
      name: representative.feature.properties.name,
      'name:en': representative.feature.properties['name:en'],
      members: component.map(member => ({
        entityId: member.feature.properties.entityId,
        name: member.feature.properties.name,
        'name:en': member.feature.properties['name:en']
      }))
    },
    contractLines: streetIdentityContractLines
  };
}

function streetFeature(representative, streetId) {
  const properties = {
    entityId: streetId,
    entityVersion: representative.feature.properties.entityVersion,
    kind: 'street',
    name: representative.feature.properties.name
  };
  if (representative.feature.properties['name:en']) {
    properties['name:en'] = representative.feature.properties['name:en'];
  }
  return {type: 'Feature', geometry: null, properties};
}

export function buildStreets(source) {
  const features = [];
  const collisions = [];
  const streetOfRoad = new Map();

  for (const members of namedGroups(source).values()) {
    for (const component of connectedComponents(source, members)) {
      const representative = lowestMember(component);
      const streetId = representative.feature.properties.entityId;
      if (source.roadEntityIds.has(streetId)) {
        collisions.push(collisionReport(component, streetId));
        continue;
      }
      features.push(streetFeature(representative, streetId));
      for (const member of component) streetOfRoad.set(member.index, streetId);
    }
  }
  return {features, collisions, streetOfRoad};
}
