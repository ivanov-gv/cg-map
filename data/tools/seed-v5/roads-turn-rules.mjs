// Turns today's turn restrictions into Point features. A link names one entityId and selects every part of that
// object, so a road split at a junction can still be the from, to or via way of a turn rule.
import {roadEnds, viaChainOpenEnds} from './roads-source.mjs';
import {requireFact, samePosition} from './roads-shared.mjs';

function matchingViaNodeEnd(feature, viaNodeIds) {
  return roadEnds(feature).find(end => viaNodeIds.includes(`node/${end.nodeId}`)) ?? null;
}

function matchingViaWayEnd(feature, openEnds) {
  if (openEnds === null) return null;
  return roadEnds(feature).find(end =>
    openEnds.some(openEnd => samePosition(openEnd.coordinate, end.coordinate))
  ) ?? null;
}

function restrictionEnds(source, restriction, viaNodeIds, openEnds) {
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
    const ends = restrictionEnds(source, restriction, viaNodeIds, openEnds);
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
  return {plans};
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
