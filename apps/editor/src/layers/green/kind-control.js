// The list of kinds for one type of object. A file has kinds for several, and a park cannot become a protected area, nor a
// lake a line.
import {valueLabel} from '../../inspector/field-catalog.js';
import {createElementWithText} from '../../shared/dom.js';

export const kindControl = kinds => value => {
  const select = document.createElement('select');
  select.name = 'kind';
  const values = new Set([...(value === undefined ? [''] : [value]), ...kinds]);
  for (const kind of values) {
    const option = createElementWithText('option', kind === '' ? 'Choose…' : valueLabel('kind', kind));
    option.value = kind;
    select.append(option);
  }
  select.value = value ?? '';
  return select;
};
