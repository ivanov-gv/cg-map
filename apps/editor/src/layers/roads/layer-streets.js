// The street of a road: chosen from those nearby, or a new one. A street opens on its own to be renamed, because its name
// belongs to all its roads and addresses.
import {pointOf} from '../../geometry/interior-point.js';
import {createElementWithText, elementById} from '../../shared/dom.js';
import {chooseStreet} from '../addresses/street-dialog.js';
import {streetName} from '../addresses/street-choices.js';
import {newLocalId} from './graph-changes.js';
import {askForNewStreet} from './new-street-dialog.js';
import {middleOfRoad} from './road-shapes.js';
import {streetNameProblem, usersOfStreet, usersText} from './street-records.js';
import {townSelect} from './town-select.js';

const roadsFile = 'roads.geojson';
const streetField = 'streetEntityId';

function button(label, run) {
  const element = createElementWithText('button', label);
  element.type = 'button';
  element.onclick = run;
  return element;
}

// A street that is made with the open edit, {entityId, ...facts}, has no record yet.
const nameInEdit = (streetEntityId, {extras, context}) =>
  extras.newStreet?.entityId === streetEntityId && streetEntityId !== undefined
    ? extras.newStreet.name
    : streetName(streetEntityId, context);

// The form is rendered again with the new street, so its button gets the focus back.
function setStreet(streetEntityId, edit) {
  edit.setProperties({[streetField]: streetEntityId});
  elementById('property-form').elements[streetField].nextElementSibling.focus();
}

// The form records which street it is; its name is only shown.
export function streetControl(edit) {
  return value => {
    const {feature, context} = edit;
    const shownName = document.createElement('input');
    shownName.value = nameInEdit(value, edit);
    shownName.placeholder = 'No street';
    shownName.readOnly = true;
    shownName.setAttribute('aria-label', 'Street');
    const chosenId = document.createElement('input');
    chosenId.type = 'hidden';
    chosenId.name = streetField;
    chosenId.value = value ?? '';
    const choose = button('Choose', () =>
      chooseStreet(context.entriesOf(roadsFile), middleOfRoad(feature), street =>
        setStreet(street?.entityId, edit)
      )
    );
    const wrapper = document.createElement('span');
    wrapper.className = 'chosen-field';
    wrapper.append(shownName, chosenId, choose);
    return wrapper;
  };
}

function startNewStreet(edit) {
  askForNewStreet(middleOfRoad(edit.feature), edit.context, facts => {
    const entityId = newLocalId();
    edit.setExtras({newStreet: {entityId, ...facts}});
    setStreet(entityId, edit.latest());
  });
}

function openStreet(street, edit) {
  if (edit.hasUnappliedEdit()) edit.showProblem('Apply or Cancel this edit before you open the street.');
  else edit.context.select(street);
}

// What stands under the form of a road about its street.
export function renderStreetTools(container, edit) {
  const {feature, context} = edit;
  if (!(feature.geometry?.coordinates.length > 1)) return;
  const row = document.createElement('div');
  row.className = 'button-row';
  row.append(button('New street…', () => startNewStreet(edit)));
  const {streetEntityId} = feature.properties;
  const street = streetEntityId && context.findEntity(roadsFile, streetEntityId);
  if (street) {
    const others = usersText(usersOfStreet(streetEntityId, context));
    row.append(button('Rename street…', () => openStreet(street, edit)));
    const note = createElementWithText('p', `A new name counts for the whole street: ${others}.`);
    note.className = 'hint';
    container.append(row, note);
  } else container.append(row);
}

// The new street that a road was given, as an edit of its own in the same step.
export function newStreetEdits({feature, extras}) {
  const {newStreet} = extras ?? {};
  if (!newStreet || feature.properties[streetField] !== newStreet.entityId) return [];
  const {entityId, ...facts} = newStreet;
  const after = {type: 'Feature', properties: {entityId, kind: 'street', ...facts}, geometry: null};
  return [{filename: roadsFile, key: entityId, after}];
}

// A place on the street, or null for one that nothing names. Some streets are known only from an address.
function placeOnStreet({feature: {properties}}, context) {
  const {roads: [road], addresses: [address]} = usersOfStreet(properties.entityId, context);
  if (road) return middleOfRoad(road.feature);
  return address ? pointOf(address.feature.geometry) : null;
}

function townControl(edit) {
  const position = placeOnStreet(edit, edit.context);
  return position ? {settlementEntityId: value => townSelect(value, position, edit.context)} : {};
}

function renderStreetUsers(container, {feature, context}) {
  const users = usersText(usersOfStreet(feature.properties.entityId, context));
  const text = users ? `Its name is shown on ${users}, and all of them get a new one.` : 'No road and no address has this street.';
  container.append(createElementWithText('p', text));
}

function streetDeletion({feature}, context) {
  const users = usersText(usersOfStreet(feature.properties.entityId, context));
  return users ? {problem: `This street still has ${users}. Give them another street first.`} : {message: '', edits: []};
}

export const streetBehaviors = {
  street: {
    title: ({properties}) => properties.name || 'Street without a name',
    sections: () => [{title: 'Street', fields: ['name', 'name:en', 'settlementEntityId']}],
    controls: townControl,
    renderExtras: renderStreetUsers,
    problem: ({feature}, context) => streetNameProblem(feature.properties, context),
    deletion: streetDeletion
  }
};
