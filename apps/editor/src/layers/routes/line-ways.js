// The ways of the line that is open: where each goes and its stops in order. In the sources a way is a direction and a
// variant of it, two records of their own, so an open edit keeps its ways beside the line and Apply writes both.
// A way is {directionKey, variantKey, headsign, stops}; a stop is the ID of its place or a turn point {turn: [lon, lat]}.
import {distanceMetres} from '../../geometry/geometry-measures.js';
import {withFacts} from '../buildings/facts.js';
import {isTurnPoint} from '../shared/layer-rules.js';
import {transitFile, wrappedRecord} from '../../source-data/source-records.js';
import {directionsOf, fewestStops, servedStops, timedStopsProblem, variantsOf} from './line-records.js';

const placesFile = 'places.geojson';
const newKey = () => `local:${crypto.randomUUID()}`;

export const newWay = (stops = []) => ({directionKey: newKey(), variantKey: newKey(), headsign: '', stops});

function waysOfDirection({key, feature}, context) {
  const {entityId, headsign} = feature.properties;
  const direction = {directionKey: key, headsign};
  const variants = variantsOf(entityId, context);
  if (variants.length === 0) return [{...newWay(), ...direction}];
  return variants.map(variant => ({...direction, variantKey: variant.key, stops: variant.feature.properties.stops}));
}

export const storedWays = ({properties}, context) =>
  directionsOf(properties.entityId, context).flatMap(direction => waysOfDirection(direction, context));

// The ways as they are in the open edit. A new line starts with one that has no stops yet.
export function waysOf({feature, extras, context}) {
  const ways = extras.ways ?? storedWays(feature, context);
  return ways.length > 0 ? ways : [newWay()];
}

export const stopEntry = (stopEntityId, context) => context.findEntity(placesFile, stopEntityId);

export function stopName(stop, context) {
  if (isTurnPoint(stop)) return 'Turn · not a stop';
  return stopEntry(stop, context)?.feature.properties.name ?? `Stop ${stop}`;
}

// What the bus says at its front: by default where it ends.
export function headsignOf({headsign, stops}, context) {
  const lastStop = servedStops(stops).at(-1);
  return headsign || (lastStop ? stopName(lastStop, context) : '');
}

export function movedStop(stops, from, to) {
  const next = stops.toSpliced(from, 1);
  return next.toSpliced(to, 0, stops[from]);
}

// The other way: the same stops in reverse. Turn points belong to a street and a direction, so they are not copied.
export const reversedStops = stops => servedStops(stops).toReversed();

const endsOf = ({stops}) => [stops.at(0), stops.at(-1)];

// The way that runs against this one, or null when there is none with stops. A line can have more than two: its way back
// is the one that begins near where this one ends, and ends near where it begins. The two sides of a street have stops of
// their own, so only the distance tells. positionOf gives the place of a stop.
export function oppositeWay(way, ways, positionOf) {
  const others = ways.filter(other => other !== way && other.stops.length > 0);
  if (others.length === 0) return null;
  if (way.stops.length === 0) return others[0];
  const [first, last] = endsOf(way).map(positionOf);
  const distanceBetween = (from, to) => (from && to ? distanceMetres(from, to) : Infinity);
  const distanceOf = other => {
    const [otherFirst, otherLast] = endsOf(other).map(positionOf);
    return distanceBetween(last, otherFirst) + distanceBetween(first, otherLast);
  };
  return others.reduce((nearest, other) => (distanceOf(other) < distanceOf(nearest) ? other : nearest));
}

const variantIdOf = ({variantKey}, context) =>
  context.session.workingFeature(transitFile, variantKey)?.properties.entityId ?? variantKey;

// Why a way cannot be recorded, or null.
export function wayProblem(way, context) {
  const name = `The direction to ${headsignOf(way, context) || 'nowhere yet'}`;
  if (servedStops(way.stops).length < fewestStops) return `${name} needs at least two stops.`;
  const problem = timedStopsProblem(variantIdOf(way, context), way.stops, context);
  return problem && `${name} ${problem}.`;
}

// The record as it stands with these facts, or a new one.
function recordEdit(recordKind, key, facts, context) {
  const recorded = context.session.workingFeature(transitFile, key);
  const after = withFacts(recorded ?? wrappedRecord(recordKind, {entityId: key}), facts);
  return {filename: transitFile, key, after};
}

// The directions and variants that say what the ways of the open line say.
export function wayEdits({feature, extras}, context) {
  const lineEntityId = feature.properties.entityId;
  return (extras.ways ?? []).flatMap(way => {
    const headsign = headsignOf(way, context);
    const direction = recordEdit('direction', way.directionKey, {lineEntityId, headsign}, context);
    const directionEntityId = direction.after.properties.entityId;
    return [direction, recordEdit('variant', way.variantKey, {directionEntityId, stops: way.stops}, context)];
  });
}
