import fs from 'node:fs';
import path from 'node:path';

function requireDecision(condition, message) {
  if (!condition) throw new Error(message);
}

// Parse the shared owner metadata, then let each layer validate its own outcome fields.
export function parseOwnerDecisionLedger(ledger, filename, validateSpecificDecision) {
  requireDecision(ledger?.version === 1, `${filename}: unsupported version`);
  requireDecision(Array.isArray(ledger.decisions), `${filename}: decisions must be an array`);

  const decisions = new Map();
  for (const decision of ledger.decisions) {
    requireDecision(
      typeof decision?.entityId === 'string' && decision.entityId.trim().length > 0,
      `${filename}: a decision needs an entityId`
    );
    requireDecision(!decisions.has(decision.entityId), `${filename}: duplicate decision for ${decision.entityId}`);
    requireDecision(
      typeof decision.author === 'string' && decision.author.trim().length > 0,
      `${filename}: ${decision.entityId} needs an author`
    );
    requireDecision(
      typeof decision.reason === 'string' && decision.reason.trim().length > 0,
      `${filename}: ${decision.entityId} needs a reason`
    );
    requireDecision(
      typeof decision.sourceIssue === 'string' && /^#\d+$/u.test(decision.sourceIssue),
      `${filename}: ${decision.entityId} needs a source issue such as #515`
    );
    requireDecision(
      typeof decision.decidedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(decision.decidedAt),
      `${filename}: ${decision.entityId} needs a decidedAt date`
    );
    validateSpecificDecision(decision);
    decisions.set(decision.entityId, decision);
  }
  return decisions;
}

// Read a reviewed JSON ledger and validate it with the same shared rules as in-memory fixture ledgers.
export function readOwnerDecisionLedger(sourceDirectory, filename, validateSpecificDecision) {
  const ledgerPath = path.join(sourceDirectory, filename);
  const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  return parseOwnerDecisionLedger(ledger, filename, validateSpecificDecision);
}

// A ledger target must still identify a feature in the source layer it was reviewed against.
export function validateOwnerDecisionTargets(decisions, features, filename, sourceFilename) {
  const knownIds = new Set(features.map(feature => feature.properties.entityId));
  for (const entityId of decisions.keys()) {
    requireDecision(
      knownIds.has(entityId),
      `${filename}: decision names ${entityId}, which is not in ${sourceFilename}`
    );
  }
}