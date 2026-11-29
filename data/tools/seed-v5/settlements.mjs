// Seeds version-5 settlements.geojson from today's settlement points and areas. An area without one existing linked
// point cannot pass the within-file rule, so it stays out of the file and is listed in the report.
import {readContract} from '../contracts.mjs';
import {collectionOf, copyStoredProperties, featureId} from './merged-shared.mjs';
import {validateV5Layer} from './merged-validation.mjs';

const filename = 'settlements.geojson';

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

// Convert everything the rules allow; report the areas whose required link is absent or unresolved.
export function buildSettlements(sources, {contractsDirectory}) {
  const rules = readContract(contractsDirectory, 'editor-layers.json').bundleRules['5'].layers[filename];
  const features = sources.settlements.features.map(feature => ({
    type: 'Feature',
    geometry: feature.geometry,
    properties: copyStoredProperties(feature.properties, rules)
  }));
  const pointIds = new Set(features.map(feature => feature.properties.entityId));
  const unconverted = [];

  for (const area of sources.settlementAreas.features) {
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

  const collection = collectionOf(features);
  const report = {
    inputs: {settlements: sources.settlements.features.length, settlementAreas: sources.settlementAreas.features.length},
    outputs: {
      settlements: features.filter(feature => feature.properties.kind === 'settlement').length,
      settlementAreas: features.filter(feature => feature.properties.kind === 'settlement-area').length
    },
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
