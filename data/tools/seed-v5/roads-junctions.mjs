// Builds junction Points only where a stored road node, level or turn rule states a fact. Unconvertible nodes leave a
// named report item carrying every fact the version-5 file would lose.
import {nearestRoadSegment} from './roads-source.mjs';
import {
  contentVersion,
  junctionFacts,
  requireFact,
  roadLevel,
  samePosition,
  sourceFacts
} from './roads-shared.mjs';

function unconvertedNode(feature, reason, detail) {
  return {
    entityId: feature.properties.entityId,
    kind: feature.properties.kind,
    position: feature.geometry.coordinates,
    reason: detail === undefined ? reason : `${reason} (${detail})`,
    'facts lost': sourceFacts(feature)
  };
}

function turnRuleReason(feature, roadIds, restrictions) {
  const conflictedIds = roadIds.filter(roadId => restrictions.conflicts.has(roadId));
  if (conflictedIds.length > 0) {
    return `turn rules require both ends of one road identity ${conflictedIds.join(', ')}; ` +
      'from/to name entityId only and cannot select an entityPart';
  }
  const viaWayIds = roadIds.filter(roadId => restrictions.viaWayRoadIds.has(roadId));
  return `a turn rule names via way ${viaWayIds.join(', ')} by entityId at ${feature.properties.entityId}; ` +
    'viaWays cannot select an entityPart, so the way stays whole';
}

function levelDetail(roadSource, roadIndexes) {
  return roadIndexes.map(index => {
    const feature = roadSource.roads[index];
    return `${feature.properties.entityId}=${roadLevel(feature.properties)}`;
  }).join(', ');
}

export function interiorNodePlans(roadSource, unsplittableRoadIds, restrictions) {
  const plans = [];
  const unconverted = [];

  for (const feature of roadSource.roadNodes) {
    const nodeId = String(feature.properties.entityId).replace(/^node\//u, '');
    if (roadSource.roadEndNodeIds.has(nodeId)) continue;
    const coordinate = feature.geometry.coordinates;
    const roadIndexes = roadSource.roadVertexIndexes.get(JSON.stringify(coordinate)) ?? [];

    if (roadIndexes.length === 0) {
      const nearest = nearestRoadSegment(roadSource, coordinate);
      unconverted.push(unconvertedNode(
        feature,
        `no road vertex at ${JSON.stringify(coordinate)}; a junction must be where a road ends`,
        `nearest is ${nearest.entityId} ${nearest.metres} m away`
      ));
      continue;
    }

    const roadIds = roadIndexes.map(index => roadSource.roads[index].properties.entityId);
    const splittable = roadIndexes.filter(index =>
      !unsplittableRoadIds.has(roadSource.roads[index].properties.entityId)
    );
    if (splittable.length === 0) {
      unconverted.push(unconvertedNode(
        feature,
        'road kept whole for turn rules',
        turnRuleReason(feature, roadIds, restrictions)
      ));
      continue;
    }

    const levels = new Set(splittable.map(index => roadLevel(roadSource.roads[index].properties)));
    if (levels.size > 1) {
      unconverted.push(unconvertedNode(
        feature,
        'conflicting road levels',
        `roads at the node differ (${levelDetail(roadSource, splittable)}); a junction stores one level`
      ));
      continue;
    }

    const level = [...levels][0];
    plans.push({
      nodeId,
      feature,
      coordinate,
      roadIndexes: splittable,
      level: level === 0 ? undefined : level
    });
  }
  return {plans, unconverted};
}

function ensureJunction(plannedJunctions, nodeId, coordinate, origin) {
  const key = String(nodeId);
  const existing = plannedJunctions.get(key);
  if (!existing) {
    const junctionPlan = {nodeId: key, coordinate, origin, sources: [], facts: {}};
    plannedJunctions.set(key, junctionPlan);
    return junctionPlan;
  }
  requireFact(
    samePosition(existing.coordinate, coordinate),
    `node/${key} has two positions: ${JSON.stringify(existing.coordinate)} (${existing.origin}) ` +
      `and ${JSON.stringify(coordinate)} (${origin})`
  );
  return existing;
}

function noteSource(junctionPlan, label, version) {
  junctionPlan.sources.push(`${label}@${version}`);
}

function addRoadNodeFacts(roadSource, plannedJunctions, interiorNodeIds) {
  for (const feature of roadSource.roadNodes) {
    const nodeId = String(feature.properties.entityId).replace(/^node\//u, '');
    const isInterior = interiorNodeIds.has(nodeId);
    if (!roadSource.roadEndNodeIds.has(nodeId) && !isInterior) continue;
    const junctionPlan = ensureJunction(
      plannedJunctions,
      nodeId,
      feature.geometry.coordinates,
      `road node ${feature.properties.entityId}`
    );
    junctionPlan.nodeVersion = feature.properties.entityVersion;
    junctionPlan.facts.junctionKind = feature.properties.kind;
    for (const field of junctionFacts) {
      if (field === 'junctionKind' || field === 'level') continue;
      if (feature.properties[field] !== undefined) junctionPlan.facts[field] = feature.properties[field];
    }
    noteSource(junctionPlan, feature.properties.entityId, feature.properties.entityVersion);
  }
}

export function junctionPlans(roadSource, restrictions, interiorNodes) {
  const plannedJunctions = new Map();
  const interiorNodeIds = new Set(interiorNodes.plans.map(interiorPlan => interiorPlan.nodeId));

  addRoadNodeFacts(roadSource, plannedJunctions, interiorNodeIds);
  for (const [nodeId, level] of roadSource.levelsByNodeId) {
    if (level === 0) continue;
    const junctionPlan = ensureJunction(
      plannedJunctions, nodeId, roadSource.nodeCoordinates.get(nodeId), `level of node/${nodeId}`
    );
    noteSource(junctionPlan, `level:${nodeId}`, level);
  }
  for (const restriction of restrictions.plans) {
    const junctionPlan = ensureJunction(
      plannedJunctions, restriction.nodeId, restriction.coordinate, restriction.entityId
    );
    junctionPlan.facts.level = restriction.level;
    noteSource(junctionPlan, restriction.entityId, restriction.entityVersion);
  }
  for (const junctionPlan of plannedJunctions.values()) {
    const sourceLevel = roadSource.levelsByNodeId.get(junctionPlan.nodeId);
    if (sourceLevel !== undefined && junctionPlan.facts.level === undefined) {
      junctionPlan.facts.level = sourceLevel;
    }
    const interiorPlan = interiorNodes.plans.find(candidate => candidate.nodeId === junctionPlan.nodeId);
    if (interiorPlan?.level !== undefined && junctionPlan.facts.level === undefined) {
      junctionPlan.facts.level = interiorPlan.level;
    }
  }
  return plannedJunctions;
}

export function junctionFeature(junctionPlan) {
  const properties = {
    entityId: `node/${junctionPlan.nodeId}`,
    entityVersion: junctionPlan.nodeVersion ?? contentVersion({
      entityId: `node/${junctionPlan.nodeId}`,
      position: junctionPlan.coordinate,
      facts: junctionPlan.facts,
      sources: [...junctionPlan.sources].sort()
    }),
    kind: 'junction',
    ...junctionPlan.facts
  };
  return {
    type: 'Feature',
    geometry: {type: 'Point', coordinates: junctionPlan.coordinate},
    properties
  };
}
