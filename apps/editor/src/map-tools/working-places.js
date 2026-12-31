// The symbols of places as map-core would draw them after a release: those of the released map, with the edited places
// in their working state. One marker can stand for several places at one spot, so all markers are built again.
import {
  buildPlaceMarkers,
  createCanonicalEntityResolver,
  markerKeys,
  placeBands,
  placeLayers
} from '@ivanov-gv/map-core';

const placesFile = 'places.geojson';
const placesSource = 'places';
// map-core adds its place layers right below this one.
const layerAbovePlaces = 'road-labels';

// The symbol stands where the object stores it. A place that is a point and stores nothing is its own symbol.
function iconPointOf({filename, feature: {geometry, properties}}) {
  const isPointPlace = filename === placesFile && geometry?.type === 'Point';
  return properties.iconPoint ?? (isPointPlace ? geometry.coordinates : null);
}

// An entry as map-core lists its places, or null when nothing makes it one. map-core itself tells which of its facts does,
// and from which zoom that is drawn.
function placeAt(coordinates, {feature: {properties}}, visibilityConfig) {
  const entity = {entityId: properties.entityId, facts: properties, iconPoint: coordinates};
  const {roles, visibilityLevel} = createCanonicalEntityResolver({entities: [entity]}, visibilityConfig)
    .resolve(properties.entityId);
  if (roles.length === 0) return null;
  return {
    type: 'Feature',
    geometry: {type: 'Point', coordinates},
    // The symbol stands for the whole object, whichever part it was read from.
    properties: {...properties, entityPart: undefined, role: roles[0].value, visibilityLevel}
  };
}

// An object has one symbol, however many parts it is stored in, and the first part that is a place names it.
function listedPlace(partEntries, visibilityConfig) {
  const coordinates = partEntries.map(iconPointOf).find(Boolean);
  if (!coordinates) return null;
  return partEntries.map(entry => placeAt(coordinates, entry, visibilityConfig)).find(Boolean) ?? null;
}

// Places at one spot that show from different zooms need a layer for that combination, and an edit can bring a new one.
// It goes where map-core would have put it, and stays: without markers of its combination it draws nothing.
function addMissingLayers(map, directory, visibilityConfig) {
  const {names, icons} = placeLayers(placeBands(directory, visibilityConfig), visibilityConfig);
  let layerAbove = layerAbovePlaces;
  for (const layer of [...names, ...icons].reverse()) {
    if (!map.getLayer(layer.id)) map.addLayer(layer, layerAbove);
    layerAbove = layer.id;
  }
}

// releasedPlaces is the directory that installPlaces gives.
export function createWorkingPlaces({map, releasedPlaces, visibilityConfig}) {
  let areReleased = true;
  return {
    // editedObjects maps the identity of each edited object to the entries that it has now.
    show(editedObjects) {
      const untouched = releasedPlaces.filter(({properties}) => !editedObjects.has(properties.entityId));
      const edited = [...editedObjects.values()]
        .map(partEntries => listedPlace(partEntries, visibilityConfig))
        .filter(Boolean);
      const isReleased = untouched.length === releasedPlaces.length && edited.length === 0;
      if (isReleased && areReleased) return;
      areReleased = isReleased;
      const directory = [...untouched, ...edited];
      addMissingLayers(map, directory, visibilityConfig);
      const markers = buildPlaceMarkers(directory, markerKeys(directory));
      map.getSource(placesSource).setData({type: 'FeatureCollection', features: markers});
    }
  };
}
