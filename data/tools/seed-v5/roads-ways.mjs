// Splits road ways where a published node states a fact and copies every stored road value onto the resulting parts.
// A turn rule resolves a road by entityId, so the part reaching its junction is written last for the Editor's lookup.
import {allowedCopiedValue, samePosition} from './roads-shared.mjs';

function splitCoordinates(coordinates, splitIndexes) {
  const boundaries = [0, ...splitIndexes, coordinates.length - 1];
  const segments = [];
  for (let part = 0; part + 1 < boundaries.length; part += 1) {
    segments.push({
      coordinates: coordinates.slice(boundaries[part], boundaries[part + 1] + 1),
      startIndex: boundaries[part],
      endIndex: boundaries[part + 1]
    });
  }
  return segments;
}

function assignedPartNumbers(feature, segmentCount) {
  const reserved = new Set([feature.properties.entityPart].filter(part => part !== undefined));
  const numbers = [];
  let next = 0;
  while (numbers.length < segmentCount) {
    while (reserved.has(next)) next += 1;
    numbers.push(next);
    next += 1;
  }
  return numbers;
}

function partNumbersForSegments(feature, segments) {
  const assigned = assignedPartNumbers(feature, segments.length);
  const lastIndex = feature.geometry.coordinates.length - 1;

  return segments.map((segment, index) => {
    const stillWhole = segment.startIndex === 0 && segment.endIndex === lastIndex;
    return stillWhole && feature.properties.entityPart !== undefined
      ? feature.properties.entityPart
      : assigned[index];
  });
}

function turnEndOrder(feature, segments, restrictions) {
  const roadId = feature.properties.entityId;
  const requiredEnd = restrictions.conflicts.has(roadId) ? undefined : restrictions.requirements.get(roadId);
  return requiredEnd === 0 ? [...segments].reverse() : segments;
}

function copiedProperties(feature, context, properties, dropped) {
  for (const field of context.copiedFields) {
    const value = feature.properties[field];
    if (value === undefined) continue;
    if (!allowedCopiedValue(value, context.fieldRules[field])) {
      const key = `${feature.properties.entityId}\u0000${field}\u0000${JSON.stringify(value)}`;
      if (!context.droppedKeys.has(key)) {
        context.droppedKeys.add(key);
        dropped.push({entityId: feature.properties.entityId, field, value});
      }
      continue;
    }
    properties[field] = value;
  }
}

function endNodesForSegment(feature, segment, nodesByCoordinate) {
  const startNodeId = segment.startIndex === 0 && feature.properties.startNode !== undefined
    ? String(feature.properties.startNode)
    : nodesByCoordinate.get(JSON.stringify(segment.coordinates[0]));
  const endNodeId = segment.endIndex === feature.geometry.coordinates.length - 1
    && feature.properties.endNode !== undefined
    ? String(feature.properties.endNode)
    : nodesByCoordinate.get(JSON.stringify(segment.coordinates.at(-1)));
  return {startNodeId, endNodeId};
}

export function roadParts(feature, context) {
  const {interior, junctions, roadIndex, droppedFields} = context;
  const coordinates = feature.geometry.coordinates;
  const nodesByCoordinate = new Map();
  for (const interiorPlan of interior.plans) {
    nodesByCoordinate.set(JSON.stringify(interiorPlan.coordinate), interiorPlan.nodeId);
  }

  const splitIndexes = [...new Set(interior.plans
    .flatMap(interiorPlan => interiorPlan.roadIndexes.includes(roadIndex)
      ? [coordinates.findIndex(position => samePosition(position, interiorPlan.coordinate))]
      : []))]
    .filter(index => index > 0 && index < coordinates.length - 1)
    .sort((first, second) => first - second);
  const segments = splitIndexes.length === 0
    ? [{coordinates, startIndex: 0, endIndex: coordinates.length - 1}]
    : splitCoordinates(coordinates, splitIndexes);
  const roadId = feature.properties.entityId;
  const orderedSegments = turnEndOrder(feature, segments, context.restrictions);
  const partNumbers = partNumbersForSegments(feature, orderedSegments);

  return orderedSegments.map((segment, index) => {
    const properties = {entityId: roadId, entityVersion: feature.properties.entityVersion};
    if (segments.length > 1 || feature.properties.entityPart !== undefined) {
      properties.entityPart = partNumbers[index];
    }
    copiedProperties(feature, context, properties, droppedFields);
    if (context.pathClass !== undefined) properties.pathClass = context.pathClass;
    if (context.streetEntityId !== undefined) properties.streetEntityId = context.streetEntityId;
    const {startNodeId, endNodeId} = endNodesForSegment(feature, segment, nodesByCoordinate);
    for (const [field, nodeId] of [['startNode', startNodeId], ['endNode', endNodeId]]) {
      if (nodeId !== undefined && junctions.has(nodeId)) properties[field] = `node/${nodeId}`;
    }
    return {type: 'Feature', geometry: {type: 'LineString', coordinates: segment.coordinates}, properties};
  });
}
