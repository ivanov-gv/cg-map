// Lines as stops in order for each direction. The way between them is drawn along the streets; turn points force it
// through one.
import {createElementWithText} from '../../shared/dom.js';
import {isSameJSON} from '../../shared/json.js';
import {transitFile} from '../../source-data/source-records.js';
import {RoadNetwork} from '../roads/road-paths.js';
import {isTurnPoint} from '../shared/layer-rules.js';
import {directionsOf, lineName, servedStops, timedStopCount, variantsOf} from './line-records.js';
import {
  headsignOf,
  movedStop,
  newWay,
  oppositeWay,
  reversedStops,
  stopEntry,
  stopName,
  storedWays,
  wayEdits,
  wayProblem,
  waysOf
} from './line-ways.js';

const roadsFile = 'roads.geojson';
const defaultColour = '#1b75bb';
let knownNetwork = null;

// Building the network takes a moment, so it is kept until a road changes.
function networkOf(context) {
  const roads = context.entriesOf(roadsFile);
  if (knownNetwork?.roads !== roads) {
    const features = context.entriesOfType('road').map(({feature}) => feature);
    knownNetwork = {roads, network: new RoadNetwork(features)};
  }
  return knownNetwork.network;
}

const stopPosition = (stop, context) =>
  isTurnPoint(stop) ? stop.turn : (stopEntry(stop, context)?.feature.geometry.coordinates ?? null);

const stopPositions = (stops, context) => stops.map(stop => stopPosition(stop, context)).filter(Boolean);

// The way along the streets that the import knows for some directions, or null.
function recordedPath({variantKey, stops}, context) {
  const recorded = context.session.workingFeature(transitFile, variantKey)?.properties;
  return recorded?.path && isSameJSON(recorded.stops, stops) ? recorded.path : null;
}

// The way of one direction along the streets. Where the import does not know it, it is found here.
export function wayPath(way, context) {
  const recorded = recordedPath(way, context);
  if (recorded) return recorded;
  const positions = stopPositions(way.stops, context);
  const network = networkOf(context);
  return positions.slice(1).flatMap((position, index) => network.pathBetween(positions[index], position));
}

// Where a line runs, to tell whether it is in view. Straight from stop to stop is near enough for that: finding the
// streets of every line would keep the list waiting.
const lineCourse = (line, context) =>
  storedWays(line, context)
    .map(way => recordedPath(way, context) ?? stopPositions(way.stops, context))
    .filter(positions => positions.length > 0);

const shownIndexOf = edit => Math.min(edit.extras.shownWay ?? 0, waysOf(edit).length - 1);
const shownWayOf = edit => waysOf(edit)[shownIndexOf(edit)];

// Changes the shown way and draws it again.
function changeWay(edit, change) {
  const shownIndex = shownIndexOf(edit);
  edit.setExtras({ways: waysOf(edit).map((way, index) => (index === shownIndex ? {...way, ...change(way)} : way))});
}

const changeStops = (edit, change) => changeWay(edit, ({stops}) => ({stops: change(stops)}));

function button(label, run) {
  const element = createElementWithText('button', label);
  element.type = 'button';
  element.onclick = run;
  return element;
}

function buttonRow(...buttons) {
  const row = document.createElement('div');
  row.className = 'button-row';
  row.append(...buttons);
  return row;
}

function smallButton(label, accessibleName, run, isDisabled = false) {
  const element = button(label, run);
  element.setAttribute('aria-label', accessibleName);
  element.disabled = isDisabled;
  return element;
}

// A row can be dragged to another place, and moved with its buttons from the keyboard.
function installRowDragging(row, index, edit) {
  row.draggable = true;
  row.ondragstart = event => event.dataTransfer.setData('text/plain', String(index));
  row.ondragover = event => event.preventDefault();
  row.ondrop = event => {
    event.preventDefault();
    const from = Number(event.dataTransfer.getData('text/plain'));
    if (Number.isInteger(from) && from !== index) changeStops(edit, stops => movedStop(stops, from, index));
  };
}

