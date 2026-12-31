// What a road is called. Its name is that of its street, which is stored once for all roads of the street.
import {valueLabel} from '../../inspector/field-catalog.js';
import {streetName} from '../addresses/street-choices.js';

// The name of the street, or else the number of the road, or what kind of road it is.
export const roadName = ({properties: {streetEntityId, ref, kind}}, context) =>
  streetName(streetEntityId, context) || ref || valueLabel('kind', kind ?? 'road');
