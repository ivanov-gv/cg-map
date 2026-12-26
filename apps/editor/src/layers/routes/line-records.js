// How a line is stored: a line has directions, a direction has variants, and a variant has the stops in order. They only
// know each other by ID, so whoever needs a line as a whole reads it here.
import {isTurnPoint} from '../shared/layer-rules.js';
import {transitFile} from '../../source-data/source-records.js';

export const fewestStops = 2;

const linkedBy = (property, entityId) => ({feature}) => feature.properties[property] === entityId;

export const directionsOf = (lineEntityId, context) =>
  context.entriesOfType('direction').filter(linkedBy('lineEntityId', lineEntityId));
export const variantsOf = (directionEntityId, context) =>
  context.entriesOfType('variant').filter(linkedBy('directionEntityId', directionEntityId));

export const servedStops = stops => stops.filter(stop => !isTurnPoint(stop));

// Every variant that stops at a place, with what it belongs to: [{line, direction, variant}].
export function servicesAt(stopEntityId, context) {
  const variants = context.entriesOfType('variant').filter(({feature}) => feature.properties.stops.includes(stopEntityId));
  return variants.map(variant => {
    const direction = context.findEntity(transitFile, variant.feature.properties.directionEntityId);
    const line = direction && context.findEntity(transitFile, direction.feature.properties.lineEntityId);
    return {line, direction, variant};
  });
}

export const lineName = ({properties}) =>
  properties.number ? `Line ${properties.number}` : (properties.name ?? 'New line');

// For how many stops the transport import gave this variant its times, or null. Nobody can edit those times here.
export function timedStopCount(variantEntityId, context) {
  const profile = context.entriesOfType('timingProfile').find(linkedBy('variantEntityId', variantEntityId));
  return profile?.feature.properties.offsets.length ?? null;
}

// Every stop has its time, so a variant with times keeps as many stops as it has. The importer refuses any other list.
// Returns why these stops cannot be recorded, or null.
export function timedStopsProblem(variantEntityId, stops, context) {
  const timedCount = timedStopCount(variantEntityId, context);
  const isAllowed = timedCount === null || timedCount === servedStops(stops).length;
  return isAllowed ? null : `has imported times for ${timedCount} stops and must keep that many`;
}
