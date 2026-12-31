// Places inside a building and points that stand on their own. A place belongs to the building it is on.
import {geometryAreaSquareMetres} from '../../geometry/geometry-measures.js';
import {pointOf} from '../../geometry/interior-point.js';
import {createElementWithText} from '../../shared/dom.js';
import {addressText} from '../addresses/street-choices.js';
import {withFacts} from '../buildings/facts.js';
import {isOnArea, isSameShape, withFollowedPoints} from '../buildings/moved-shapes.js';
import {hasRole, roleControls, roleFieldName, roleText} from './place-roles.js';

const buildingsFile = 'buildings.geojson';

const usualCuisines = [
  'balkan',
  'barbecue',
  'burger',
  'chinese',
  'coffee_shop',
  'fish',
  'ice_cream',
  'indian',
  'international',
  'italian',
  'japanese',
  'pizza',
  'regional',
  'sandwich',
  'seafood',
  'turkish'
];

// A quick look at the box of an outline, because most of the 44,000 buildings are far away.
function mayContain([longitude, latitude], [ring]) {
  let isEast = false;
  let isWest = false;
  let isNorth = false;
  let isSouth = false;
  for (const corner of ring) {
    isEast ||= corner[0] >= longitude;
    isWest ||= corner[0] <= longitude;
    isNorth ||= corner[1] >= latitude;
    isSouth ||= corner[1] <= latitude;
  }
  return isEast && isWest && isNorth && isSouth;
}

const areaOf = ({feature}) => geometryAreaSquareMetres(feature.geometry);

// The building at a place. Where buildings overlap it is the smallest, as the data pipeline resolves it.
export function buildingAt(coordinate, context) {
  const containing = context
    .entriesOfType('building')
    .filter(({feature: {geometry}}) => mayContain(coordinate, geometry.coordinates) && isOnArea(coordinate, geometry));
  return containing.sort((first, second) => areaOf(first) - areaOf(second))[0] ?? null;
}

// The building a place is in: the one it names, or else the one it stands on. A place with an outline of its own, such as
// a school with its grounds, is around buildings and not in one.
export function buildingOfPlace({geometry, properties}, context) {
  const {buildingEntityId} = properties;
  if (buildingEntityId !== undefined) return context.findEntity(buildingsFile, buildingEntityId) ?? null;
  return geometry?.type === 'Point' ? buildingAt(geometry.coordinates, context) : null;
}

export const buildingName = ({feature: {properties}}, context) =>
  addressText(properties, context) || properties.name || 'a building';

export const placeName = ({properties}) => properties.name || roleText(properties) || 'New place';

// A new or moved place says which building it is in; one left where it was keeps what it says.
export function placedFeature(feature, context, {filename, key}) {
  const before = context.session.workingFeature(filename, key);
  if (!feature.geometry || isSameShape(before?.geometry, feature.geometry)) return feature;
  const unlinked = withFacts(feature, {buildingEntityId: undefined});
  const building = buildingOfPlace(unlinked, context);
  const placed = withFacts(unlinked, {buildingEntityId: building?.feature.properties.entityId});
  return before ? withFollowedPoints(placed, before) : placed;
}

const hasAny = (properties, names) => names.some(name => properties[name] !== undefined);
const contactFields = ['phone', 'website', 'email'];
const furtherFields = [
  'cuisine',
  'name:sr-Latn',
  'addr:floor',
  'addr:flats',
  'addr:city',
  'addr:postcode',
  'wikidata',
  'wikipedia'
];

// Only a building may say from which zoom it is shown; the rules leave that field out of the form of any other place.
const placeSections = ({properties}) => [
  {title: '', fields: ['name', 'name:en', roleFieldName, 'visibilityOverride']},
  {title: 'Where', fields: ['addr:streetEntityId', 'addr:housenumber', 'level']},
  {title: 'Contacts', fields: contactFields},
  {title: 'Open', fields: ['opening_hours', 'wheelchair']},
  {title: 'More', fields: furtherFields, isCollapsed: !hasAny(properties, furtherFields)}
];

// What a building says when it is a place itself, such as a hotel.
export const buildingPlaceSection = ({properties}) => ({
  title: 'A place itself',
  fields: [
    'name',
    'name:en',
    roleFieldName,
    'visibilityOverride',
    ...contactFields,
    'opening_hours',
    'wheelchair',
    'cuisine',
    'wikidata',
    'wikipedia'
  ],
  isCollapsed: !hasRole(properties) && properties.name === undefined
});

function renderWhere(container, edit) {
  const {feature, context} = edit;
  if (!pointOf(feature.geometry)) return;
  const building = buildingOfPlace(placedFeature(feature, context, edit), context);
  const text = building ? `Inside ${buildingName(building, context)}` : 'Stands on its own, not inside a building';
  const where = createElementWithText('p', `${text}. Move it to change.`);
  where.className = 'hint';
  container.append(where);
}

export const placeBehaviors = {
  place: {
    title: placeName,
    sections: placeSections,
    controls: roleControls,
    usualValues: () => ({cuisine: usualCuisines}),
    prepared: placedFeature,
    renderExtras: renderWhere,
    dragTarget(geometry, context) {
      const building = buildingOfPlace({geometry, properties: {}}, context);
      return building && {feature: building.feature, label: `Inside ${buildingName(building, context)}`};
    }
  }
};

function renderWholeBuilding(container) {
  const hint = createElementWithText('p', 'The whole building is this place. Its walls are edited on Buildings.');
  hint.className = 'hint';
  container.append(hint);
}

// A building that is a place itself, such as a hotel. Here it is that place: what it says about itself and its symbol.
export const placesLayerBehaviors = {
  building: {
    kind: () => 'Place · a whole building',
    title: placeName,
    sections: placeSections,
    usualValues: () => ({cuisine: usualCuisines}),
    renderExtras: renderWholeBuilding,
    isReshapable: () => false,
    isDeletable: false
  }
};
