import {installPlaceIcons} from './poi-icons.js';
import {createCanonicalEntityResolver} from './canonical-entities.js';
import {markerKeys, buildPlaceMarkers, placeBands, placeLayers} from './place-visibility.js';
import {placeColors} from './palette.js';

// Installs stored icon placements and Point owner positions, joined to their canonical owners.
// One instance per map; applications still own search, cards and below-threshold edit overlays.
export function installPlaces(map, input, config) {
  const resolver = createCanonicalEntityResolver(input, config);
  const placements = [...(input.layers?.icon_points ?? [])];
  const placedIds = new Set(placements.map(placement => placement.properties.entityId));
  const entitiesById = new Map(input.entities.map(entity => [entity.entityId, entity]));
  for (const [layerName, features] of Object.entries(input.layers ?? {})) {
    if (['icon_points', 'label_points', 'label_lines'].includes(layerName)) continue;
    for (const feature of features) {
      const entityId = feature.properties?.entityId;
      if (feature.geometry?.type !== 'Point' || !entityId || placedIds.has(entityId)) continue;
      const entity = entitiesById.get(entityId);
      const ownerLayer = entity?.owner?.replace(/\.geojson$/, '').replaceAll('-', '_');
      if (ownerLayer !== layerName) continue;
      placements.push(feature);
      placedIds.add(entityId);
    }
  }
  const directory = placements.map(placement => {
    const entityPart = placement.properties.entityPart;
    const entity = resolver.resolve(placement.properties.entityId, entityPart);
    return {
      type: 'Feature',
      geometry: {type: 'Point', coordinates: entity.iconPoint},
      properties: {...entity.facts, entityId: entity.entityId, ...(entityPart === undefined ? {} : {entityPart}),
        role: entity.roles[0]?.value,
        visibilityLevel: entity.visibilityLevel}
    };
  }).filter(feature => feature.properties.role);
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
