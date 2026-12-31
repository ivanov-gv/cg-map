// Roads and paths: drawing that joins what it touches, reshaping that keeps the joins, splitting and joining, and who may
// use a road. The junctions themselves are edited in layer-junctions.js, and the streets in layer-streets.js.
import {createElementWithText} from '../../shared/dom.js';
import {valueLabel} from '../../inspector/field-catalog.js';
import {formatLength, lineLengthMetres} from '../../geometry/geometry-measures.js';
import {joiningPoint, withoutJoin, withPoint} from '../../geometry/line-joining.js';
import {bridgeControl} from './bridge-links.js';
import {deletionOfRoad, disconnectProblem, joinRoadsEdits, splitRoadEdits} from './joint-edits.js';
import {joinableRoads, junctionEntry, jointStatusText, levelOptions} from './layer-junctions.js';
import {newStreetEdits, renderStreetTools, streetBehaviors, streetControl} from './layer-streets.js';
import {
  isRing,
  jointWith,
  levelAt,
  levelsOfNodes,
  membersAt,
  placeKey,
  sharedPointsOf
} from './road-graph.js';
import {roadName} from './road-names.js';
import {planRoad} from './road-plan.js';
import {endsOf, splitProblem} from './road-shapes.js';

const roadsFile = 'roads.geojson';
const longestLinkMetres = 500;

const kindGroups = [
  [
    'Streets',
    [
      'motorway',
      'trunk',
      'primary',
      'secondary',
      'tertiary',
      'unclassified',
      'residential',
      'living_street',
      'service'
    ]
  ],
  ['Links (ramps)', ['motorway_link', 'trunk_link', 'primary_link', 'secondary_link']],
  ['Walking and cycling', ['pedestrian', 'footway', 'path', 'track', 'cycleway', 'steps']]
];
const endLabels = {start: 'A', end: 'B'};

const joinedRoadPoint = (coordinate, context, ignoredKeys) =>
  joiningPoint(coordinate, joinableRoads(coordinate, context, ignoredKeys), context);

// Where the dragged point was when the edit was opened, or null when it was added since.
function originOfPoint(index, {key, feature, origins}, context) {
  const before = context.session.workingFeature(roadsFile, key) ?? feature;
  const origin = origins ? origins[index] : index;
  return Number.isInteger(origin) ? before.geometry.coordinates[origin] : null;
}

// Both points of a ring where it begins are one.
function keptClosed(geometry, index, previousGeometry) {
  const last = geometry.coordinates.length - 1;
  const isWhereItBegins = index === 0 || index === last;
  if (!isWhereItBegins || !isRing({geometry: previousGeometry})) return geometry;
  return withPoint(withPoint(geometry, 0, geometry.coordinates[index]), last, geometry.coordinates[index]);
}

// A dragged point joins the road it is dragged onto. What is joined to it already moves along, so it does not stick to
// where that was.
function snappedWhileDragged(geometry, change, context) {
  const index = change.draggedIndex;
  if (index === null) return geometry;
  const origin = originOfPoint(index, change, context);
  const along = origin ? membersAt(origin, context.entriesOf(roadsFile)).map(({entry}) => entry.key) : [];
  const joined = joinedRoadPoint(geometry.coordinates[index], context, new Set([change.key, ...along]));
  const dragged = joined ? withPoint(geometry, index, joined) : geometry;
  return keptClosed(dragged, index, change.previousGeometry);
}

// A select with its kinds in the groups people think in.
function kindControl(value) {
  const select = document.createElement('select');
  select.name = 'kind';
  const emptyOption = createElementWithText('option', 'Choose…');
  emptyOption.value = '';
  if (value === undefined) select.append(emptyOption);
  for (const [label, kinds] of kindGroups) {
    const group = document.createElement('optgroup');
    group.label = label;
    for (const kind of kinds) {
      const option = createElementWithText('option', valueLabel('kind', kind));
      option.value = kind;
      group.append(option);
    }
    select.append(group);
  }
  select.value = value ?? '';
  return select;
}

const phoneFields = ['streetEntityId', 'kind'];

function roadSections({properties}, {context}) {
  if (context.isPhone()) return [{title: 'Road', fields: phoneFields}];
  return [
    {title: 'Road', fields: [...phoneFields, 'ref']},
    {title: 'Who may use it', fields: ['motor_vehicle', 'foot', 'bicycle']},
    {title: 'Driving', fields: ['oneway', 'maxspeed', 'parking:both', 'parking:left', 'parking:right']},
    {
      title: 'More',
      fields: [
        'surface', 'lit', 'smoothness', 'access', 'bridge', 'bridgeEntityId', 'tunnel', 'layer', 'junction', 'pathClass',
        'sac_scale'
      ],
      isCollapsed: properties.bridge === undefined && properties.tunnel === undefined
    }
  ];
}

