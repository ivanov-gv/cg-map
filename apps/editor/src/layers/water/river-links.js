// Which line of water an area or a canyon edge belongs to. A wide river is a line that says where it flows and areas that
// say how wide it is, and both edges of a canyon belong to the river below.
import {fieldLabel, valueLabel} from '../../inspector/field-catalog.js';
import {createElementWithText} from '../../shared/dom.js';
import {withFacts} from '../buildings/facts.js';
import {boundsOf} from '../roads/road-graph.js';
import {surfaceFile} from './shared-ground.js';

const canyonRimsFile = 'canyon-rims.geojson';
const linkedLineKinds = new Set(['river', 'stream', 'canal']);
// About three kilometres: far enough for a canyon, and near enough that the list stays short.
const nearbyDegrees = 0.03;

export const isLinkedLine = ({feature}) => linkedLineKinds.has(feature.properties.kind);
const nameOf = ({feature: {properties}}) => properties.name || `${valueLabel('kind', properties.kind)} without a name`;

function isNearby(shape, line) {
  const [west, south, east, north] = boundsOf(shape);
  const [otherWest, otherSouth, otherEast, otherNorth] = boundsOf(line);
  return (
    otherWest <= east + nearbyDegrees &&
    otherEast >= west - nearbyDegrees &&
    otherSouth <= north + nearbyDegrees &&
    otherNorth >= south - nearbyDegrees
  );
}

// The rivers near a shape by name. A river that is stored in several pieces is one, and a namesake is told by its number.
// Nothing can belong to one with a ditch among its pieces, however near the others are.
export function nearbyRivers(shape, context) {
  if (!shape.geometry) return [];
  const allLines = context.entriesOfType('waterway');
  const idOf = ({feature}) => feature.properties.entityId;
  const unlinkedIds = new Set(allLines.filter(entry => !isLinkedLine(entry)).map(idOf));
  const lines = allLines.filter(entry => !unlinkedIds.has(idOf(entry)) && isNearby(shape, entry.feature));
  const riverById = new Map(lines.map(entry => [entry.feature.properties.entityId, nameOf(entry)]));
  const rivers = [...riverById].map(([entityId, name]) => ({entityId, name}));
  return rivers.toSorted((first, second) => first.name.localeCompare(second.name));
}

function riverLabel({entityId, name}, rivers) {
  const hasNamesake = rivers.some(other => other.entityId !== entityId && other.name === name);
  return hasNamesake ? `${name} · ${entityId}` : name;
}

// A list of the rivers nearby, with the one it names already wherever that is.
export const riverControls = ({feature, context}) => ({
  riverEntityId: value => {
    const nearby = nearbyRivers(feature, context);
    const isListed = value === undefined || nearby.some(({entityId}) => entityId === value);
    const named = isListed ? null : context.findEntity(surfaceFile, value);
    const rivers = isListed ? nearby : [{entityId: value, name: named ? nameOf(named) : value}, ...nearby];
    const select = document.createElement('select');
    select.name = 'riverEntityId';
    select.setAttribute('aria-label', fieldLabel('riverEntityId'));
    const none = createElementWithText('option', '— not recorded');
    none.value = '';
    select.append(none);
    for (const river of rivers) {
      const option = createElementWithText('option', riverLabel(river, rivers));
      option.value = river.entityId;
      select.append(option);
    }
    select.value = value ?? '';
    return select;
  }
});

// Whether other lines are pieces of the same river: long ones are stored in several.
const hasOtherPieces = ({key, feature}, context) =>
  context
    .entriesOf(surfaceFile)
    .some(entry => entry.key !== key && entry.feature.properties.entityId === feature.properties.entityId);

// The edits by which everything that belongs to a river belongs to none.
function unlinkingEdits({feature: river}, context) {
  const {entityId} = river.properties;
  return [surfaceFile, canyonRimsFile].flatMap(filename =>
    context
      .entriesOf(filename)
      .filter(({feature}) => feature.properties.riverEntityId === entityId)
      .map(({key, feature}) => ({filename, key, after: withFacts(feature, {riverEntityId: undefined})}))
  );
}

// When the last piece of a river goes, what belonged to it belongs to no river.
export const riverLinkEdits = (river, context) => (hasOtherPieces(river, context) ? [] : unlinkingEdits(river, context));

// Why one piece of a river cannot become a line that nothing belongs to, or null. Areas and canyon edges name the whole
// river, so they can neither keep it nor lose it for one of its pieces.
export function lostPieceProblem(river, context) {
  const isNamedByOthers = hasOtherPieces(river, context) && unlinkingEdits(river, context).length > 0;
  return isNamedByOthers
    ? 'This is one of several pieces of a river that areas or canyon edges belong to, so it stays a river, a stream or a canal.'
    : null;
}
