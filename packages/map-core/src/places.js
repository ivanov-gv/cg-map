import {installPlaceIcons} from './poi-icons.js';
import {createCanonicalEntityResolver} from './canonical-entities.js';
import {markerKeys, buildPlaceMarkers, placeBands, placeLayers} from './place-visibility.js';
import {placeColors} from './palette.js';

// Returns the first numeric part key (in ascending order) that has a role,
 // or undefined if entity has no parts or no part has a role.
 function firstPartWithRole(entity, resolver) {
   if (!entity.parts) return undefined;
   // Collect and sort numeric part keys
   const partKeys = Object.keys(entity.parts)
     .map(key => Number(key))
     .filter(num => Number.isInteger(num) && num >= 0)
     .sort((a, b) => a - b);
 
   for (const partKey of partKeys) {
     const resolved = resolver.resolve(entity.entityId, partKey);
     if (resolved.roles.length > 0) {
       return partKey;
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
    // Resolve root first. If no roles and entity has parts, resolve parts in
    // numeric order and use the first part that has a role.
    const rootResolved = resolver.resolve(entity.entityId);
    let resolved = rootResolved;
    if (!resolved.roles.length) {
      const partKey = firstPartWithRole(entity, resolver);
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