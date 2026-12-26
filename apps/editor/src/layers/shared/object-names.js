// What an object is called in the inspector, the lists and the messages. Layers name their own objects better where
// they can; this is the fallback every object has.
import {identityText} from '../../source-data/object-identity.js';
import {streetName} from '../addresses/street-choices.js';
import {objectTypeOf} from './object-types.js';

const typeLabels = {
  address: 'Address',
  bridge: 'Bridge',
  building: 'Building',
  canyonRim: 'Canyon edge',
  contour: 'Contour line',
  country: 'Country',
  direction: 'Direction',
  entrance: 'Entrance',
  greenArea: 'Green area',
  junction: 'Junction',
  land: 'Land',
  line: 'Line',
  municipality: 'Municipality',
  place: 'Place',
  protectedArea: 'Protected area',
  railway: 'Railway',
  restriction: 'Turn',
  road: 'Road',
  sea: 'Sea',
  settlement: 'Settlement',
  settlementArea: 'Settlement area',
  shade: 'Shade',
  stop: 'Bus stop',
  street: 'Street',
  summit: 'Summit',
  timingProfile: 'Timetable',
  variant: 'Stops of a direction',
  waterArea: 'Water',
  waterway: 'Waterway'
};

export const typeLabel = type => typeLabels[type] ?? type;

const inWords = text => String(text).replaceAll('_', ' ');

const nameByType = {
  contour: ({elevation}) => `${elevation} m`,
  direction: ({headsign}) => headsign,
  entrance: ({ref}) => (ref ? `Entrance ${ref}` : null),
  junction: ({junctionKind}) => junctionKind && inWords(junctionKind),
  line: ({number, name}) => (number ? `Line ${number}` : name),
  restriction: ({restriction}) => restriction && inWords(restriction),
  // A road has the name of its street, which is stored once for all roads of the street.
  road: ({ref, streetEntityId}, links) => streetName(streetEntityId, links) || ref
};

const withoutLinks = {findEntity: () => null};

// The inspector and object list share one display name; what tells equal names apart belongs in list context only. links
// is a behavior context, or anything else whose findEntity leads to other objects; without it a street has no name here.
export function objectName(feature, filename, links = withoutLinks) {
  const {properties} = feature;
  const ownName = nameByType[objectTypeOf(filename, feature)]?.(properties, links);
  return ownName || properties.name || properties['addr:housenumber'] || 'Unnamed';
}

// A line says where it goes, which tells it from another one better than its identity does. Many names begin with the
// number again, as in "L6 Stara Zlatica - City kvart".
function lineLabel({number, name}) {
  if (!name) return null;
  if (!number) return `${name} · Line`;
  const repeatedNumber = `L${number} `;
  const route = name.startsWith(repeatedNumber) ? name.slice(repeatedNumber.length) : name;
  return `Line ${number} · ${route}`;
}

const labelByType = {line: lineLabel};

// The type and the stable identity distinguish unnamed objects and equal names.
export function objectLabel(entry, links) {
  const {filename, feature} = entry;
  const type = objectTypeOf(filename, feature);
  const ownLabel = labelByType[type]?.(feature.properties);
  return ownLabel || `${objectName(feature, filename, links)} · ${typeLabel(type)} · ${identityText(entry)}`;
}
