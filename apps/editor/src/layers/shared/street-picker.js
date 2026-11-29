// The street chooser is shared by places and building addresses: it names a street object, never a typed street name.
import {openEntityPickerDialog} from './entity-picker.js';
import {objectName} from './object-names.js';
import {entryEntityId, isStreetTarget} from './link-targets.js';

const roadsFile = 'roads.geojson';

export function chooseStreet(entries, onChosen) {
  const streets = entries
    .filter(({feature}) => isStreetTarget(feature))
    .sort((first, second) => objectName(first.feature, roadsFile).localeCompare(objectName(second.feature, roadsFile)));
  openEntityPickerDialog(
    'Choose a street',
    streets.map(entry => ({label: objectName(entry.feature, roadsFile), value: entryEntityId(entry)})),
    onChosen
  );
}
