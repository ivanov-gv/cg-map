// Loads reviewed answers to road-node questions the OSM facts cannot settle. This ledger sits beside the extracted
// sources, like data/sources/editor-corrections.json: an entity ID names the upstream object, while the date, issue
// and reason say who decided what. Nothing here changes a road's own stored level.
import {readJson, requireFact} from './roads-shared.mjs';

export const roadNodeDecisionsFileName = 'road-node-decisions.json';
const outcomes = new Set(['set-junction-level', 'omit-from-published-map']);

function checkDecision(decision, seenIds) {
  requireFact(
    typeof decision?.entityId === 'string' && /^node\/\d+$/u.test(decision.entityId),
    `${roadNodeDecisionsFileName}: a decision needs a node/N entityId`
  );
  requireFact(
    !seenIds.has(decision.entityId),
    `${roadNodeDecisionsFileName}: duplicate decision for ${decision.entityId}`
  );
  requireFact(
    outcomes.has(decision.outcome),
    `${roadNodeDecisionsFileName}: ${decision.entityId} has unsupported outcome ${decision.outcome}`
  );
  requireFact(
    typeof decision.author === 'string' && decision.author.trim().length > 0,
    `${roadNodeDecisionsFileName}: ${decision.entityId} needs an author`
  );
  requireFact(
    typeof decision.reason === 'string' && decision.reason.trim().length > 0,
    `${roadNodeDecisionsFileName}: ${decision.entityId} needs a reason`
  );
  requireFact(
    typeof decision.sourceIssue === 'string' && /^#\d+$/u.test(decision.sourceIssue),
    `${roadNodeDecisionsFileName}: ${decision.entityId} needs a source issue such as #515`
  );
  requireFact(
    typeof decision.decidedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(decision.decidedAt),
    `${roadNodeDecisionsFileName}: ${decision.entityId} needs a decidedAt date`
  );
  if (decision.outcome === 'set-junction-level') {
    requireFact(
      Number.isInteger(decision.level),
      `${roadNodeDecisionsFileName}: ${decision.entityId} needs an integer level`
    );
  } else {
    requireFact(
      decision.level === undefined,
      `${roadNodeDecisionsFileName}: ${decision.entityId} leaves the map and cannot set a level`
    );
  }
  seenIds.add(decision.entityId);
}

// Refuses malformed or duplicate entries before a seeder writes anything.
export function readRoadNodeDecisions(sourceDirectory) {
  const ledger = readJson(sourceDirectory, roadNodeDecisionsFileName);
  requireFact(ledger?.version === 1, `${roadNodeDecisionsFileName}: unsupported version`);
  requireFact(Array.isArray(ledger.decisions), `${roadNodeDecisionsFileName}: decisions must be an array`);
  const decisions = new Map();
  const seenIds = new Set();
  for (const decision of ledger.decisions) {
    checkDecision(decision, seenIds);
    decisions.set(decision.entityId, decision);
  }
  return decisions;
}

// A decision whose node is gone from the source is stale, not a silent no-op.
export function validateDecisionTargets(decisions, roadSource) {
  const knownIds = new Set(roadSource.roadNodes.map(feature => feature.properties.entityId));
  for (const entityId of decisions.keys()) {
    requireFact(
      knownIds.has(entityId),
      `${roadNodeDecisionsFileName}: decision names ${entityId}, which is not in road-nodes.geojson`
    );
  }
}
