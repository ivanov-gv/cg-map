// Seeds version-5 transport-stops.geojson from today's static ePodgorica snapshot. Route lines and the side of the road
// were derived for the old shape and are not copied: a stop keeps only its identity, coordinates, names and stop ID.
import {readContract} from '../contracts.mjs';
import {collectionOf, copyStoredProperties} from './merged-shared.mjs';
import {validateV5Layer} from './merged-validation.mjs';

const filename = 'transport-stops.geojson';

function requireCondition(condition, message) {
  if (!condition) throw new Error(`seedStops: ${message}`);
}

export function buildStops(sources, {contractsDirectory} = {}) {
  requireCondition(contractsDirectory, 'a contracts directory is required');
  const rules = readContract(contractsDirectory, 'editor-layers.json').bundleRules['5'].layers[filename];
  requireCondition(rules, `${filename} has no version-5 rules`);
  const features = sources.transportStops.features.map(feature => ({
    type: 'Feature',
    geometry: feature.geometry,
    properties: copyStoredProperties(feature.properties, rules)
  }));
  return {
    collection: collectionOf(features),
    report: {inputs: {stops: sources.transportStops.features.length}, outputs: {stops: features.length}}
  };
}

export function validateSeededStops(collection, contractsDirectory) {
  return validateV5Layer(collection, filename, contractsDirectory, {uniqueFields: ['stopId']});
}

export function seedStops(sources, options = {}) {
  const {collection, report} = buildStops(sources, options);
  report.validation = validateSeededStops(collection, options.contractsDirectory);
  return {collection, report};
}
