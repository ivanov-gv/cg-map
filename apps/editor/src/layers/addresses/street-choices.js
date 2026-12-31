// Streets someone can pick for an address: only those that exist on the Roads layer, nearest first. A street is stored
// once with its name, and every road that is part of it points to it.
import {distanceMetres, nearestPointOnLine} from '../../geometry/geometry-measures.js';
import {objectTypeOf} from '../shared/object-types.js';

const roadsFile = 'roads.geojson';
const foldedName = name => name.trim().toLowerCase();

// The name of a street, or an empty text when there is none. findEntity is that of a behavior context.
export const streetName = (streetEntityId, {findEntity}) =>
  streetEntityId === undefined ? '' : (findEntity(roadsFile, streetEntityId)?.feature.properties.name ?? '');

// "Njegoševa 12", "12" or an empty text: what an object says about its address.
export function addressText(properties, context) {
  const parts = [streetName(properties['addr:streetEntityId'], context), properties['addr:housenumber']];
  return parts.filter(Boolean).join(' ');
}

// Far roads only need a rough distance, so the exact one is computed for roads that can still win.
function roughDistanceMetres(road, coordinate) {
  return Math.min(...road.geometry.coordinates.map(point => distanceMetres(point, coordinate)));
}

function nearestRoadByStreet(roads, coordinate) {
  const nearestByStreet = new Map();
  for (const {feature} of roads) {
    const {streetEntityId} = feature.properties;
    if (streetEntityId === undefined || !feature.geometry) continue;
    const rough = roughDistanceMetres(feature, coordinate);
    const known = nearestByStreet.get(streetEntityId);
    if (!known || rough < known.rough) nearestByStreet.set(streetEntityId, {rough, feature});
  }
  return nearestByStreet;
}

// [{entityId, name, distanceMetres}] of every street with a road, nearest first. entries are those of the roads file.
export function streetsNear(entries, coordinate) {
  const streets = entries.filter(({filename, feature}) => objectTypeOf(filename, feature) === 'street');
  const nameById = new Map(streets.map(({feature}) => [feature.properties.entityId, feature.properties.name]));
  return [...nearestRoadByStreet(entries, coordinate)]
    .filter(([entityId]) => nameById.has(entityId))
    .map(([entityId, {feature}]) => ({
      entityId,
      name: nameById.get(entityId),
      distanceMetres: nearestPointOnLine(coordinate, feature.geometry.coordinates).distanceMetres
    }))
    .sort((first, second) => first.distanceMetres - second.distanceMetres);
}

export const matchingStreets = (streets, search) =>
  streets.filter(({name}) => foldedName(name).includes(foldedName(search)));
