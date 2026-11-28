// Turns today's turn restrictions into Point features. A link names a road by entityId only, and the Editor keeps the
// last feature of a repeated identity, so the split part reaching the turn is written last. A road required at both
// ends, or used as a via way, cannot do that and stays whole with a report.
import {roadEnds, viaChainOpenEnds} from './roads-source.mjs';
import {requireFact, samePosition} from './roads-shared.mjs';

function recordEndRequirement(requirements, conflicts, roadId, end) {
  const previous = requirements.get(roadId);
  if (previous === undefined) requirements.set(roadId, end);
  else if (previous !== end) conflicts.add(roadId);
}

function matchingViaNodeEnd(feature, viaNodeIds) {
  return roadEnds(feature).find(end => viaNodeIds.includes(`node/${end.nodeId}`)) ?? null;
}

function matchingViaWayEnd(feature, openEnds) {
  if (openEnds === null) return null;
  return roadEnds(feature).find(end =>
    openEnds.some(openEnd => samePosition(openEnd.coordinate, end.coordinate))
  ) ?? null;
}

function restrictionEnds(source, restriction, viaNodeIds, openEnds, requirements, conflicts) {
  const ends = [];
  for (const field of ['from', 'to']) {
    const roadId = `way/${restriction[field]}`;
    const road = source.roadByEntityId.get(roadId)?.feature;
    requireFact(road, `${restriction.entityId}: ${roadId} is missing from roads.geojson`);
    const matchingEnd = viaNodeIds.length > 0
      ? matchingViaNodeEnd(road, viaNodeIds)
      : matchingViaWayEnd(road, openEnds);
    requireFact(
      matchingEnd !== null,
      `${restriction.entityId}: ${field} road ${roadId} does not meet the via links`
    );
    recordEndRequirement(requirements, conflicts, roadId, matchingEnd.end);
    ends.push({roadId, matchingEnd});
  }
  return ends;
}

function turnJunction(source, restriction, viaNodeIds, ends) {
  const nodeId = viaNodeIds.length > 0
    ? viaNodeIds[0].replace(/^node\//u, '')
    : ends[0].matchingEnd.nodeId;
  requireFact(nodeId !== undefined, `${restriction.entityId}: no junction for its turn`);
  const coordinate = source.nodeCoordinates.get(nodeId);
  const level = source.levelsByNodeId.get(nodeId);
  requireFact(coordinate !== undefined, `${restriction.entityId}: node/${nodeId} has no stored position`);
  requireFact(level !== undefined, `${restriction.entityId}: no stored level at node/${nodeId}`);
  return {nodeId, coordinate, level};
}

export function restrictionPlans(source) {
  const plans = [];
  const requirements = new Map();
  const conflicts = new Set();
  const viaWayRoadIds = new Set();

  for (const restriction of source.restrictions) {
    const viaNodeIds = (restriction.viaNodes ?? []).map(nodeId => `node/${nodeId}`);
    const viaWayIds = (restriction.viaWays ?? []).map(wayId => `way/${wayId}`);
    const viaWays = viaWayIds.map(id => source.roadByEntityId.get(id)?.feature);
    requireFact(viaWays.every(Boolean), `${restriction.entityId}: a via way is missing from roads.geojson`);
    const openEnds = viaWays.length > 0 ? viaChainOpenEnds(viaWays) : null;
    requireFact(
      viaWays.length === 0 || openEnds !== null,
      `${restriction.entityId}: via ways do not form one chain`
    );
    for (const roadId of viaWayIds) viaWayRoadIds.add(roadId);
    const ends = restrictionEnds(source, restriction, viaNodeIds, openEnds, requirements, conflicts);
    const junction = turnJunction(source, restriction, viaNodeIds, ends);
    plans.push({
      entityId: restriction.entityId,
      entityVersion: restriction.entityVersion,
      restriction: restriction.restriction,
      fromId: ends[0].roadId,
      toId: ends[1].roadId,
      viaNodeIds,
      viaWayIds,
      ...junction
    });
  }
  const unsplittableRoadIds = new Set([...conflicts, ...viaWayRoadIds]);
  return {plans, requirements, conflicts, viaWayRoadIds, unsplittableRoadIds};
}

export function restrictionFeatures(plans) {
  return plans.map(plan => {
    const properties = {
      entityId: plan.entityId,
      entityVersion: plan.entityVersion,
      kind: 'restriction',
      restriction: plan.restriction,
      from: plan.fromId,
      to: plan.toId,
      viaNodes: plan.viaNodeIds.length > 0 ? plan.viaNodeIds : undefined,
      viaWays: plan.viaWayIds.length > 0 ? plan.viaWayIds : undefined
    };
    for (const field of ['viaNodes', 'viaWays']) {
      if (properties[field] === undefined) delete properties[field];
    }
    return {
      type: 'Feature',
      geometry: {type: 'Point', coordinates: plan.coordinate},
      properties
    };
  });
}
