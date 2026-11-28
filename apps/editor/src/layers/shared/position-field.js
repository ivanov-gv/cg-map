// An owner-set position is chosen on the map, then kept in the form as its stored coordinate pair.
import {chosenField} from '../../inspector/form-controls.js';

const asText = value => (Array.isArray(value) ? JSON.stringify(value) : (value ?? ''));

export function positionFieldControl(field, edit, {prompt, buttonLabel = 'Choose', clearLabel = 'Clear'}) {
  return value =>
    chosenField(
      field,
      asText(value),
      buttonLabel,
      async (_current, onChosen) => {
        const coordinate = await edit.context.pickPoint(prompt);
        if (!coordinate || !edit.isOpen()) return;
        onChosen(JSON.stringify(coordinate));
      },
      clearLabel
    );
}
