// A junction of the road graph, as something to open and edit: which roads meet, on which level, what stands there and
// which turns are allowed. It is no object of a source file. What changes is the roads, the lights and the turn rules.
import {createElementWithText} from '../../shared/dom.js';
import {valueLabel} from '../../inspector/field-catalog.js';
import {nearestPointOnLine} from '../../geometry/geometry-measures.js';
import {joiningPoint} from '../../geometry/line-joining.js';
import {GraphChanges} from './graph-changes.js';
import {
  disconnectEdits,
  disconnectProblem,
  finishedEdits,
  joinEdits,
  junctionEdits,
  jointWithChoices,
  levelChoiceKey,
  splitEdits
} from './joint-edits.js';
import {
  boundsAround,
  entriesWithin,
  graphIndexOf,
  isRoad,
  jointNear,
  levelAtPlace,
  levelsOfNodes,
  placeKey,
  recordsAt
} from './road-graph.js';
import {compassOf, ruleOfTurn, turnKey, turnsAt} from './road-junctions.js';
import {roadName} from './road-names.js';

const roadsFile = 'roads.geojson';
const highestLevel = 5;

// The name under which the inspector knows a junction.
export const junctionFile = 'road-junction';

// What the inspector may do with a junction: move it. Its facts are not properties of one object.
export const junctionRule = {operations: ['modify'], geometries: ['Point'], properties: {}, editableKinds: [undefined]};

// An entry for the junction at this point. Its key is local, because no source file has it, and says exactly where it is.
export const junctionEntry = coordinate => ({
  filename: junctionFile,
  key: `local:${placeKey(coordinate)}`,
  feature: {type: 'Feature', properties: {}, geometry: {type: 'Point', coordinates: coordinate}}
});

// A junction stands for the roads around it and has no working feature. Any other selection opens its current one.
export const featureForEntry = (entry, session) =>
  entry.filename === junctionFile ? entry.feature : session.workingFeature(entry.filename, entry.key);

const coordinateOfKey = key => key.slice('local:'.length).split(' ').map(Number);

// The levels a road can be on, the highest first, as the choices of a select.
export function levelOptions() {
  return Array.from({length: 2 * highestLevel + 1}, (_unused, index) => {
    const level = highestLevel - index;
    const option = createElementWithText('option', level === 0 ? '0 · on the ground' : String(level));
    option.value = String(level);
    return option;
  });
}

// The nearest place of every road close to a point on the screen, for joining one. ignoredKeys are the roads that move
// along. With one level shown, only its roads are joined.
export function joinableRoads(coordinate, {map, entriesOf, shownLevel}, ignoredKeys = new Set()) {
  const entries = entriesOf(roadsFile);
  const levelOfNode = levelsOfNodes(entries);
  const level = shownLevel?.() ?? null;
  return entriesWithin(entries, boundsAround(coordinate, map))
    .filter(entry => isRoad(entry) && !ignoredKeys.has(entry.key))
    .map(({feature}) => ({...nearestPointOnLine(coordinate, feature.geometry.coordinates), feature}))
    .filter(({coordinate: place, feature}) => level === null || levelAtPlace(feature, place, levelOfNode) === level)
    .map(candidate => ({...candidate, points: candidate.feature.geometry.coordinates}));
}

const jointOfEntry = ({key}, context) => jointNear(coordinateOfKey(key), context.entriesOf(roadsFile));

const uniqueNames = (entries, context) => [...new Set(entries.map(({feature}) => roadName(feature, context)))];
const levelText = level => (level === 0 ? 'on the ground' : `on level ${level}`);
const missedName = ({missed}, context) => roadName(missed.entry.feature, context);
const roadsOf = joint => joint.roads ?? joint.members.map(({entry}) => entry);

// What a joint is, in a few words. ownKey is the road someone reads about, which is not named again.
export function jointStatusText(joint, context, ownKey = null) {
  if (!joint) return 'Not drawn yet';
  const others = roadsOf(joint).filter(({key}) => key !== ownKey);
  const names = uniqueNames(others, context).join(', ');
  const textByStatus = {
    deadEnd: 'Dead end',
    cutOff: 'Goes on outside the detailed map',
    joined: `Joins ${names || 'itself'}`,
    apart: `Touches ${names}, on another level`,
    crossing: `Crosses ${names}`,
    passing: 'Goes on here'
  };
  if (joint.status === 'near') return `Ends beside ${missedName(joint, context)}`;
  return textByStatus[joint.status];
}