function openJunction(edit, coordinate) {
  if (edit.hasUnappliedEdit()) edit.showProblem('Apply or Cancel this edit before you open a junction.');
  else edit.context.select(junctionEntry(coordinate));
}

function levelSelect(name, value, isDisabled) {
  const select = document.createElement('select');
  select.append(...levelOptions());
  select.value = String(value);
  select.disabled = isDisabled;
  select.setAttribute('aria-label', name);
  return select;
}

const indexOfEnd = (end, {geometry}) => (end === 'start' ? 0 : geometry.coordinates.length - 1);

// The level of an end as the open edit has it: the one chosen here, or that of the node it was opened with.
function levelInEdit(end, {feature, extras, context}) {
  const levelOfNode = levelsOfNodes(context.entriesOf(roadsFile));
  return extras.levels?.[end] ?? levelAt(feature, indexOfEnd(end, feature), levelOfNode);
}

// One end of the road: its letter on the map, what it joins, its level, and the way to its junction.
function endRow(end, edit) {
  const {feature, context} = edit;
  const index = indexOfEnd(end, feature);
  const row = document.createElement('div');
  row.className = 'end-row';
  const letter = createElementWithText('span', endLabels[end]);
  letter.className = 'end-letter';
  const ownLevel = levelInEdit(end, edit);
  const joint = jointWith(edit, index, context.entriesOf(roadsFile), ownLevel);
  const text = createElementWithText('span', jointStatusText(joint, context, edit.key));
  const level = levelSelect(`Level at ${endLabels[end]}`, ownLevel, context.isPhone() || isRing(feature));
  level.onchange = () => edit.setExtras({levels: {...edit.extras.levels, [end]: Number(level.value)}});
  const open = createElementWithText('button', 'Junction');
  open.type = 'button';
  open.setAttribute('aria-label', `Open the junction at ${endLabels[end]}`);
  open.onclick = () => openJunction(edit, feature.geometry.coordinates[index]);
  row.append(letter, text, level, open);
  return row;
}

// Both ends by the letters the map shows, so that nobody has to guess which end is meant.
function renderEnds(container, edit) {
  const isDrawn = edit.feature.geometry?.coordinates.length > 1;
  if (!isDrawn || edit.isNew) return;
  const heading = createElementWithText('h3', isRing(edit.feature) ? 'Where the ring begins' : 'Ends');
  heading.className = 'section-title';
  // A ring starts and ends at one junction, whose levels are set there.
  const rows = isRing(edit.feature) ? [endRow('start', edit)] : [endRow('start', edit), endRow('end', edit)];
  container.append(heading, ...rows);
}

const endMarks = feature => {
  if (!(feature.geometry?.coordinates.length > 1)) return [];
  const [start, end] = endsOf(feature);
  if (isRing(feature)) return [{coordinate: start, label: endLabels.start}];
  return [{coordinate: start, label: endLabels.start}, {coordinate: end, label: endLabels.end}];
};

const joinedPoints = (entry, context) => sharedPointsOf(entry, context.entriesOf(roadsFile));

// Takes the picked point out of its joint, so that it moves alone from then on.
function disconnectTool(feature, handle, edit) {
  const coordinate = handle && feature.geometry.coordinates[handle.vertexIndex];
  const isJoined = coordinate && joinedPoints(edit, edit.context).some(point => placeKey(point) === placeKey(coordinate));
  return {
    id: 'vertex-disconnect',
    label: 'Disconnect',
    isDisabled: !isJoined,
    run: () => {
      const problem = disconnectProblem(feature, handle.vertexIndex);
      if (problem) return edit.showProblem(problem);
      edit.setExtras({freePoints: [...(edit.extras.freePoints ?? []), placeKey(coordinate)]});
      return edit.setFeature({...feature, geometry: withoutJoin(feature.geometry, handle.vertexIndex)});
    }
  };
}

// Edits that are whole on their own replace the open one, so there must be nothing in it to lose.
function replaceEdit(edit, {edits, problem}, message) {
  if (problem) edit.showProblem(problem);
  else edit.replaceWith(edits, message);
}

// At the desk a road can be split at its picked point. Both halves are one step and meet at one junction.
function splitTool(feature, handle, edit) {
  return {
    id: 'vertex-split',
    label: 'Split here',
    isDisabled: !handle || Boolean(splitProblem(feature, handle.vertexIndex)),
    run: () => {
      if (edit.hasUnappliedEdit()) edit.showProblem('Apply or Cancel this edit before you split the road.');
      else {
        const split = splitRoadEdits(edit, handle.vertexIndex, edit.context);
        replaceEdit(edit, split, `Split · ${roadName(feature, edit.context)}`);
      }
    }
  };
}

