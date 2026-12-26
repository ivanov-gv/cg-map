// How every free field of a form is filled in: what it usually says is offered as a list, and only what differs from one
// object to the next is typed. A property of the rules that is in neither of these lists fails the tests.
const roadsFile = 'roads.geojson';
const placesFile = 'places.geojson';
const settlementsFile = 'settlements.geojson';
const highestFloor = 30;
const lowestFloor = -4;
const firstYear = 1850;

const numbersFrom = (first, last) => Array.from({length: last - first + 1}, (_unused, index) => String(first + index));

// Values in the order of how often they are used.
export function byFrequency(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((first, second) => second[1] - first[1]).map(([value]) => value);
}

const isStated = value => value !== undefined && value !== '';

// What the other objects of a file say.
const usedIn = filename => (name, context) =>
  byFrequency(context.entriesOf(filename).map(({feature}) => feature.properties[name]).filter(isStated));

// Dark enough to be read on the map.
export const lineColours = {
  '#c8372d': 'Red',
  '#d35400': 'Orange',
  '#b7950b': 'Yellow',
  '#1e8449': 'Green',
  '#117a65': 'Teal',
  '#1b75bb': 'Blue',
  '#1a5276': 'Dark blue',
  '#7d3c98': 'Purple',
  '#ad1457': 'Pink',
  '#6e4b2a': 'Brown',
  '#424949': 'Grey'
};

// What a place can be: one of these facts says what it is, with a value such as cafe or museum.
export const placeRoles = [
  'amenity',
  'shop',
  'tourism',
  'historic',
  'craft',
  'office',
  'healthcare',
  'man_made',
  'leisure'
];

const floors = () => numbersFrom(lowestFloor, highestFloor).toReversed();
const years = () => numbersFrom(firstYear, new Date().getFullYear()).toReversed();

// Facts that mean the same on every kind of object. Places have most of them, so their values are offered everywhere.
const sharedUsualValues = {
  level: floors,
  cuisine: usedIn(placesFile),
  'addr:city': usedIn(placesFile),
  'addr:postcode': usedIn(placesFile),
  ...Object.fromEntries(placeRoles.map(role => [role, usedIn(placesFile)]))
};

// By file and property: what is offered beside "Other…".
const usualValues = {
  'buildings.geojson': {
    'building:levels': () => numbersFrom(1, highestFloor),
    'roof:levels': () => numbersFrom(0, 5),
    start_date: years
  },
  [roadsFile]: {ref: usedIn(roadsFile), entrance: usedIn(roadsFile)},
  [settlementsFile]: {source: usedIn(settlementsFile), capital: usedIn(settlementsFile)},
  'transit-routes.json': {colour: () => Object.keys(lineColours)}
};

const usualValuesFor = (filename, name) => usualValues[filename]?.[name] ?? sharedUsualValues[name];

// The usual values of these fields, {name: [value]}. A field without any is left out.
export function usualValuesOf(filename, names, context) {
  const listedNames = names.filter(name => hasUsualValues(filename, name));
  return Object.fromEntries(listedNames.map(name => [name, usualValuesFor(filename, name)(name, context)]));
}

// What is different for nearly every object, so that a list would only be in the way: names, contacts, numbers of houses
// and entrances, links to other works, and measured values. A name is typed unless its file lists usual values, which is
// why road numbers keep their list.
const typedNames = new Set([
  'name',
  'name:en',
  'name:sr-Latn',
  'headsign',
  'addr:housenumber',
  'addr:flats',
  'addr:floor',
  'phone',
  'website',
  'email',
  'wikidata',
  'wikipedia',
  'ISO3166-2',
  'population',
  'admin_level',
  'ele',
  'height',
  'width',
  'gauge',
  'labelBearing',
  'number',
  'ref'
]);

export const hasUsualValues = (filename, name) => Boolean(usualValuesFor(filename, name));
export const isTyped = (filename, name) => typedNames.has(name) && !hasUsualValues(filename, name);
