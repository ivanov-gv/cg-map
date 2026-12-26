// Asks for the facts of a street that the map does not have yet.
import {createElementWithText} from '../../shared/dom.js';
import {fieldLabel} from '../../inspector/field-catalog.js';
import {townSelect} from './town-select.js';
import {likelyTownId, streetNameProblem} from './street-records.js';

const longestName = 120;

function textField(name, isRequired) {
  const input = document.createElement('input');
  input.name = name;
  input.maxLength = longestName;
  input.required = isRequired;
  return labelled(name, input);
}

function labelled(name, control) {
  const label = createElementWithText('label', fieldLabel(name));
  label.append(control);
  return label;
}

function buttonRow(onCancel) {
  const row = document.createElement('div');
  row.className = 'button-row';
  const cancel = createElementWithText('button', 'Cancel');
  cancel.type = 'button';
  cancel.onclick = onCancel;
  const confirm = createElementWithText('button', 'Use this street');
  confirm.type = 'submit';
  row.append(cancel, confirm);
  return row;
}

function noticeElement() {
  const notice = createElementWithText('p', '');
  notice.className = 'notice';
  notice.setAttribute('role', 'alert');
  notice.hidden = true;
  return notice;
}

// The facts in the form. What was left empty is no fact.
function streetFacts(form) {
  const typed = [...new FormData(form)].map(([name, value]) => [name, value.trim()]);
  return Object.fromEntries(typed.filter(([, value]) => value !== ''));
}

// onNamed gets {name, 'name:en', settlementEntityId} of the new street. coordinate is a place on it.
export function askForNewStreet(coordinate, context, onNamed) {
  const dialog = document.createElement('dialog');
  dialog.className = 'dialog';
  dialog.setAttribute('aria-label', 'New street');
  const form = document.createElement('form');
  const notice = noticeElement();
  form.append(
    createElementWithText('h3', 'New street'),
    textField('name', true),
    textField('name:en', false),
    labelled('settlementEntityId', townSelect(likelyTownId(coordinate, context), coordinate, context)),
    notice,
    buttonRow(() => dialog.close())
  );
  form.onsubmit = event => {
    event.preventDefault();
    const facts = streetFacts(form);
    const problem = streetNameProblem(facts, context);
    notice.textContent = problem ?? '';
    notice.hidden = !problem;
    if (problem) return;
    dialog.close();
    onNamed(facts);
  };
  dialog.onclose = () => dialog.remove();
  dialog.append(form);
  document.body.append(dialog);
  dialog.showModal();
}