// A crossing or a light can stand anywhere on a road, not only where it ends.
function junctionTool(feature, handle, edit) {
  return {
    id: 'vertex-junction',
    label: 'Crossing or light',
    isDisabled: !handle,
    run: () => openJunction(edit, feature.geometry.coordinates[handle.vertexIndex])
  };
}

async function joinWithPicked(edit) {
  const {context, key, feature} = edit;
  if (edit.hasUnappliedEdit()) {
    edit.showProblem('Apply or Cancel this edit before you join the road.');
    return;
  }
  const other = await context.pick('road', 'Pick the road that continues this one');
  if (!other || other.key === key || !edit.isOpen()) return;
  const joined = joinRoadsEdits({filename: roadsFile, key, feature}, other, context);
  replaceEdit(edit, joined, `Joined · ${roadName(feature, context)}`);
}

function lengthFacts({geometry}, before) {
  if (geometry?.type !== 'LineString') return [];
  const length = lineLengthMetres(geometry.coordinates);
  const facts = [`Length ${formatLength(length)}`];
  if (length > longestLinkMetres && !before) facts.push('Long for one road link: split it at about 200–500 m.');
  return facts;
}

const counted = (count, noun, plural) => `${count} ${count === 1 ? noun : plural}`;

// The turn rules, crossings and lights that these edits take away, {count, text}. The records that only join road ends are
// nothing that someone would miss.
function lossOf(edits, {session}) {
  const removed = edits
    .filter(({after}) => after === null)
    .map(({key}) => session.workingFeature(roadsFile, key).properties);
  const ruleCount = removed.filter(({kind}) => kind === 'restriction').length;
  const standingCount = removed.filter(({kind, junctionKind}) => kind === 'junction' && junctionKind).length;
  const parts = [
    ruleCount > 0 && counted(ruleCount, 'turn rule', 'turn rules'),
    standingCount > 0 && counted(standingCount, 'crossing or light', 'crossings and lights')
  ];
  return {count: ruleCount + standingCount, text: parts.filter(Boolean).join(' and ')};
}

// Turn rules of a deleted road would name a road that is gone, and a crossing on it would stand nowhere.
function roadDeletion(entry, context) {
  const edits = deletionOfRoad(entry, context);
  const {count, text} = lossOf(edits, context);
  return {message: count > 0 ? `${text} ${count === 1 ? 'goes' : 'go'} with it.` : '', edits};
}

// A reshaped road can leave a turn rule that nobody could drive any more.
function appliedNote(edits, context) {
  const {count, text} = lossOf(edits, context);
  return count > 0 ? `${text} went with it` : null;
}

// The road graph is the desk's work.
function roadVertexTools(feature, handle, edit) {
  if (edit.isNew || edit.context.isPhone()) return [];
  return [disconnectTool, splitTool, junctionTool].map(tool => tool(feature, handle, edit));
}

// What Apply records is planned once: the road names new nodes, and what goes along must name the same ones.
const plans = new WeakMap();

const planOf = ({key, feature, before, origins, extras}, context) =>
  planRoad(
    {key, feature, before, origins, freePoints: new Set(extras?.freePoints ?? []), levels: extras?.levels},
    context
  );

function preparedRoad(feature, context, edit) {
  const before = context.session.workingFeature(roadsFile, edit.key) ?? null;
  const plan = planOf({...edit, feature, before}, context);
  plans.set(plan.feature, plan);
  return plan.feature;
}

const plannedRoad = (edit, context) => plans.get(edit.feature) ?? planOf(edit, context);

export const roadBehaviors = {
  ...streetBehaviors,
  road: {
    kind: ({properties}) => `Road · ${valueLabel('kind', properties.kind ?? 'new')}`,
    title: roadName,
    sections: roadSections,
    controls: edit => ({
      kind: kindControl,
      bridgeEntityId: bridgeControl(edit),
      ...(edit.feature.geometry?.coordinates.length > 1 ? {streetEntityId: streetControl(edit)} : {})
    }),
    tools: (_feature, edit) =>
      (edit.isNew ? [] : [{label: 'Join roads', isDesktopOnly: true, run: () => joinWithPicked(edit)}]),
    vertexTools: roadVertexTools,
    snappedPoint: ({lngLat}, context) => joinedRoadPoint(lngLat.toArray(), context),
    limitedGeometry: snappedWhileDragged,
    joinsLines: true,
    hasMagnet: () => true,
    measures: lengthFacts,
    renderExtras: (container, edit) => {
      renderStreetTools(container, edit);
      renderEnds(container, edit);
    },
    marks: endMarks,
    joinedPoints,
    prepared: preparedRoad,
    problem: (edit, context) => plannedRoad(edit, context).problem,
    companionEdits: (edit, context) => [...newStreetEdits(edit), ...plannedRoad(edit, context).edits],
    appliedNote,
    deletion: roadDeletion
  }
};
