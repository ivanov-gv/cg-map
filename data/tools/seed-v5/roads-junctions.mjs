// Builds junction Points only where a stored road node, level or turn rule states a fact. Unconvertible nodes leave a
// named report item carrying every fact the version-5 file would lose.
import {roadNodeDecisionsFileName} from './roads-decisions.mjs';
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

function decisionSummary(decision) {
  const {author, decidedAt, entityId, outcome, reason, sourceIssue} = decision;
  return {author, decidedAt, entityId, outcome, reason, sourceIssue};
}

function decisionReason(decision) {
  return `owner decision on ${decision.sourceIssue} (${decision.decidedAt}): ${decision.reason}`;
}

function omittedByDecision(feature, decision) {
  return {
    ...unconvertedNode(feature, decisionReason(decision)),
    decision: decisionSummary(decision)
  };
}

function roadEndLevelsAtJunction(roadSource, roadIndexes) {
  return roadIndexes.map(index => {
    const feature = roadSource.roads[index];
    return {entityId: feature.properties.entityId, endLevel: roadLevel(feature.properties)};
  });
}

function appliedLevelDecision(decision, roadSource, roadIndexes) {
  const endLevels = roadEndLevelsAtJunction(roadSource, roadIndexes);
  return {
    ...decisionSummary(decision),
    level: decision.level,
    roadEndLevelsAtJunction: endLevels,
    roadsAtDifferentLevel: endLevels
      .filter(entry => entry.endLevel !== decision.level)
      .map(entry => entry.entityId)
  };
}

function levelDetail(roadSource, roadIndexes) {
  return roadEndLevelsAtJunction(roadSource, roadIndexes)
    .map(entry => `${entry.entityId}=${entry.endLevel}`)
    .join(', ');
}

export function interiorNodePlans(roadSource, decisions = new Map()) {
  const plans = [];
  const unconverted = [];
  const applied = [];
  const usedDecisions = new Set();

  for (const feature of roadSource.roadNodes) {
    const nodeId = String(feature.properties.entityId).replace(/^node\//u, '');
    if (roadSource.roadEndNodeIds.has(nodeId)) continue;
    const decision = decisions.get(`node/${nodeId}`);
    if (decision) usedDecisions.add(`node/${nodeId}`);
    const coordinate = feature.geometry.coordinates;
    const roadIndexes = roadSource.roadVertexIndexes.get(JSON.stringify(coordinate)) ?? [];

    if (decision?.outcome === 'omit-from-published-map') {
      unconverted.push(omittedByDecision(feature, decision));
      applied.push(decisionSummary(decision));
      continue;
    }

    if (roadIndexes.length === 0) {
      requireFact(
        decision?.outcome !== 'set-junction-level',
        `node/${nodeId} has a level decision but no road ends there`
      );
      const nearest = nearestRoadSegment(roadSource, coordinate);
      unconverted.push(unconvertedNode(
        feature,
        `no road vertex at ${JSON.stringify(coordinate)}; a junction must be where a road ends`,
        `nearest is ${nearest.entityId} ${nearest.metres} m away`
      ));
      continue;
    }

    const levels = new Set(roadIndexes.map(index => roadLevel(roadSource.roads[index].properties)));
    if (levels.size > 1 && decision?.outcome !== 'set-junction-level') {
      unconverted.push(unconvertedNode(
        feature,
        'conflicting road levels',
        `roads at the node differ (${levelDetail(roadSource, roadIndexes)}); a junction stores one level`
      ));
      continue;
    }

    const isDecisionLevel = decision?.outcome === 'set-junction-level';
    const level = isDecisionLevel ? decision.level : [...levels][0];
    plans.push({
      hasStatedLevel: isDecisionLevel,
      level: isDecisionLevel || level !== 0 ? level : undefined,
      nodeId,
      feature,
      coordinate,
      roadIndexes
    });
    if (isDecisionLevel) {
      applied.push(appliedLevelDecision(decision, roadSource, roadIndexes));
    }
  }
  for (const entityId of decisions.keys()) {
    requireFact(usedDecisions.has(entityId), `${roadNodeDecisionsFileName}: decision for ${entityId} was not applied`);
  }
  return {plans, unconverted, applied};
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
    const hasInteriorLevel = interiorPlan?.level !== undefined || interiorPlan?.hasStatedLevel === true;
    if (hasInteriorLevel && junctionPlan.facts.level === undefined) {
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
