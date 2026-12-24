// Draws applied edits as the map will show them once a release has them. The released tiles stay as they are: the edited
// objects are hidden in them and drawn again from their working state, with map-core's own layers. This is no rebuild, so
// below street scale, where the tiles simplify shapes and leave out minor roads, an edited object can show more detail.
import {tileFeaturesOf} from '../data-client/tile-features.js';
import {isSameJSON} from '../shared/json.js';
import {createWorkingPlaces} from './working-places.js';

const workingSource = 'editor-working';
const roadsFile = 'roads.geojson';

const isTileLayer = layer => layer['source-layer'] !== undefined;

const allOf = (...filters) => ['all', ...filters.filter(Boolean)];
const isNoneOf = entityIds => ['match', ['get', 'entityId'], entityIds, false, true];

// One of map-core's layers, reading the edited objects instead of the tiles. A GeoJSON source has no source layers, so
// each feature says which one it stands in, and the metadata tells what the layer draws to those who read the style.
export function workingLayer(layer) {
  const {'source-layer': sourceLayer, ...look} = layer;
  return {
    ...look,
    id: `${workingSource}-${layer.id}`,
    source: workingSource,
    metadata: {...layer.metadata, sourceLayer},
    filter: allOf(layer.filter, ['==', ['get', 'sourceLayer'], sourceLayer])
  };
}

// Each copy lies right above the layer that it copies, so an edited object is covered by what covers it on the map.
function installWorkingLayers(map, layers) {
  map.addSource(workingSource, {type: 'geojson', data: {type: 'FeatureCollection', features: []}});
  layers.forEach((layer, index) => {
    if (isTileLayer(layer)) map.addLayer(workingLayer(layer), layers[index + 1]?.id);
  });
}

// The objects that differ from the released map, as their identity → the entries that they have now, or none for one
// that was deleted. A road shows the name of its street, so it changes along with that.
function editedObjectsOf(session) {
  const edited = new Map();
  const add = (filename, {properties: {entityId}}) =>
    edited.set(entityId, session.entriesOfEntity(filename, entityId));
  for (const filename of session.changedFiles()) {
    for (const {before, after} of session.changes(filename)) add(filename, after ?? before);
  }
  if (!session.changedFiles().includes(roadsFile)) return edited;
  const roadsOfEditedStreets = session
    .workingEntries(roadsFile)
    .filter(({feature}) => edited.has(feature.properties.streetEntityId));
  for (const {feature} of roadsOfEditedStreets) add(roadsFile, feature);
  return edited;
}

function workingFeatures(editedObjects, session) {
  const streetOf = entityId => session.entriesOfEntity(roadsFile, entityId)[0]?.feature.properties ?? null;
  return [...editedObjects.values()]
    .flat()
    .flatMap(entry => tileFeaturesOf(entry, streetOf))
    .map(({sourceLayer, feature}) => ({...feature, properties: {...feature.properties, sourceLayer}}));
}

// releasedPlaces is the directory that installPlaces gives.
export function createWorkingMap({map, releasedPlaces, visibilityConfig}) {
  const {layers} = map.getStyle();
  const releasedLayers = layers.filter(isTileLayer);
  installWorkingLayers(map, layers);
  const places = createWorkingPlaces({map, releasedPlaces, visibilityConfig});
  let hiddenIds = [];

  // A new filter makes the map read its tiles again, so an unchanged one is left alone.
  function hideReleased(entityIds) {
    if (isSameJSON(entityIds, hiddenIds)) return;
    hiddenIds = entityIds;
    for (const {id, filter} of releasedLayers) {
      const hidingFilter = entityIds.length > 0 ? allOf(filter, isNoneOf(entityIds)) : filter;
      // Checking the filters of every layer took most of the time here, and these are map-core's own but for one part.
      map.setFilter(id, hidingFilter, {validate: false});
    }
  }

  return {
    // Shows every applied edit of the session, and the released map where there is none.
    show(session) {
      const editedObjects = editedObjectsOf(session);
      const features = workingFeatures(editedObjects, session);
      map.getSource(workingSource).setData({type: 'FeatureCollection', features});
      hideReleased([...editedObjects.keys()]);
      places.show(editedObjects);
    }
  };
}
