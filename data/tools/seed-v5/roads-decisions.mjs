// Loads reviewed answers to road-node questions the OSM facts cannot settle. Nothing here changes a road's own level.
import {readOwnerDecisionLedger, validateOwnerDecisionTargets} from './owner-decisions.mjs';
import {requireFact} from './roads-shared.mjs';

export const roadNodeDecisionsFileName = 'road-node-decisions.json';
const outcomes = new Set(['set-junction-level', 'omit-from-published-map']);

function checkDecision(decision) {
  requireFact(
    typeof decision?.entityId === 'string' && /^node\/\d+$/u.test(decision.entityId),
    `${roadNodeDecisionsFileName}: a decision needs a node/N entityId`
  );
  requireFact(
    outcomes.has(decision.outcome),
    `${roadNodeDecisionsFileName}: ${decision.entityId} has unsupported outcome ${decision.outcome}`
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
}

// Refuses malformed or duplicate entries before a seeder writes anything.
export function readRoadNodeDecisions(sourceDirectory) {
  return readOwnerDecisionLedger(sourceDirectory, roadNodeDecisionsFileName, checkDecision);
}

// A decision whose node is gone from the source is stale, not a silent no-op.
export function validateDecisionTargets(decisions, roadSource) {
  validateOwnerDecisionTargets(decisions, roadSource.roadNodes, roadNodeDecisionsFileName, 'road-nodes.geojson');
}