function summaryOf(joint, context) {
  const count = roadsOf(joint).length;
  if (joint.status === 'alone') return 'No road has a point here.';
  if (joint.status === 'passing') return 'One road passes here.';
  if (joint.status === 'deadEnd') return 'One road ends here and joins no other.';
  if (joint.status === 'cutOff') return 'The detailed map ends here, and the road goes on.';
  if (joint.status === 'joined' && count === 1) return 'A ring begins here and joins no other road.';
  if (joint.status === 'joined') return `${count} roads join here ${levelText(joint.groups[0].level)}.`;
  if (joint.status === 'near') return `This road ends beside ${missedName(joint, context)} and does not join it.`;
  if (joint.status === 'crossing') return 'These roads cross on one level and do not join.';
  return 'These roads touch on different levels, so they do not all join.';
}

function paragraph(text, className = 'hint') {
  const element = createElementWithText('p', text);
  element.className = className;
  return element;
}

function button(label, run) {
  const element = createElementWithText('button', label);
  element.type = 'button';
  element.onclick = run;
  return element;
}

function heading(text) {
  const element = createElementWithText('h3', text);
  element.className = 'section-title';
  return element;
}

// Changes that are whole on their own are recorded at once, with Undo in the toast.
function recordAtOnce(edit, {edits, problem}, message) {
  if (edit.hasUnappliedEdit()) edit.showProblem('Apply or Cancel what you changed here first.');
  else if (problem) edit.showProblem(problem);
  else edit.replaceWith(edits, message);
}

function levelControl(member, edit) {
  const {extras, context} = edit;
  const key = levelChoiceKey(member);
  const select = document.createElement('select');
  select.append(...levelOptions());
  select.value = String(extras[key] ?? member.level);
  select.disabled = context.isPhone();
  select.setAttribute('aria-label', `Level of ${roadName(member.entry.feature, context)} here`);
  select.onchange = () => edit.setExtras({[key]: Number(select.value)});
  return select;
}

const directionOf = ({entry, index}, coordinate) => {
  const {coordinates} = entry.feature.geometry;
  const next = coordinates[index + 1] ?? coordinates[index - 1];
  return compassOf(coordinate, next);
};

// One road of the joint: where it goes, its level here, and the ways out of the joint and to the road.
function roadRow(member, joint, edit) {
  const {entry, end, index, isRing} = member;
  const shownName = roadName(entry.feature, edit.context);
  const row = document.createElement('div');
  row.className = 'junction-road';
  const place = end && !isRing ? `ends here, from the ${directionOf(member, joint.coordinate)}` : 'passes here';
  const name = createElementWithText('p', `${shownName} · ${place}`);
  const controls = document.createElement('div');
  controls.className = 'button-row';
  const level = end ? levelControl(member, edit) : paragraph(`Level ${member.level}, as the road`);
  controls.append(level, button('Open', () => openRoad(entry, edit)));
  const canDisconnect = joint.members.length > 1 && !edit.context.isPhone() && !disconnectProblem(entry.feature, index);
  if (canDisconnect) {
    controls.append(
      button('Disconnect', () => recordAtOnce(edit, disconnectEdits(member, edit.context), `Disconnected · ${shownName}`))
    );
  }
  row.append(name, controls);
  return row;
}

function openRoad(entry, edit) {
  if (edit.hasUnappliedEdit()) edit.showProblem('Apply or Cancel what you changed here first.');
  else edit.context.select(entry);
}

// One list of what stands here: what it is, or what kind of crossing or light.
function furnitureList(title, name, value, edit, onChosen) {
  const values = edit.context.rules.layers[roadsFile].properties[name].enum;
  const label = createElementWithText('label', title);
  const select = document.createElement('select');
  const options = ['', ...values].map(listed => {
    const option = createElementWithText('option', listed === '' ? 'Nothing recorded' : valueLabel(name, listed));
    option.value = listed;
    return option;
  });
  select.append(...options);
  select.value = value ?? '';
  select.disabled = edit.context.isPhone();
  select.onchange = () => onChosen(select.value);
  label.append(select);
  return label;
}

