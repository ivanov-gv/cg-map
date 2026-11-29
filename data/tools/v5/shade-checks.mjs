// The version-5 shade rule shared by the shade seeder and the file checker. The green areas and the shades are passed
// separately here because the seeder validates its new shades before #514 merges them into surface.geojson.
import {readContract} from '../contracts.mjs';
import {validateSourceEntities} from '../entity-identity.mjs';
import {geometryIsWithin} from './geometry.mjs';

function requireCondition(condition, message) {
  if (!condition) throw new Error(`validateShadeFeatures: ${message}`);
}

// The link pattern and the shade kind come from the selected version-5 rules, not a local copy.
function loadSurfaceRules(contractsDirectory) {
  const rules = readContract(contractsDirectory, 'editor-layers.json').bundleRules?.['5'];
  requireCondition(rules, 'editor-layers.json has no version-5 rule set');
  const surface = rules.layers?.['surface.geojson'];
  requireCondition(surface, 'version-5 rules have no surface.geojson layer');
  requireCondition(surface.properties?.kind?.enum?.includes('shade'), 'version-5 surface rules refuse the shade kind');
  const linkPattern = surface.properties?.greenAreaEntityId?.pattern;
  requireCondition(typeof linkPattern === 'string', 'greenAreaEntityId has no contract pattern');
  return new RegExp(linkPattern);
}

function greenAreasByEntityId(land, greenKinds) {
  requireCondition(
    Array.isArray(greenKinds) && greenKinds.length > 0,
    'greenKinds must list the reviewed land kinds'
  );
  const allowedGreenKinds = new Set(greenKinds);
  return new Map(land.features.filter(feature => allowedGreenKinds.has(feature?.properties?.kind)).map(feature =>
    [feature.properties.entityId, feature]));
}

// Checks one shade array against its green areas: identity, kind, link, one shade per area and exact containment.
export function validateShadeFeatures(features, land, {contractsDirectory, greenKinds}) {
  requireCondition(contractsDirectory, 'a contracts directory is required');
  const linkPattern = loadSurfaceRules(contractsDirectory);
  const collection = {type: 'FeatureCollection', entitySchemaVersion: 1, features};
  validateSourceEntities(collection, {label: 'shades', contractsDirectory});
  const greenAreas = greenAreasByEntityId(land, greenKinds);
  const linkedAreas = new Set();

  for (const [index, feature] of features.entries()) {
    const label = `shade feature ${index}`;
    const properties = feature?.properties ?? {};
    requireCondition(feature?.type === 'Feature', `${label}: expected a Feature`);
    requireCondition(feature.geometry?.type === 'MultiPolygon', `${label}: shade geometry must be MultiPolygon`);
    requireCondition(properties.kind === 'shade', `${label}: wrong kind`);
    requireCondition(
      typeof properties.greenAreaEntityId === 'string' && linkPattern.test(properties.greenAreaEntityId),
      `${label}: invalid greenAreaEntityId`
    );
    const greenAreaEntityId = properties.greenAreaEntityId;
    requireCondition(
      greenAreas.has(greenAreaEntityId),
      `${label}: greenAreaEntityId ${greenAreaEntityId} has no green area in surface.geojson`
    );
    requireCondition(
      geometryIsWithin(feature.geometry, greenAreas.get(greenAreaEntityId).geometry),
      `${label}: shade geometry is outside greenAreaEntityId ${greenAreaEntityId}`
    );
    requireCondition(
      !linkedAreas.has(greenAreaEntityId),
      `${label}: at most one shade per green area: ${greenAreaEntityId}`
    );
    linkedAreas.add(greenAreaEntityId);
  }

  return {
    status: 'passed',
    checkedFeatures: features.length,
    checkedLinks: linkedAreas.size,
    rules: 'editor-layers.json bundleRules.5 surface.geojson, source entity identity and green area containment'
  };
}
