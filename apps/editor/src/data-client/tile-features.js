// How the published map holds the sources: as tiles, with one source layer for each file, and with labels in layers of
// their own. An edited object that is drawn from these features looks as it will once a release builds tiles from it.

// Data names each canonical document's archive source layer after the document: green-areas.geojson → green_areas.
export const sourceLayerOf = filename => filename.replace(/\.geojson$/, '').replaceAll('-', '_');

// An area stores where its label goes. The tiles hold that place as a shape of its own.
const labelLayers = [
  {property: 'labelPoint', type: 'Point', sourceLayer: 'label_points'},
  {property: 'labelLine', type: 'LineString', sourceLayer: 'label_lines'}
];

const labelFeatures = ({properties}) =>
  labelLayers
    .filter(({property}) => properties[property])
    .map(({property, type, sourceLayer}) => ({
      sourceLayer,
      feature: {type: 'Feature', geometry: {type, coordinates: properties[property]}, properties}
    }));

const nameFields = ['name', 'name:en'];

// The tiles name a road after its street, because only the street states a name.
function withStreetNames(properties, streetOf) {
  const street = properties.streetEntityId ? streetOf(properties.streetEntityId) : null;
  if (!street) return properties;
  const names = nameFields.filter(field => street[field]).map(field => [field, street[field]]);
  return {...properties, ...Object.fromEntries(names)};
}

// What the tiles would hold of a source feature, as [{sourceLayer, feature}]. streetOf gives the facts of a street by its
// identity, or null. The facts that the tiles leave out may stay, because map-core reads none of them.
export function tileFeaturesOf({filename, feature}, streetOf) {
  if (!feature.geometry) return [];
  const shape = {...feature, properties: withStreetNames(feature.properties, streetOf)};
  return [{sourceLayer: sourceLayerOf(filename), feature: shape}, ...labelFeatures(feature)];
}
