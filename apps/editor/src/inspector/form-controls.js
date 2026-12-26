// Fields someone does not type freely: the street of an address and the opening hours. Each keeps its value in a normal
// form field, so Apply reads it like any other.
import {createElementWithText} from '../shared/dom.js';
import {editOpeningHours} from '../layers/places/opening-hours-dialog.js';
import {pointOf} from '../geometry/interior-point.js';
import {chooseStreet} from '../layers/addresses/street-dialog.js';
import {streetName} from '../layers/addresses/street-choices.js';

const roadsFile = 'roads.geojson';
const streetField = 'addr:streetEntityId';

function readOnlyField(value) {
  const input = document.createElement('input');
  input.value = value ?? '';
  input.readOnly = true;
  return input;
}

function chooseButton(label, run) {
  const button = createElementWithText('button', label);
  button.type = 'button';
  button.onclick = run;
  return button;
}

function chosenFieldElement(...children) {
  const wrapper = document.createElement('span');
  wrapper.className = 'chosen-field';
  wrapper.append(...children);
  return wrapper;
}

// The form reads its values again on input. The choice was made in a dialog, so the button gets the focus back.
function announceChoice(field, button) {
  field.dispatchEvent(new Event('input', {bubbles: true}));
  button.focus();
}

function openingHoursField(value) {
  const input = readOnlyField(value);
  input.name = 'opening_hours';
  const button = chooseButton('Edit', () =>
    editOpeningHours(input.value, chosen => {
      input.value = chosen;
      announceChoice(input, button);
    })
  );
  return chosenFieldElement(input, button);
}

// The form records which street it is; its name is only shown.
function streetFieldElement(value, position, context) {
  const shownName = readOnlyField(streetName(value, context));
  shownName.setAttribute('aria-label', 'Street');
  const chosenId = document.createElement('input');
  chosenId.type = 'hidden';
  chosenId.name = streetField;
  chosenId.value = value ?? '';
  const button = chooseButton('Choose', () =>
    chooseStreet(context.entriesOf(roadsFile), position, street => {
      chosenId.value = street?.entityId ?? '';
      shownName.value = street?.name ?? '';
      announceChoice(chosenId, button);
    })
  );
  return chosenFieldElement(shownName, chosenId, button);
}

// Controls by property name, for the object being edited. Without a place nothing is near it, so it has no street yet.
export function formControls({feature, context}) {
  const position = pointOf(feature.geometry);
  return {
    opening_hours: openingHoursField,
    ...(position ? {[streetField]: value => streetFieldElement(value, position, context)} : {})
  };
}
