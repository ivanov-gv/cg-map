import {installPlaceIcons} from './poi-icons.js';
import {createCanonicalEntityResolver} from './canonical-entities.js';
import {markerKeys, buildPlaceMarkers, placeBands, placeLayers} from './place-visibility.js';
import {placeColors} from './palette.js';

const roleFields = ['amenity', 'shop', 'tourism', 'historic', 'craft', 'office', 'healthcare', 'man_made', 'leisure'];

// Returns the first part number that has a POI role, or undefined if none.
function firstPartWithRole(entity) {
  if (!entity.parts) return undefined;
  for (const [partKey, part] of Object.entries(entity.parts)) {
    const partNum = Number(partKey);
    if (Number.isInteger(partNum) && partNum >= 0) {
      const partFacts = part.facts ?? {};
      if (roleFields.some(field => typeof partFacts[field] === 'string' && partFacts[field].trim())) {
        return partNum;
      }
    }
  }
  return undefined;
}

// Installs POI markers from catalog entities' iconPoint. One instance per map;
// applications still own search, cards and below-threshold edit overlays.
export function installPlaces(map, input, config) {
  const resolver = createCanonicalEntityResolver(input, config);
  const directory = [];
  for (const entity of input.entities) {
    if (!entity.iconPoint) continue;
    // Check if entity has a role at root level, or in any part
    const rootResolved = resolver.resolve(entity.entityId);
    let resolved = rootResolved;
    if (!resolved.roles.length) {
      const partWithRole = firstPartWithRole(entity);
      if (partWithRole !== undefined) {
        resolved = resolver.resolve(entity.entityId, partWithRole);
      }
    }
    if (!resolved.roles.length) continue;
    directory.push({
      type: 'Feature',
      geometry: {type: 'Point', coordinates: resolved.iconPoint},
      properties: {...resolved.facts, entityId: resolved.entityId, role: resolved.roles[0]?.value,
        visibilityLevel: resolved.visibilityLevel, entityPart: resolved.entityPart}
    });
  }
  const markerKeysByEntityId = markerKeys(directory);
  installPlaceIcons(map, placeColors);
  const data = {
    type: 'FeatureCollection',
    features: buildPlaceMarkers(directory, markerKeysByEntityId)
  };
  map.addSource('places', {type: 'geojson', data, promoteId: 'markerKey'});
  const {names, icons} = placeLayers(placeBands(directory, config), config);
  for (const layer of [...names, ...icons]) map.addLayer(layer, 'road-labels');
  return {directory, resolver, layerIds: [...icons, ...names].map(layer => layer.id)};
}