function stopRow(stop, index, stops, edit) {
  const {context} = edit;
  const row = document.createElement('li');
  row.className = isTurnPoint(stop) ? 'route-stop route-turn' : 'route-stop';
  const number = servedStops(stops.slice(0, index + 1)).length;
  const name = stopName(stop, context);
  row.append(createElementWithText('span', isTurnPoint(stop) ? name : `${number} · ${name}`));
  if (context.isPhone()) return row;
  installRowDragging(row, index, edit);
  const moveTo = target => () => changeStops(edit, list => movedStop(list, index, target));
  row.append(
    smallButton('↑', `Move ${name} up`, moveTo(index - 1), index === 0),
    smallButton('↓', `Move ${name} down`, moveTo(index + 1), index === stops.length - 1),
    smallButton('×', `Remove ${name}`, () => changeStops(edit, list => list.toSpliced(index, 1)))
  );
  return row;
}

// Stops are added one after another until someone is done.
async function addStops(edit) {
  while (edit.isOpen()) {
    const count = servedStops(shownWayOf(edit.latest()).stops).length;
    const picked = await edit.context.pick('stop', `Click stops in the order the line serves them · ${count}`, 'Done');
    if (!picked || !edit.isOpen()) return;
    changeStops(edit.latest(), stops => [...stops, picked.feature.properties.entityId]);
  }
}

// Where a turn point makes the line longest the least.
export function turnIndex(positions, coordinate) {
  let best = {index: positions.length, detour: Infinity};
  for (let index = 1; index < positions.length; index += 1) {
    const [from, to] = [positions[index - 1], positions[index]];
    if (!from || !to) continue;
    const length = (first, second) => Math.hypot(second[0] - first[0], second[1] - first[1]);
    const detour = length(from, coordinate) + length(coordinate, to) - length(from, to);
    if (detour < best.detour) best = {index, detour};
  }
  return best.index;
}

async function addTurn(edit) {
  const coordinate = await edit.context.pickPoint('Click the street the line must take');
  if (!coordinate || !edit.isOpen()) return;
  // Between the two stops whose way it bends least.
  changeStops(edit.latest(), stops => {
    const positions = stops.map(stop => stopPosition(stop, edit.context));
    return stops.toSpliced(turnIndex(positions, coordinate), 0, {turn: coordinate});
  });
}

function wayTabs(edit) {
  const shownIndex = shownIndexOf(edit);
  const tabs = waysOf(edit).map((way, index) => {
    const tab = button(headsignOf(way, edit.context) || `Direction ${index + 1}`, () => edit.setExtras({shownWay: index}));
    tab.setAttribute('aria-pressed', String(index === shownIndex));
    return tab;
  });
  return buttonRow(...tabs);
}

// The stops of the other direction in reverse, as a place to start from.
function copyFromOther(edit) {
  const ways = waysOf(edit);
  if (ways.length === 1) {
    edit.setExtras({ways: [...ways, newWay(reversedStops(ways[0].stops))], shownWay: 1});
    return;
  }
  const source = oppositeWay(ways[shownIndexOf(edit)], ways, stop => stopPosition(stop, edit.context));
  if (source) changeStops(edit, () => reversedStops(source.stops));
}

function headsignField(edit) {
  const label = createElementWithText('label', 'Goes to');
  const input = document.createElement('input');
  input.value = shownWayOf(edit).headsign;
  input.placeholder = headsignOf(shownWayOf(edit), edit.context);
  // Two variants of one direction share what the bus says.
  input.onchange = () => {
    const {directionKey} = shownWayOf(edit);
    const headsign = input.value.trim();
    edit.setExtras({ways: waysOf(edit).map(way => (way.directionKey === directionKey ? {...way, headsign} : way))});
  };
  label.append(input);
  return label;
}

function timesHint({variantKey}, context) {
  const variant = context.session.workingFeature(transitFile, variantKey);
  const count = variant && timedStopCount(variant.properties.entityId, context);
  if (!count) return [];
  const text = `The import has times for its ${count} stops. They can be reordered and exchanged, and stay ${count}.`;
  const hint = createElementWithText('p', text);
  hint.className = 'hint';
  return [hint];
}

