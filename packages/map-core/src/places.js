import {installPlaceIcons} from './poi-icons.js';
import {createCanonicalEntityResolver} from './canonical-entities.js';
import {markerKeys, buildPlaceMarkers, placeBands, placeLayers} from './place-visibility.js';
import {placeColors} from './palette.js';

// Returns the lowest numeric part key, or undefined if entity has no parts.
function lowestPartKey(entity) {
  if (!entity.parts) return undefined;
  let lowest;
  for (const partKey of Object.keys(entity.parts)) {
    const partNum = Number(partKey);
    if (Number.isInteger(partNum) && partNum >= 0 && (lowest === undefined || partNum < lowest)) {
      lowest = partNum;
    }
  }
  return lowest;
}

// Installs POI markers from catalog entities' iconPoint. One instance per map;
// applications still own search, cards and below-threshold edit overlays.
export function installPlaces(map, input, config) {
  const resolver = createCanonicalEntityResolver(input, config);
  const directory = [];
  for (const entity of input.entities) {
    if (!entity.iconPoint) continue;
    // Resolve root first. If no roles and entity has parts, the catalog guarantees
    // an unshared role is present in every part, so use the lowest part key.
    const rootResolved = resolver.resolve(entity.entityId);
    let resolved = rootResolved;
    if (!resolved.roles.length) {
      const partKey = lowestPartKey(entity);
      if (partKey !== undefined) {
        resolved = resolver.resolve(entity.entityId, partKey);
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