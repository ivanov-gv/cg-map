// What a place is. The sources state it in one of nine facts, such as shop=bakery, and a place can have several. The form
// offers them all as one choice; each one stays its own fact.
import {valueLabel} from '../../inspector/field-catalog.js';
import {placeRoles, usualValuesOf} from '../../inspector/usual-values.js';
import {createElementWithText} from '../../shared/dom.js';

const placesFile = 'places.geojson';
// The whole choice stands in the form in place of this field.
export const roleFieldName = 'amenity';

const roleGroups = {
  amenity: {name: 'Services', single: 'service'},
  shop: {name: 'Shops', single: 'shop'},
  tourism: {name: 'Tourism', single: 'tourist place'},
  historic: {name: 'History', single: 'historic place'},
  craft: {name: 'Crafts', single: 'craft'},
  office: {name: 'Offices', single: 'office'},
  healthcare: {name: 'Health', single: 'health service'},
  man_made: {name: 'Structures', single: 'structure'},
  leisure: {name: 'Leisure', single: 'leisure place'}
};

const isStated = value => value !== undefined && value !== '';
const statedRoles = properties => placeRoles.filter(role => isStated(properties[role]));

export const hasRole = properties => statedRoles(properties).length > 0;

// "yes" only says that it is a shop, not which one.
function roleValueLabel(role, value) {
  if (value !== 'yes') return valueLabel(role, value);
  const {single} = roleGroups[role];
  return `${single.charAt(0).toUpperCase()}${single.slice(1)}, not said which`;
}

// "Cafe": the fact that gives a place its symbol on the map, which is the first one it has. Empty without any.
export function roleText(properties) {
  const [role] = statedRoles(properties);
  return role ? roleValueLabel(role, properties[role]) : '';
}

function optionElement(role, value, label) {
  const option = createElementWithText('option', label);
  option.value = `${role}=${value}`;
  return option;
}

function roleGroupElement(role, values) {
  const group = document.createElement('optgroup');
  group.label = roleGroups[role].name;
  const labelled = values.map(value => ({value, label: roleValueLabel(role, value)}));
  labelled.sort((first, second) => first.label.localeCompare(second.label));
  group.append(
    ...labelled.map(({value, label}) => optionElement(role, value, label)),
    optionElement(role, '', `Other ${roleGroups[role].single}…`)
  );
  return group;
}

function hiddenField(name, value) {
  const field = document.createElement('input');
  field.type = 'hidden';
  field.name = name;
  field.value = value ?? '';
  return field;
}

function parsedChoice(choice) {
  if (choice === '') return {role: null, value: ''};
  const separator = choice.indexOf('=');
  return {role: choice.slice(0, separator), value: choice.slice(separator + 1)};
}

// One choice among the values of some roles. fields hold what the form records, {role: input}.
function roleChoice({label, role, value, roles, usualValues, fields}) {
  const select = document.createElement('select');
  select.setAttribute('aria-label', label);
  const none = createElementWithText('option', '— not recorded');
  none.value = '';
  const valuesOf = name => [...new Set([...(name === role ? [value] : []), ...(usualValues[name] ?? [])])];
  select.append(none, ...roles.map(name => roleGroupElement(name, valuesOf(name))));
  select.value = role ? `${role}=${value}` : '';
  const other = document.createElement('input');
  other.hidden = true;
  other.setAttribute('aria-label', `${label}, in other words`);
  let chosenRole = role;
  // Before the form reads its fields, which it does when this same event reaches it.
  select.oninput = () => {
    const chosen = parsedChoice(select.value);
    if (chosenRole) fields[chosenRole].value = '';
    chosenRole = chosen.role;
    if (chosenRole) fields[chosenRole].value = chosen.value;
    other.hidden = !chosenRole || chosen.value !== '';
    other.value = '';
    if (!other.hidden) other.focus();
  };
  other.oninput = () => {
    fields[chosenRole].value = other.value;
  };
  return [select, other];
}

// The first role can become any other one that is still free. What else a place is stays, and can only change its value.
function roleControl(properties, usualValues) {
  const [mainRole = null, ...furtherRoles] = statedRoles(properties);
  const fields = Object.fromEntries(placeRoles.map(role => [role, hiddenField(role, properties[role])]));
  const choice = (label, role, roles) =>
    roleChoice({label, role, value: properties[role], roles, usualValues, fields});
  const wrapper = document.createElement('span');
  wrapper.append(
    ...choice('What it is', mainRole, placeRoles.filter(role => !furtherRoles.includes(role))),
    ...furtherRoles.flatMap(role => choice(`Also · ${roleGroups[role].name}`, role, [role])),
    ...Object.values(fields)
  );
  return wrapper;
}

// The control for an object whose form is open, as a behavior's controls() gives it.
export const roleControls = ({feature, context}) => ({
  [roleFieldName]: () => roleControl(feature.properties, usualValuesOf(placesFile, placeRoles, context))
});