function wayActions(edit) {
  const hasOneWay = waysOf(edit).length === 1;
  return buttonRow(
    button('Add stop', () => addStops(edit)),
    button('Add turn', () => addTurn(edit)),
    button(hasOneWay ? 'Add the other direction' : 'Copy from the other direction', () => copyFromOther(edit))
  );
}

function renderLine(container, edit) {
  const {context, feature} = edit;
  const way = shownWayOf(edit);
  const {stops} = way;
  const stopCount = servedStops(stops).length;
  const turnCount = stops.length - stopCount;
  const heading = createElementWithText('h3', `Stops in order · ${stopCount}${turnCount ? ` + ${turnCount} turn` : ''}`);
  heading.className = 'section-title';
  const list = document.createElement('ol');
  list.className = 'route-stops';
  list.append(...stops.map((stop, index) => stopRow(stop, index, stops, edit)));
  const editingControls = context.isPhone() ? [] : [headsignField(edit)];
  container.append(wayTabs(edit), ...editingControls, heading, list);
  if (!context.isPhone()) container.append(...timesHint(way, context), wayActions(edit));
  context.showPath(wayPath(way, context), feature.properties.colour ?? defaultColour);
}

const servesAny = (line, stopIds, context) =>
  storedWays(line, context).some(({stops}) => stops.some(stop => stopIds.has(stop)));

// Towns number their lines on their own, so a number is taken only where another line with it serves the same stops.
function twinOf({key, feature, before, ways}, context) {
  const {number, network} = feature.properties;
  const isUnchanged = before?.properties.number === number && before?.properties.network === network;
  if (!number || isUnchanged) return null;
  const stopIds = new Set(ways.flatMap(({stops}) => servedStops(stops)));
  const isTwin = other =>
    other.key !== key &&
    other.feature.properties.number === number &&
    other.feature.properties.network === network &&
    servesAny(other.feature, stopIds, context);
  return context.entriesOfType('line').find(isTwin);
}

function lineProblem({key, feature, before, extras}, context) {
  const {number, name} = feature.properties;
  if (!number && !name) return 'A line needs a number or a name.';
  const ways = waysOf({feature, extras, context});
  if (twinOf({key, feature, before, ways}, context)) return `Line ${number} already exists in this network.`;
  const hasOpenWays = !before || extras.ways !== undefined;
  return hasOpenWays ? (ways.map(way => wayProblem(way, context)).find(Boolean) ?? null) : null;
}

// Its directions and their stops go with the line. The stops themselves stay on the map.
function lineDeletion({feature}, context) {
  const directions = directionsOf(feature.properties.entityId, context);
  const variants = directions.flatMap(direction => variantsOf(direction.feature.properties.entityId, context));
  const isTimed = variants.some(variant => timedStopCount(variant.feature.properties.entityId, context) !== null);
  if (isTimed) return {problem: `${lineName(feature)} has times from the transport import, which cannot be deleted here.`};
  const edits = [...directions, ...variants].map(({filename, key}) => ({filename, key, after: null}));
  return {message: 'The stops stay.', edits};
}

const directionTitle = ({properties}) => `Direction to ${properties.headsign}`;

export const routeBehaviors = {
  line: {
    kind: ({properties}) => (properties.network === 'intercity' ? 'Intercity line' : 'Bus line'),
    title: lineName,
    sections: (_feature, {context}) =>
      context.isPhone() ? [] : [{title: 'Line', fields: ['number', 'name', 'network', 'colour']}],
    course: lineCourse,
    renderExtras: renderLine,
    problem: lineProblem,
    companionEdits: wayEdits,
    isViewOnly: context => context.isPhone(),
    deletion: lineDeletion
  },
  direction: {title: directionTitle},
  variant: {
    title({properties}, context) {
      const direction = context.findEntity(transitFile, properties.directionEntityId);
      return direction ? `Stops · ${directionTitle(direction.feature)}` : 'Stops of a direction';
    }
  }
};
