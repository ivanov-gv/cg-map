// What happens to the things of a building that is deleted. Its address, its entrances and its address points go with it.
// What happens to the places inside is asked.
import {placeName} from '../places/layer-places.js';
import {addressPointsOf, entrancesOf, placesInside} from './building-belongings.js';
import {isOnArea, movedTo, placeInside} from './moved-shapes.js';

const deletionsOf = entries => entries.map(({filename, key}) => ({filename, key, after: null}));

// The place says that it is in the other building now, and stands there unless it does already.
function placeIn({filename, key, feature}, target) {
  const {geometry, properties} = target.feature;
  const isThere = feature.geometry.type === 'Point' && isOnArea(feature.geometry.coordinates, geometry);
  const moved = isThere ? feature : movedTo(feature, placeInside(geometry));
  const after = {...moved, properties: {...moved.properties, buildingEntityId: properties.entityId}};
  return {filename, key, after};
}

async function placesMovedElsewhere(building, places, context) {
  const target = await context.pick('building', 'Pick the building the places move to');
  if (!target || target.key === building.key) return null;
  return places.map(place => placeIn(place, target));
}

export function buildingDeletion(building, context) {
  const places = placesInside(building, context);
  const edits = deletionsOf([...entrancesOf(building, context), ...addressPointsOf(building, context)]);
  const message = 'The address and the entrances go with the building.';
  if (places.length === 0) return {message, edits};
  const names = places.map(({feature}) => placeName(feature)).join(', ');
  return {
    message: `Inside: ${names}. ${message}`,
    edits,
    options: [
      {
        label: 'Move the places to another building: pick it on the map',
        resolve: () => placesMovedElsewhere(building, places, context)
      },
      {label: 'Delete the places too', edits: deletionsOf(places)}
    ]
  };
}
