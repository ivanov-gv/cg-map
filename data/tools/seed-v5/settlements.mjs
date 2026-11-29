// Seeds version-5 settlements.geojson from today's points, areas and reviewed owner decisions.
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readContract} from '../contracts.mjs';
import {collectionOf, copyStoredProperties, featureId} from './merged-shared.mjs';
import {validateV5Layer} from './merged-validation.mjs';
import {parseOwnerDecisionLedger, validateOwnerDecisionTargets} from './owner-decisions.mjs';
import {contentVersion, requireFact} from './roads-shared.mjs';
import {localSettlementEntityId} from './settlement-identity.mjs';

const filename = 'settlements.geojson';
const settlementDecisionFilename = 'settlement-decisions.json';
const decisionOutcomes = new Set(['new-settlement-point', 'link-existing-settlement']);
const placeValues = new Set(['city', 'town', 'village', 'hamlet', 'suburb', 'quarter', 'neighbourhood']);
const representativePointsScript = fileURLToPath(new URL('./settlement-points.py', import.meta.url));

function unconvertedArea(feature, reason, lost) {
  return {
    entityId: featureId(feature),
    kind: 'settlement-area',
    reason,
    'facts lost': lost
  };
}

function areaFacts(feature) {
  const {entityId, entityVersion, kind, settlementEntityId, name} = feature.properties;
  return {entityId, entityVersion, kind, settlementEntityId, name};
}

function validateSettlementDecision(decision) {
  requireFact(
    /^(way|relation)\/\d+$/u.test(decision.entityId),
    `${settlementDecisionFilename}: a decision needs a way/N or relation/N entityId`
  );
  requireFact(
    decisionOutcomes.has(decision.outcome),
    `${settlementDecisionFilename}: ${decision.entityId} has unsupported outcome ${decision.outcome}`
  );
  if (decision.outcome === 'new-settlement-point') {
    requireFact(
      typeof decision.name === 'string' && decision.name.trim().length > 0,
      `${settlementDecisionFilename}: ${decision.entityId} needs a name`
    );
    requireFact(
      placeValues.has(decision.place),
      `${settlementDecisionFilename}: ${decision.entityId} needs a supported place`
    );
    requireFact(
      decision.settlementEntityId === undefined,
      `${settlementDecisionFilename}: ${decision.entityId} creates a point, not an existing link`
    );
    return;
  }

  requireFact(
    typeof decision.settlementEntityId === 'string' &&
      /^((node|way|relation)\/[1-9][0-9]*|local:[0-9a-f-]{36})$/u.test(decision.settlementEntityId),
    `${settlementDecisionFilename}: ${decision.entityId} needs a settlementEntityId to link`
  );
  requireFact(
    decision.name === undefined && decision.place === undefined,
    `${settlementDecisionFilename}: ${decision.entityId} links an existing point and cannot set its facts`
  );
}

function representativePositions(areas, python) {
  if (areas.length === 0) return [];

  const geometries = areas.map(area => area.geometry);
  const output = execFileSync(python, [representativePointsScript], {
    input: JSON.stringify(geometries),
    encoding: 'utf8'
  });
  const positions = JSON.parse(output);
  requireFact(
    Array.isArray(positions) && positions.length === areas.length,
    'settlements: representative point count does not match the decided areas'
  );
  for (const [index, position] of positions.entries()) {
    requireFact(
      Array.isArray(position) && position.length === 2 && position.every(Number.isFinite) &&
        Math.abs(position[0]) <= 180 && Math.abs(position[1]) <= 90,
      `settlements: invalid representative point for ${featureId(areas[index])}`
    );
  }
  return positions;
}

function newSettlementFeature(area, decision, coordinates, rules) {
  const properties = {
    entityId: localSettlementEntityId(featureId(area)),
    kind: 'settlement',
    name: decision.name,
    place: decision.place,
    source: 'OpenStreetMap'
  };
  properties.entityVersion = contentVersion({...properties, position: coordinates});
  return {
    type: 'Feature',
    geometry: {type: 'Point', coordinates},
    properties: copyStoredProperties(properties, rules)
  };
}

function checkOneAreaPerSettlement(entries) {
  const owners = new Map();
  for (const {feature} of entries) {
    const {kind, settlementEntityId} = feature.properties;
    if (kind !== 'settlement-area') continue;
    const problem = owners.has(settlementEntityId)
      ? `${featureId(feature)}: a settlement has more than one area`
      : null;
    if (problem) throw new Error(problem);
    owners.set(settlementEntityId, true);
  }
}