const furnitureDetails = {crossing: 'Kind of crossing', traffic_signals: 'Kind of light'};

function furnitureControls(joint, edit) {
  const {context, extras} = edit;
  const [record] = recordsAt(joint.coordinate, context.entriesOf(roadsFile));
  const known = record?.feature.properties ?? {};
  const kind = extras.furniture ?? known.junctionKind;
  const main = furnitureList('What stands here', 'junctionKind', kind, edit, value => edit.setExtras({furniture: value}));
  if (!furnitureDetails[kind]) return [main];
  const detail = extras[kind] ?? known[kind];
  return [main, furnitureList(furnitureDetails[kind], kind, detail, edit, value => edit.setExtras({[kind]: value}))];
}

const turnLabels = {left: 'Left', right: 'Right', straight: 'Straight on', uTurn: 'U-turn'};
const armName = ({member, next}, coordinate, context) =>
  `${roadName(member.entry.feature, context)}, ${compassOf(coordinate, next)}`;

function turnRow({from, node}, turn, {coordinate, restrictions}, edit) {
  const {to, kind, canRecord} = turn;
  const rule = ruleOfTurn(restrictions, from, to, node);
  const key = turnKey(from, to);
  const label = document.createElement('label');
  label.className = 'choice-row';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = edit.extras[key] ?? !rule.isForbidden;
  input.disabled = !canRecord || Boolean(rule.onlyRule) || edit.context.isPhone();
  input.onchange = () => edit.setExtras({[key]: input.checked});
  const target = kind === 'uTurn' ? '' : ` onto ${armName(to, coordinate, edit.context)}`;
  const onlyText = rule.onlyRule ? ` · rule: ${rule.onlyRule.feature.properties.restriction.replaceAll('_', ' ')}` : '';
  label.append(input, ` ${turnLabels[kind]}${target}${onlyText}`);
  return label;
}

// The allowed turns, by the road someone comes from.
function turnSection(joint, edit) {
  const {joint: chosen, restrictions} = jointWithChoices(joint, edit.extras, edit.context);
  const {coordinate} = joint;
  const groups = turnsAt(chosen);
  if (groups.length === 0) return [];
  const isPassed = groups.some(({turns}) => turns.some(({canRecord}) => !canRecord));
  const rows = groups.map(group => {
    const details = document.createElement('details');
    details.append(
      createElementWithText('summary', `From ${armName(group.from, coordinate, edit.context)}`),
      ...group.turns.map(turn => turnRow(group, turn, {coordinate, restrictions}, edit))
    );
    return details;
  });
  const hint = isPassed && !edit.context.isPhone() ? [splitHint(joint, edit)] : [];
  return [heading('Allowed turns'), ...hint, ...rows];
}

function splitHint(joint, edit) {
  const wrapper = document.createElement('div');
  wrapper.append(
    paragraph('A turn rule names whole roads. Split the roads that pass here to set their turns.'),
    button('Split roads here', () => recordAtOnce(edit, splitEdits(joint, edit.context), 'Roads split here'))
  );
  return wrapper;
}

const joinLabels = {apart: 'Join them on one level', near: 'Join it', crossing: 'Join them here'};

function joinSection(joint, edit) {
  if (!joinLabels[joint.status] || edit.context.isPhone()) return [];
  return [button(joinLabels[joint.status], () => recordAtOnce(edit, joinEdits(joint, edit.context), 'Roads joined'))];
}

const quietStatuses = ['joined', 'passing', 'alone', 'deadEnd', 'cutOff'];

function renderJunction(container, edit) {
  const joint = jointOfEntry(edit, edit.context);
  if (!joint) {
    container.append(paragraph('No road has a point here any more.'));
    return;
  }
  const className = quietStatuses.includes(joint.status) ? 'hint' : 'notice';
  container.append(paragraph(summaryOf(joint, edit.context), className), ...joinSection(joint, edit));
  if (joint.status === 'crossing') return;
  const rows = joint.members.map(member => roadRow(member, joint, edit));
  if (rows.length > 0) container.append(heading('Roads'), ...rows);
  container.append(...furnitureControls(joint, edit), ...turnSection(joint, edit));
}

