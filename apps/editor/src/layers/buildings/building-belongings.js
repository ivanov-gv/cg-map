// What belongs to a building: its entrances, its address points and the places inside. The first two name their building.
// A place may name it too; one that does not is inside the building it stands on.
import {buildingOfPlace} from '../places/layer-places.js';
import {
  followedPoint,
  isOnArea,
  isSameShape,
  movedBy,
  movedPoint,
  placeInside,
  wallPoint,
  wholeOffset
} from './moved-shapes.js';

const buildingsFile = 'buildings.geojson';

export const buildingOf = ({properties}, context) => context.findEntity(buildingsFile, properties.buildingEntityId);

const namesBuilding = ({feature}, building) =>
  feature.properties.buildingEntityId === building.feature.properties.entityId;

const linkedTo = (type, building, context) => context.entriesOfType(type).filter(entry => namesBuilding(entry, building));

export const entrancesOf = (building, context) => linkedTo('entrance', building, context);
export const addressPointsOf = (building, context) => linkedTo('address', building, context);

export function placesInside(building, context) {
  const {geometry} = building.feature;
  const standsHere = ({feature}) =>
    feature.properties.buildingEntityId === undefined &&
    feature.geometry.type === 'Point' &&
    isOnArea(feature.geometry.coordinates, geometry) &&
    buildingOfPlace(feature, context)?.key === building.key;
  return context.entriesOfType('place').filter(entry => namesBuilding(entry, building) || standsHere(entry));
}

const editOf = ({filename, key}, after) => ({filename, key, after});
const pointGeometry = coordinates => ({type: 'Point', coordinates});

// Where an entrance stands on the changed outline of its building.
export const followedEntrance = (coordinate, before, after) =>
  wallPoint(movedPoint(coordinate, wholeOffset(before, after)), after).coordinate;

// A place that names the building comes back in when a corner edit left it outside. One that only stands there stays.
function followedPlace({feature}, before, after) {
  const offset = wholeOffset(before, after);
  const moved = offset ? movedBy(feature, offset) : feature;
  const isBoundPoint = moved.geometry.type === 'Point' && moved.properties.buildingEntityId !== undefined;
  if (!isBoundPoint || isOnArea(moved.geometry.coordinates, after)) return moved;
  return {...moved, geometry: pointGeometry(placeInside(after))};
}

// The edits of everything that goes along when the outline of a building changes.
export function belongingEdits({key, feature, before}, context) {
  if (!before || isSameShape(before.geometry, feature.geometry)) return [];
  const building = {key, feature: before};
  const [previous, next] = [before.geometry, feature.geometry];
  const withPoint = (entry, coordinates) => editOf(entry, {...entry.feature, geometry: pointGeometry(coordinates)});
  return [
    ...entrancesOf(building, context).map(entry =>
      withPoint(entry, followedEntrance(entry.feature.geometry.coordinates, previous, next))
    ),
    ...addressPointsOf(building, context).map(entry =>
      withPoint(entry, followedPoint(entry.feature.geometry.coordinates, previous, next))
    ),
    ...placesInside(building, context).map(entry => editOf(entry, followedPlace(entry, previous, next)))
  ];
}
