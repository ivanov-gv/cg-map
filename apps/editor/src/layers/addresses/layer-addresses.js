// Addresses: a house number and a street that belong to one building or one of its entrances. An address point is a
// further address inside a building. Buildings without a number can be filled in one after another.
import {createElementWithText} from '../../shared/dom.js';
import {distanceMetres} from '../../geometry/geometry-measures.js';
import {addressPointsOf, buildingOf, entrancesOf} from '../buildings/building-belongings.js';
import {withFacts} from '../buildings/facts.js';
import {preparedBuilding} from '../buildings/layer-buildings.js';
import {isOnArea, placeInside} from '../buildings/moved-shapes.js';
import {buildingName} from '../places/layer-places.js';
import {objectTypeOf} from '../shared/object-types.js';
import {addressText} from './street-choices.js';

const buildingsFile = 'buildings.geojson';
const numberField = 'addr:housenumber';
const addressFields = [numberField, 'addr:streetEntityId'];
// Everything that goes along when an address moves to another building.
const addressFacts = [...addressFields, 'addr:city', 'addr:postcode', 'addr:floor', 'addr:flats'];

const hasNumber = ({feature}) => feature.properties[numberField] !== undefined;
const withoutAddress = feature => withFacts(feature, Object.fromEntries(addressFacts.map(name => [name, undefined])));

function button(label, run) {
  const element = createElementWithText('button', label);
  element.type = 'button';
  element.onclick = run;
  return element;
}

function buttonRow(...buttons) {
  const row = document.createElement('div');
  row.className = 'button-row';
  row.append(...buttons);
  return row;
}

function hint(text) {
  const element = createElementWithText('p', text);
  element.className = 'hint';
  return element;
}

const editOf = ({filename, key}, after) => ({filename, key, after});

// The building with this address on the map, and no longer without a number.
const addressedBuilding = (building, facts, context) =>
  preparedBuilding(withFacts(building.feature, {...facts, nohousenumber: undefined}), context, building);

// The address of a building goes to the one that someone picks, as it is typed in the form.
async function moveToOtherBuilding(edit) {
  const {context, filename, key} = edit;
  const target = await context.pick('building', 'Pick the building this address belongs to');
  if (!target || !edit.isOpen() || target.key === key) return;
  if (hasNumber(target)) {
    edit.showProblem('That building already has an address. Change or remove it first.');
    return;
  }
  const {properties} = edit.latest().typedFeature();
  const facts = Object.fromEntries(addressFacts.map(name => [name, properties[name]]));
  const previous = context.session.workingFeature(filename, key);
  const edits = [
    editOf(edit, withoutAddress(previous)),
    editOf(target, addressedBuilding(target, facts, context))
  ];
  edit.replaceWith(edits, `Applied · ${addressText(properties, context)}`);
}

function removeAddress(edit) {
  const {context, filename, key} = edit;
  const previous = context.session.workingFeature(filename, key);
  edit.replaceWith([editOf(edit, withoutAddress(previous))], 'Applied · address removed');
}

// An address point moves into the building that someone picks. Apply records it.
async function moveIntoBuilding(edit) {
  const target = await edit.context.pick('building', 'Pick the building this address belongs to');
  if (!target || !edit.isOpen()) return;
  const {geometry, properties} = target.feature;
  const typed = edit.latest().typedFeature();
  const isInside = isOnArea(typed.geometry.coordinates, geometry);
  const coordinates = isInside ? typed.geometry.coordinates : placeInside(geometry);
  edit.latest().setFeature({
    ...withFacts(typed, {buildingEntityId: properties.entityId}),
    geometry: {type: 'Point', coordinates}
  });
}

// "bb" on an address point: the building says that it has no number, and the address goes.
function markWithoutNumber(edit) {
  const {context, key} = edit;
  const building = buildingOf(edit.feature, context);
  const others = [building, ...entrancesOf(building, context), ...addressPointsOf(building, context)];
  if (others.some(other => other.key !== key && hasNumber(other))) {
    edit.showProblem('This building has other numbers. Delete only this address.');
    return;
  }
  const edits = [editOf(edit, null), editOf(building, withFacts(building.feature, {nohousenumber: 'yes'}))];
  edit.replaceWith(edits, 'Applied · no number');
}

