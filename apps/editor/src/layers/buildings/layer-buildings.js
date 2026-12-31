// Buildings with what belongs to them: their address, their entrances on the outline and the places inside.
import {createElementWithText, elementById} from '../../shared/dom.js';
import {addressText} from '../addresses/street-choices.js';
import {buildingPlaceSection, placeName} from '../places/layer-places.js';
import {hasRole, roleControls, roleText} from '../places/place-roles.js';
import {addressPointsOf, belongingEdits, entrancesOf, followedEntrance, placesInside} from './building-belongings.js';
import {buildingDeletion} from './building-deletion.js';
import {entranceBehavior, nextEntranceNumber} from './entrances.js';
import {withFacts, withoutContradiction} from './facts.js';
import {isSameShape, placeInside, withFollowedPoints, withWallCorner} from './moved-shapes.js';
import {actionButton, relatedSection, rowButton} from './related-list.js';

const buildingTitle = ({properties}, context) => addressText(properties, context) || properties.name;

// Every entrance gets a corner of the new outline to stand on.
function withEntranceCorners(feature, {key, before}, context) {
  const entrances = entrancesOf({key, feature}, context);
  const geometry = entrances.reduce((outline, {feature: entrance}) => {
    const place = followedEntrance(entrance.geometry.coordinates, before.geometry, outline);
    return withWallCorner(outline, place);
  }, feature.geometry);
  return {...feature, geometry};
}

const numberOf = building => building?.properties['addr:housenumber'];
const placeOf = building => (building ? roleText(building.properties) : '');

// The map draws a house number at the label point and the symbol of a place at the icon point, so a building that gets
// one needs its point too. An icon without a place would stand for nothing.
function withNeededPoints(feature, before) {
  const {labelPoint, iconPoint} = feature.properties;
  const isGained = factOf => Boolean(factOf(feature)) && factOf(feature) !== factOf(before);
  const facts = {};
  if (!labelPoint && isGained(numberOf)) facts.labelPoint = placeInside(feature.geometry);
  if (!iconPoint && isGained(placeOf)) facts.iconPoint = placeInside(feature.geometry);
  if (!hasRole(feature.properties)) facts.iconPoint = undefined;
  return withFacts(feature, facts);
}

export function preparedBuilding(feature, context, {filename, key}) {
  const before = context.session.workingFeature(filename, key);
  const isReshaped = before && !isSameShape(before.geometry, feature.geometry);
  const reshaped = isReshaped
    ? withFollowedPoints(withEntranceCorners(feature, {key, before}, context), before)
    : feature;
  return withNeededPoints(withoutContradiction(reshaped), before);
}

const joined = facts => facts.filter(Boolean).join(' · ');

const entranceDetail = ({properties}, context) =>
  joined([
    addressText(properties, context),
    properties.level && `level ${properties.level}`,
    properties.wheelchair === 'yes' && 'step-free'
  ]);

const placeDetail = ({properties}) => joined([properties.name && roleText(properties), properties.level && `floor ${properties.level}`]);

function startEntrance(building, context) {
  context.startNew({
    label: 'Add entrance',
    filename: building.filename,
    shape: 'Point',
    properties: {
      kind: 'entrance',
      entrance: 'main',
      ref: nextEntranceNumber(entrancesOf(building, context)),
      buildingEntityId: building.feature.properties.entityId
    }
  });
}

function startPlace(building, context) {
  context.startNew({
    label: 'Add place',
    filename: 'places.geojson',
    shape: 'Point',
    properties: {kind: 'place', buildingEntityId: building.feature.properties.entityId},
    geometry: {type: 'Point', coordinates: placeInside(building.feature.geometry)}
  });
}

// The form is already open, so this leads to where the address is typed.
function focusHouseNumber() {
  elementById('property-form').querySelector('[name="addr:housenumber"]').focus();
}

// Entrances and places belong to a building that exists, so a new one is applied first.
function renderNewBuilding(container, {feature, context}) {
  container.append(createElementWithText('p', 'Not on the map until you apply it. Entrances and places come after.'));
  if (!addressText(feature.properties, context)) container.append(actionButton('Add address', focusHouseNumber));
}

function renderBelongings(container, edit) {
  if (edit.isNew) {
    renderNewBuilding(container, edit);
    return;
  }
  const {context, key, filename, feature} = edit;
  const building = {filename, key, feature};
  const whenIdle = run => () => {
    if (edit.hasUnappliedEdit()) edit.showProblem('Apply or Cancel this building first.');
    else run();
  };
  const rowsOf = (entries, titleOf, detailOf) =>
    entries.map(entry =>
      rowButton(titleOf(entry.feature), detailOf(entry.feature), whenIdle(() => context.select(entry)))
    );
  const entrances = rowsOf(entrancesOf(building, context), entranceBehavior.title, entrance =>
    entranceDetail(entrance, context)
  );
  const addresses = rowsOf(addressPointsOf(building, context), address => addressText(address.properties, context), () => '');
  const places = rowsOf(placesInside(building, context), placeName, placeDetail);
  container.append(
    relatedSection('Entrances', entrances, [actionButton('Add entrance', whenIdle(() => startEntrance(building, context)))]),
    ...(addresses.length > 0 ? [relatedSection('Further addresses', addresses)] : []),
    relatedSection('Places inside', places, [actionButton('Add place', whenIdle(() => startPlace(building, context)))])
  );
}

const buildingSections = feature => [
  {title: 'Address', fields: ['addr:streetEntityId', 'addr:housenumber', 'nohousenumber']},
  {title: 'Building', fields: ['building', 'building:levels', 'building:material', 'start_date']},
  buildingPlaceSection(feature),
  {
    title: 'More',
    fields: ['roof:levels', 'name:sr-Latn', 'addr:city', 'addr:postcode', 'addr:floor', 'addr:flats'],
    isCollapsed: true
  }
];

export const buildingBehaviors = {
  building: {
    title: (feature, context) => buildingTitle(feature, context) || 'No address',
    // The overlap bar says what the building is, where the inspector title stays short.
    overlapTitle: (feature, context) => buildingTitle(feature, context) || 'a building without an address',
    sections: buildingSections,
    controls: roleControls,
    mayContainOthers: false,
    // One that is a place and has no symbol yet can be given one.
    hasSymbol: ({properties}) => hasRole(properties),
    prepared: preparedBuilding,
    renderExtras: renderBelongings,
    companionEdits: belongingEdits,
    deletion: buildingDeletion
  },
  entrance: entranceBehavior
};
