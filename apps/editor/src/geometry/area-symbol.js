// The symbol of an area that is a place, such as a hotel that is a whole building. The map draws it at a point that the
// area stores as its iconPoint. The point of a place without an outline is the place itself, so it has none.
import {isArea} from './area-magnet.js';

export const symbolPoint = ({geometry, properties}) => (isArea(geometry) ? (properties.iconPoint ?? null) : null);

export const withSymbolAt = (feature, coordinates) => ({
  ...feature,
  properties: {...feature.properties, iconPoint: coordinates}
});