function renderAddressPoint(container, edit) {
  const {feature, context} = edit;
  const building = buildingOf(feature, context);
  const text = building ? `Belongs to ${buildingName(building, context)}` : 'Belongs to no building yet';
  const change = button(building ? 'Change building' : 'Choose building', () => moveIntoBuilding(edit));
  const noNumber = button('Building has no number', () => markWithoutNumber(edit));
  container.append(
    createElementWithText('p', text),
    buttonRow(change, ...(building ? [noNumber] : [])),
    hint('Not a number: bb, bez broja, na, ?. Then the building has no number.')
  );
}

// An address stays inside its building: a drag past the wall stops where it was.
function addressInside(geometry, {feature, previousGeometry}, context) {
  const building = buildingOf(feature, context);
  const isAllowed = !building || isOnArea(geometry.coordinates, building.feature.geometry);
  return isAllowed ? geometry : previousGeometry;
}

// An address point is the same on every layer that leads to it.
export const addressBehaviors = {
  address: {
    title: ({properties}, context) => addressText(properties, context) || 'Address',
    sections: () => [{title: 'Address', fields: addressFields}],
    renderExtras: renderAddressPoint,
    limitedGeometry: addressInside,
    deletion: () => ({message: 'The building stays.', edits: []})
  }
};

const isWithoutNumber = ({properties}) => properties[numberField] === undefined && properties.nohousenumber !== 'yes';

// The buildings whose number is unknown: none on the building, on an entrance or at an address point inside, and not
// marked as having none.
export function buildingsWithoutNumber(context) {
  const entries = context.entriesOf(buildingsFile);
  const numberedIds = new Set(entries.filter(hasNumber).map(({feature}) => feature.properties.buildingEntityId));
  return entries.filter(({feature}) => {
    const isBuilding = objectTypeOf(buildingsFile, feature) === 'building';
    return isBuilding && isWithoutNumber(feature) && !numberedIds.has(feature.properties.entityId);
  });
}

// The gap nearest to a place, other than the ones left out.
export function nearestGap(gaps, coordinate, skippedKeys = new Set()) {
  let nearest = null;
  for (const entry of gaps) {
    if (skippedKeys.has(entry.key)) continue;
    const distance = distanceMetres(entry.feature.geometry.coordinates[0][0], coordinate);
    if (!nearest || distance < nearest.distance) nearest = {entry, distance};
  }
  return nearest?.entry ?? null;
}

// On this layer a building without a number is only reached by filling the gaps.
const isGap = ({context, filename, key}) => isWithoutNumber(context.session.workingFeature(filename, key));

function renderGap(container, edit) {
  const {context, key, feature} = edit;
  const skip = button('Skip', () => {
    edit.discard();
    context.showNextGap(feature, key);
  });
  container.append(skip, hint('Enter saves and jumps to the next one.'));
}

function renderBuildingAddress(container, edit) {
  if (isGap(edit)) {
    renderGap(container, edit);
    return;
  }
  const change = button('Change building', () => moveToOtherBuilding(edit));
  const remove = button('Remove address', () => removeAddress(edit));
  container.append(buttonRow(change, remove), hint('Not a number: bb, bez broja, na, ?. Tick that the building has none.'));
}

function renderEntranceAddress(container, edit) {
  const building = buildingOf(edit.feature, edit.context);
  if (building) container.append(createElementWithText('p', `An entrance of ${buildingName(building, edit.context)}`));
  container.append(buttonRow(button('Remove address', () => removeAddress(edit))));
}

// Here a building or an entrance is only its address. Its shape, and whether it exists, are edited on Buildings.
const addressOnly = {isReshapable: () => false, hasSymbol: () => false, isDeletable: false};

// What the Addresses layer does with the objects that have an address.
export const addressLayerBehaviors = {
  building: {
    ...addressOnly,
    sections: (_feature, edit) => [
      {title: isGap(edit) ? 'Add a number' : 'Address', fields: [...addressFields, 'nohousenumber']}
    ],
    renderExtras: renderBuildingAddress,
    applyLabel: edit => (isGap(edit) ? 'Save and next' : 'Apply'),
    afterApply: ({feature}, context) => context.showNextGap(feature)
  },
  entrance: {
    ...addressOnly,
    sections: () => [{title: 'Address', fields: addressFields}],
    renderExtras: renderEntranceAddress
  }
};

// Tools of the layer that show other objects instead of its own.
export const layerFilters = {
  addresses: [
    {
      id: 'fill-gaps',
      label: 'Fill the gaps',
      heading: 'Buildings without a number',
      entries: buildingsWithoutNumber,
      state: 'missing'
    }
  ]
};
