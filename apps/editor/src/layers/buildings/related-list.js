// The rows and buttons with which an inspector lists what belongs to an object.
import {createElementWithText} from '../../shared/dom.js';

export function rowButton(title, detail, run) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'related-row';
  button.append(createElementWithText('strong', title), createElementWithText('span', detail));
  button.onclick = run;
  return button;
}

export function actionButton(label, run) {
  const button = createElementWithText('button', label);
  button.type = 'button';
  button.className = 'related-action';
  button.onclick = run;
  return button;
}

export function relatedSection(title, rows, actions = []) {
  const section = document.createElement('section');
  const heading = createElementWithText('h3', `${title} · ${rows.length}`);
  heading.className = 'section-title';
  section.append(heading, ...rows, ...actions);
  return section;
}