function junctionTitle(feature, context) {
  const joint = feature.geometry && jointNear(feature.geometry.coordinates, context.entriesOf(roadsFile));
  const names = joint ? uniqueNames(roadsOf(joint), context) : [];
  return names.slice(0, 3).join(' × ') || 'Junction';
}

function junctionChanges({key, feature, extras}, context) {
  const joint = jointOfEntry({key}, context);
  // A crossing that joins nothing has no place in the graph yet.
  return joint?.members ? junctionEdits(joint, feature.geometry.coordinates, extras, context) : {edits: [], problem: null};
}

// A junction joins the road it is put on.
function joinedWhileDragged(geometry, {key}, context) {
  const ownKeys = new Set((jointOfEntry({key}, context)?.members ?? []).map(({entry}) => entry.key));
  const coordinate = geometry.coordinates;
  const joined = joiningPoint(coordinate, joinableRoads(coordinate, context, ownKeys), context);
  return joined ? {...geometry, coordinates: joined} : geometry;
}

// --- The objects behind a junction, as the list of changes opens them

const openButton = (coordinate, edit) =>
  button('Open the junction', () => edit.context.select(junctionEntry(coordinate)));

// What stands at a junction is chosen there, together with its roads.
function renderRecord(container, edit) {
  container.append(openButton(edit.feature.geometry.coordinates, edit));
}

function recordDeletion({key, feature}, context) {
  const entries = context.entriesOf(roadsFile);
  const {entityId, level = 0} = feature.properties;
  const isLevelNeeded = level !== 0 && graphIndexOf(entries).roadsByNode.has(entityId);
  if (isLevelNeeded) return {problem: `Roads end here on level ${level}. Open the junction to take away what stands there.`};
  const changes = new GraphChanges(entries);
  changes.remove({key, feature});
  return {message: 'Its roads stay.', edits: finishedEdits(changes).edits.filter(edit => edit.key !== key)};
}

const nameOfRoadId = (entityId, context) => {
  const road = context.findEntity(roadsFile, entityId);
  return road ? roadName(road.feature, context) : entityId;
};

function restrictionTitle({properties: {restriction, from, to}}, context) {
  const rule = restriction ? valueLabel('restriction', restriction) : 'Turn';
  return `${rule} · ${nameOfRoadId(from, context)} → ${nameOfRoadId(to, context)}`;
}

function placeOfRestriction({properties: {viaNodes = []}}, context) {
  const {roadsByNode} = graphIndexOf(context.entriesOf(roadsFile));
  const road = roadsByNode.get(viaNodes[0])?.[0]?.feature;
  return road?.geometry.coordinates.at(road.properties.startNode === viaNodes[0] ? 0 : -1);
}

function renderRestriction(container, edit) {
  const place = placeOfRestriction(edit.feature, edit.context);
  if (place) container.append(openButton(place, edit));
  else container.append(paragraph('It leads over a road between two junctions.'));
}

export const junctionBehaviors = {
  [junctionFile]: {
    // Its own feature only says where it is; what is recorded are the objects that make it.
    isDerived: true,
    kind: () => 'Junction',
    title: junctionTitle,
    sections: () => [],
    renderExtras: renderJunction,
    limitedGeometry: joinedWhileDragged,
    hasMagnet: () => true,
    problem: (edit, context) => junctionChanges(edit, context).problem,
    companionEdits: (edit, context) => junctionChanges(edit, context).edits,
    // A crossing is no point of any road yet, so there is nothing to move.
    isReshapable: context => !context.isPhone(),
    isViewOnly: context => context.isPhone()
  },
  junction: {
    title: junctionTitle,
    sections: () => [],
    renderExtras: renderRecord,
    isReshapable: () => false,
    isViewOnly: () => true,
    deletion: recordDeletion
  },
  restriction: {
    title: restrictionTitle,
    sections: () => [],
    renderExtras: renderRestriction,
    isViewOnly: () => true
  }
};
