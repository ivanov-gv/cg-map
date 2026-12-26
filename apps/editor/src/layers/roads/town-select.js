import {createElementWithText} from '../../shared/dom.js';
import {townsNear} from './street-records.js';

const shownTownCount = 12;

function townOption(value, text) {
  const option = createElementWithText('option', text);
  option.value = value;
  return option;
}

// The town of a street, picked from those close to a place on it.
export function townSelect(value, coordinate, context) {
  const towns = townsNear(coordinate, context).filter(({entityId}, index) => index < shownTownCount || entityId === value);
  const select = document.createElement('select');
  select.name = 'settlementEntityId';
  select.append(townOption('', 'In no town'), ...towns.map(({entityId, name}) => townOption(entityId, name)));
  select.value = value ?? '';
  return select;
}
