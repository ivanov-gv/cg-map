// Reads today's road sources once and indexes the facts the later seed steps need. OSM numbers stay strings here so a
// source ID above Number.MAX_SAFE_INTEGER keeps every digit.
import {readJson, requireFact, samePosition} from './roads-shared.mjs';

export function roadEnds(feature) {
  const {properties, geometry} = feature;
  const coordinates = geometry.coordinates;
  const ends = [];
  if (properties.startNode !== undefined) {
    ends.push({
      nodeId: String(properties.startNode),
      level: properties.startLevel,
      coordinate: coordinates[0],
      end: 0
    });
  }
  if (properties.endNode !== undefined) {
    ends.push({
      nodeId: String(properties.endNode),
      level: properties.endLevel,
      coordinate: coordinates.at(-1),
      end: 1
    });
  }
  return ends;
}

function recordRoadEnd(source, end) {
  source.roadEndNodeIds.add(end.nodeId);
  const knownLevel = source.levelsByNodeId.get(end.nodeId);
  requireFact(
    knownLevel === undefined || knownLevel === end.level,
    `conflicting levels at node ${end.nodeId}`
  );
  source.levelsByNodeId.set(end.nodeId, end.level);

  const knownCoordinate = source.nodeCoordinates.get(end.nodeId);
  requireFact(
    knownCoordinate === undefined || samePosition(knownCoordinate, end.coordinate),
    `node ${end.nodeId} ends roads in different places`
  );
  source.nodeCoordinates.set(end.nodeId, end.coordinate);
}

function indexRoads(source, roads) {
  for (const [index, feature] of roads.entries()) {
    const entityId = feature.properties.entityId;
    const isFirstPart = feature.properties.entityPart === undefined;
    source.roadEntityIds.add(entityId);
    requireFact(
      isFirstPart || !source.roadByEntityId.has(entityId),
      `duplicate road identity ${entityId}`
    );
    if (isFirstPart) source.roadByEntityId.set(entityId, {feature, index});
    const ends = roadEnds(feature);
    source.endsByRoadIndex.set(index, ends);
    for (const end of ends) recordRoadEnd(source, end);
    for (const coordinate of feature.geometry.coordinates) {
      const key = JSON.stringify(coordinate);
      source.roadVertexIndexes.set(key, [...(source.roadVertexIndexes.get(key) ?? []), index]);
    }
  }
}

function indexRoadNodes(source, roadNodes) {
  for (const feature of roadNodes) {
    const nodeId = String(feature.properties.entityId).replace(/^node\//u, '');
    const coordinate = feature.geometry.coordinates;
    const publishedCoordinate = source.nodeCoordinates.get(nodeId);
    if (publishedCoordinate !== undefined) {
      requireFact(
        samePosition(publishedCoordinate, coordinate),
        `node/${nodeId} is stated at ${JSON.stringify(coordinate)} but roads end at ${JSON.stringify(publishedCoordinate)}`
      );
    }
    source.nodeCoordinates.set(nodeId, coordinate);
  }
}

export function sourceIndex(sourceDirectory) {
  const roads = readJson(sourceDirectory, 'roads.geojson').features;
  const roadNodes = readJson(sourceDirectory, 'road-nodes.geojson').features;
  const restrictions = readJson(sourceDirectory, 'turn-restrictions.json').restrictions;
  const provenance = readJson(sourceDirectory, 'provenance.json');
  const land = readJson(sourceDirectory, 'land.geojson').features;
  const settlementAreas = readJson(sourceDirectory, 'settlement-areas.geojson');
  const municipalities = readJson(sourceDirectory, 'municipalities.geojson');
  const source = {
    roads,
    roadNodes,
    restrictions,
    greenKinds: provenance.relief.buildParameters.greenKinds,
    land,
    settlementAreas,
    municipalities,
    roadByEntityId: new Map(),
    roadEntityIds: new Set(),
    endsByRoadIndex: new Map(),
    roadEndNodeIds: new Set(),
    levelsByNodeId: new Map(),
    nodeCoordinates: new Map(),
    roadVertexIndexes: new Map()
  };
  indexRoads(source, roads);
  indexRoadNodes(source, roadNodes);
  return source;
}

// Via ways form one chain when their ends meet end to end with exactly two open ends.
export function viaChainOpenEnds(ways) {
  const endCounts = new Map();
  for (const way of ways) {
    for (const end of roadEnds(way)) {
      const key = JSON.stringify(end.coordinate);
      endCounts.set(key, {...end, count: (endCounts.get(key)?.count ?? 0) + 1});
    }
  }
  const ends = [...endCounts.values()];
  const openEnds = ends.filter(end => end.count === 1);
  const isChain = openEnds.length === 2 && ends.every(end => end.count <= 2);
  return isChain ? openEnds : null;
}

function segmentDistanceMetres(point, start, end) {
  const latitudeScale = 111_320;
  const longitudeScale = latitudeScale * Math.cos(point[1] * Math.PI / 180);
  const toMetres = ([longitude, latitude]) => [longitude * longitudeScale, latitude * latitudeScale];
  const [pointX, pointY] = toMetres(point);
  const [startX, startY] = toMetres(start);
  const [endX, endY] = toMetres(end);
  const deltaX = endX - startX;
  const deltaY = endY - startY;
  const squaredLength = deltaX * deltaX + deltaY * deltaY;
  if (squaredLength === 0) return Math.hypot(pointX - startX, pointY - startY);
  const fraction = Math.max(0, Math.min(1,
    ((pointX - startX) * deltaX + (pointY - startY) * deltaY) / squaredLength
  ));
  return Math.hypot(pointX - startX - fraction * deltaX, pointY - startY - fraction * deltaY);
}

// A reported distance explains why an off-road node cannot become a junction without inventing a road vertex.
export function nearestRoadSegment(source, coordinate) {
  let nearest = {entityId: undefined, metres: Number.POSITIVE_INFINITY};
  for (const feature of source.roads) {
    const coordinates = feature.geometry.coordinates;
    for (let index = 1; index < coordinates.length; index += 1) {
      const metres = segmentDistanceMetres(coordinate, coordinates[index - 1], coordinates[index]);
      if (metres < nearest.metres) nearest = {entityId: feature.properties.entityId, metres};
    }
  }
  return {
    entityId: nearest.entityId,
    metres: Math.round(nearest.metres * 100) / 100
  };
}