// Apply every reviewed owner decision, then report any other area whose required link is absent or unresolved.
export function buildSettlements(sources, {contractsDirectory, python = 'python3'}) {
  const rules = readContract(contractsDirectory, 'editor-layers.json').bundleRules['5'].layers[filename];
  const ledger = sources.settlementDecisions ?? {version: 1, decisions: []};
  const decisions = parseOwnerDecisionLedger(ledger, settlementDecisionFilename, validateSettlementDecision);
  const areas = sources.settlementAreas.features;
  validateOwnerDecisionTargets(decisions, areas, settlementDecisionFilename, 'settlement-areas.geojson');

  const newPointAreas = areas.filter(area =>
    decisions.get(featureId(area))?.outcome === 'new-settlement-point'
  );
  const positions = representativePositions(newPointAreas, python);
  const positionsByAreaId = new Map(newPointAreas.map((area, index) => [featureId(area), positions[index]]));
  const features = sources.settlements.features.map(feature => ({
    type: 'Feature',
    geometry: feature.geometry,
    properties: copyStoredProperties(feature.properties, rules)
  }));
  const pointIds = new Set(features.map(feature => feature.properties.entityId));
  const unconverted = [];
  const appliedOwnerDecisions = [];

  for (const area of areas) {
    const areaId = featureId(area);
    const decision = decisions.get(areaId);
    if (decision) {
      const sourceLink = area.properties.settlementEntityId;
      let settlementEntityId;
      if (decision.outcome === 'new-settlement-point') {
        requireFact(
          sourceLink === undefined,
          `${settlementDecisionFilename}: ${areaId} already links a settlement point`
        );
        requireFact(
          decision.name === area.properties.name,
          `${settlementDecisionFilename}: ${areaId} decision name does not match the area's name`
        );
        const settlement = newSettlementFeature(area, decision, positionsByAreaId.get(areaId), rules);
        settlementEntityId = settlement.properties.entityId;
        requireFact(
          !pointIds.has(settlementEntityId),
          `${settlementDecisionFilename}: generated settlement identity ${settlementEntityId} already exists`
        );
        features.push(settlement);
        pointIds.add(settlementEntityId);
      } else {
        settlementEntityId = decision.settlementEntityId;
        requireFact(
          sourceLink === undefined || sourceLink === settlementEntityId,
          `${settlementDecisionFilename}: ${areaId} source link conflicts with the reviewed decision`
        );
        requireFact(
          pointIds.has(settlementEntityId),
          `${settlementDecisionFilename}: ${areaId} links to missing settlement ${settlementEntityId}`
        );
      }

      const areaProperties = {...area.properties, settlementEntityId};
      features.push({
        type: 'Feature',
        geometry: area.geometry,
        properties: copyStoredProperties(areaProperties, rules)
      });
      appliedOwnerDecisions.push({...decision, settlementEntityId});
      continue;
    }

    const link = area.properties.settlementEntityId;
    if (link === undefined) {
      unconverted.push(unconvertedArea(area, 'no settlementEntityId in source', areaFacts(area)));
      continue;
    }
    if (!pointIds.has(link)) {
      unconverted.push(unconvertedArea(area, `settlementEntityId ${link} does not exist in settlements.geojson`,
        areaFacts(area)));
      continue;
    }
    features.push({
      type: 'Feature',
      geometry: area.geometry,
      properties: copyStoredProperties(area.properties, rules)
    });
  }
  for (const entityId of decisions.keys()) {
    requireFact(
      appliedOwnerDecisions.some(decision => decision.entityId === entityId),
      `${settlementDecisionFilename}: decision for ${entityId} was not applied`
    );
  }

  const collection = collectionOf(features);
  const report = {
    inputs: {settlements: sources.settlements.features.length, settlementAreas: sources.settlementAreas.features.length},
    outputs: {
      settlements: features.filter(feature => feature.properties.kind === 'settlement').length,
      settlementAreas: features.filter(feature => feature.properties.kind === 'settlement-area').length
    },
    appliedOwnerDecisions,
    unconverted
  };
  return {collection, report};
}

export function validateSeededSettlements(collection, contractsDirectory) {
  return validateV5Layer(collection, filename, contractsDirectory, {checkCollection: checkOneAreaPerSettlement});
}

export function seedSettlements(sources, options) {
  const {collection, report} = buildSettlements(sources, options);
  report.validation = validateSeededSettlements(collection, options.contractsDirectory);
  return {collection, report};
}
