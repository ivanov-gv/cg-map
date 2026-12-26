// Streets as the roads file stores them: once each, with their name and their town. Roads and addresses point to them, so
// a new name is the name of all of them at once.
import {distanceMetres} from '../../geometry/geometry-measures.js';
import {pointOf} from '../../geometry/interior-point.js';
import {streetsNear} from '../addresses/street-choices.js';

const roadsFile = 'roads.geojson';
const addressField = 'addr:streetEntityId';

// The files whose objects can have an address: buildings, and also places, lakes with a cafe and more.
const addressedFiles = ({layers}) => Object.keys(layers).filter(filename => layers[filename].properties?.[addressField]);

// What names a street: {roads, addresses}, as entries. The importer refuses a street that is gone while one is left.
export function usersOfStreet(streetEntityId, {entriesOf, rules}) {
  const using = (filename, property) =>
    entriesOf(filename).filter(({feature}) => feature.properties[property] === streetEntityId);
  return {
    roads: using(roadsFile, 'streetEntityId'),
    addresses: addressedFiles(rules).flatMap(filename => using(filename, addressField))
  };
}

const counted = (count, noun, plural) => `${count} ${count === 1 ? noun : plural}`;

// "3 roads and 1 address", or null when nothing names the street.
export function usersText({roads, addresses}) {
  const parts = [
    roads.length > 0 && counted(roads.length, 'road', 'roads'),
    addresses.length > 0 && counted(addresses.length, 'address', 'addresses')
  ];
  return parts.filter(Boolean).join(' and ') || null;
}

// The importer tells names apart by their letters, not by case or spaces.
export const foldedName = name => name.trim().replaceAll(/\s+/g, ' ').toLowerCase();

// Why a street cannot have this name, or null. Within one town every street has a name of its own.
export function streetNameProblem({entityId, name, settlementEntityId}, {entriesOfType}) {
  if (!name?.trim()) return 'A street needs a name.';
  const isTaken = entriesOfType('street').some(({feature: {properties}}) => {
    const isOther = properties.entityId !== entityId && properties.settlementEntityId === settlementEntityId;
    return isOther && foldedName(properties.name) === foldedName(name);
  });
  return isTaken ? 'This town already has a street of that name. Choose that one instead.' : null;
}

// [{entityId, name}] of all towns, nearest first.
export function townsNear(coordinate, {entriesOfType}) {
  return entriesOfType('settlement')
    .flatMap(({feature}) => {
      const position = pointOf(feature.geometry);
      const {entityId, name} = feature.properties;
      return position ? [{entityId, name, distanceMetres: distanceMetres(position, coordinate)}] : [];
    })
    .sort((first, second) => first.distanceMetres - second.distanceMetres);
}

// The town that a street here most likely belongs to: that of the nearest street, or else the nearest one.
export function likelyTownId(coordinate, context) {
  const [nearestStreet] = streetsNear(context.entriesOf(roadsFile), coordinate);
  const street = nearestStreet && context.findEntity(roadsFile, nearestStreet.entityId);
  return street?.feature.properties.settlementEntityId ?? townsNear(coordinate, context)[0]?.entityId;
}
