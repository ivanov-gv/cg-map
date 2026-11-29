// A seeded street is computed from a connected group of same-named road ways. It takes a derived identity from the
// group's lowest way ID and a content version from the stored group facts; merging upstream objects into an OSM
// identity is forbidden ([Version 5 identity](../../../packages/contracts/README.md#version-5-identity)).
import {compareRoadIds, contentVersion, foldStreetName, roadNumber} from './roads-shared.mjs';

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

function groupFacts(component) {
  return component.map(member => ({
    entityId: member.feature.properties.entityId,
    entityVersion: member.feature.properties.entityVersion,
    name: member.feature.properties.name,
    'name:en': member.feature.properties['name:en']
  }));
}

function streetFeature(component) {
  const representative = lowestMember(component);
  const properties = {
    kind: 'street',
    name: representative.feature.properties.name
  };
  if (representative.feature.properties['name:en']) {
    properties['name:en'] = representative.feature.properties['name:en'];
  }
  const lowestNumber = roadNumber(representative.feature.properties.entityId);
  properties.entityId = `derived:street-${lowestNumber}`;
  properties.entityVersion = contentVersion({...properties, members: groupFacts(component)});
  return {type: 'Feature', geometry: null, properties};
}

export function buildStreets(source) {
  const features = [];
  const streetOfRoad = new Map();

  for (const members of namedGroups(source).values()) {
    for (const component of connectedComponents(source, members)) {
      const street = streetFeature(component);
      features.push(street);
      for (const member of component) streetOfRoad.set(member.index, street.properties.entityId);
    }
  }
  return {features, streetOfRoad};
}
