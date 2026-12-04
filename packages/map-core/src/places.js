import {installPlaceIcons} from './poi-icons.js';
import {createCanonicalEntityResolver} from './canonical-entities.js';
import {markerKeys, buildPlaceMarkers, placeBands, placeLayers} from './place-visibility.js';
import {placeColors} from './palette.js';

// Installs only stored icon placements, joined to their canonical owners.
// One instance per map; applications still own search, cards and below-threshold edit overlays.
export function installPlaces(map, input, config) {
  const resolver = createCanonicalEntityResolver(input, config);
  const directory = (input.layers?.icon_points ?? []).map(placement => {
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
