// Water areas with their islands, rivers as lines that point downstream, and the sea, whose outline is the coast. What
// changes the outline of water changes the land beside it, and the borders that run along it: see shared-ground.js.
import {formatLength, lineLengthMetres} from '../../geometry/geometry-measures.js';
import {joiningPoint, withoutJoin, withPoint} from '../../geometry/line-joining.js';
import {placeRoles} from '../../inspector/usual-values.js';
import {valueLabel} from '../../inspector/field-catalog.js';
import {createElementWithText} from '../../shared/dom.js';
import {withFacts} from '../buildings/facts.js';
import {isSameShape, placeInside, withFollowedPoints} from '../buildings/moved-shapes.js';
import {kindControl} from '../green/kind-control.js';
import {areaFacts, holeTool, renderHoles} from '../green/layer-green.js';
import {roleControls, roleFieldName} from '../places/place-roles.js';
import {boundsAround, entriesWithin, pointKey} from '../roads/road-graph.js';
import {isSamePoint} from '../roads/road-shapes.js';
import {isLinkedLine, lostPieceProblem, riverControls, riverLinkEdits} from './river-links.js';
import {groundGivenBack, isOffMap, newGroundOf, offMapProblem, outlineFollowers, surfaceFile} from './shared-ground.js';
import {
  flowsInto,
  isWaterway,
  joinableWater,
  joinedWaterPoints,
  linesKeepingJoins,
  linesTouched,
  riverEndingOnShores
} from './water-joins.js';

const areaKinds = ['lake', 'river', 'reservoir', 'pond', 'basin', 'water', 'stream', 'canal'];
const lineKinds = ['river', 'stream', 'canal', 'ditch', 'drain'];
const nameFields = ['kind', 'name', 'name:en', 'name:sr-Latn'];
const linkFields = ['wikidata', 'wikipedia'];

const waterEntriesOf = context => context.entriesOf(surfaceFile);

// The open edit of a line as joins need it: where its points were, and which of them were disconnected.
const joinFacts = ({origins, extras}) => ({origins: origins ?? undefined, freePoints: new Set(extras?.freePoints ?? [])});

// What other lines become, step by step: a line can move along and be touched in one edit.
function editsInSteps(entries, steps) {
  const editByKey = new Map();
  for (const step of steps) {
    const current = entries.map(entry => (editByKey.has(entry.key) ? {...entry, feature: editByKey.get(entry.key).after} : entry));
    for (const edit of step(current)) editByKey.set(edit.key, edit);
  }
  return [...editByKey.values()];
}

// A ditch has no areas and no canyon, so what belonged to a river that becomes one belongs to it no more.
const losesLinks = ({feature, before}) => Boolean(before) && isLinkedLine({feature: before}) && !isLinkedLine({feature});
const lostLinkEdits = (change, context) => (losesLinks(change) ? riverLinkEdits(change, context) : []);

function waterwayProblem(change, context) {
  if (isOffMap(change.feature.geometry, context)) return offMapProblem;
  return losesLinks(change) ? lostPieceProblem(change, context) : null;
}

function joinEdits(edit, context) {
  const {key, feature, before} = edit;
  const waterways = waterEntriesOf(context).filter(isWaterway);
  if (!before) return linesTouched(key, null, feature.geometry, waterways);
  if (isSameShape(before.geometry, feature.geometry)) return [];
  return editsInSteps(waterways, [
    entries => linesKeepingJoins(key, before.geometry, feature.geometry, entries, joinFacts(edit)),
    entries => linesTouched(key, before.geometry, feature.geometry, entries)
  ]);
}

const waterwayEdits = (edit, context) => [...joinEdits(edit, context), ...lostLinkEdits(edit, context)];

// The water close to a point on the screen, for joining it.
const joinTargets = (coordinate, context) =>
  entriesWithin(waterEntriesOf(context), boundsAround(coordinate, context.map));

// A drawn river joins the waterway or the shore it is put on.
function drawnWaterPoint({lngLat}, context, feature) {
  if (feature.geometry?.type !== 'LineString') return null;
  const coordinate = lngLat.toArray();
  return joiningPoint(coordinate, joinableWater(coordinate, joinTargets(coordinate, context), new Set(), true), context);
}

// Where the dragged point was when the edit was opened, or null when it was added since.
function originOfPoint(index, {key, feature, origins}, context) {
  const before = context.session.workingFeature(surfaceFile, key) ?? feature;
  const origin = origins ? origins[index] : index;
  return Number.isInteger(origin) ? before.geometry.coordinates[origin] : null;
}

function snappedWhileDragged(geometry, change, context) {
  const index = change.draggedIndex;
  if (index === null) return geometry;
  const coordinate = geometry.coordinates[index];
  const targets = joinTargets(coordinate, context);
  const origin = originOfPoint(index, change, context);
  const isSharing = ({feature}) => feature.geometry.coordinates.some(point => isSamePoint(point, origin));
  // What is joined here moves along, so the point does not stick to where it was.
  const along = origin ? targets.filter(entry => isWaterway(entry) && isSharing(entry)) : [];
  const ignored = new Set([change.key, ...along.map(({key}) => key)]);
  const isEnd = index === 0 || index === geometry.coordinates.length - 1;
  const joined = joiningPoint(coordinate, joinableWater(coordinate, targets, ignored, isEnd), context);
  return joined ? withPoint(geometry, index, joined) : geometry;
}

// Takes the picked point out of its join, so that it moves alone from then on.
function waterwayVertexTools(feature, handle, edit) {
  // Joins are taken apart at the desk, as those of roads are.
  if (edit.isNew || edit.context.isPhone()) return [];
  const coordinate = handle && feature.geometry.coordinates[handle.vertexIndex];
  const joinedKeys = joinedWaterPoints(edit, waterEntriesOf(edit.context)).map(pointKey);
  const disconnect = () => {
    const geometry = withoutJoin(feature.geometry, handle.vertexIndex);
    if (!geometry) return edit.showProblem('This line is too short to be pulled back.');
    edit.setExtras({freePoints: [...(edit.extras.freePoints ?? []), pointKey(coordinate)]});
    return edit.setGeometry(geometry);
  };
  const isDisabled = !coordinate || !joinedKeys.includes(pointKey(coordinate));
  return [{id: 'vertex-disconnect', label: 'Disconnect', isDisabled, run: disconnect}];
}

function preparedWaterway(feature, context, edit) {
  const before = context.session.workingFeature(surfaceFile, edit.key);
  const geometry = riverEndingOnShores(before?.geometry, feature.geometry, waterEntriesOf(context), joinFacts(edit));
  return {...feature, geometry};
}

function waterwayTools(feature, edit) {
  const reverse = () =>
    edit.setGeometry({...feature.geometry, coordinates: feature.geometry.coordinates.toReversed()});
  return [{label: 'Reverse flow', run: reverse}];
}

const waterTitle = feature => feature.properties.name || valueLabel('kind', feature.properties.kind ?? 'water');

function renderWaterwayExtras(container, {feature, context, key}) {
  if (!feature.geometry || feature.geometry.coordinates.length < 2) return;
  const target = flowsInto({key, feature}, waterEntriesOf(context));
  container.append(createElementWithText('p', `Flows into ${target ? waterTitle(target.feature) : 'nothing yet'}`));
}

const hint = text => {
  const note = createElementWithText('p', text);
  note.className = 'hint';
  return note;
};

function renderSeaExtras(container, edit) {
  renderHoles('Island')(container, edit);
  container.append(hint('The coast is where the sea and the land meet. Move it and the land and its borders follow.'));
}

const hasAny = (properties, names) => names.some(name => properties[name] !== undefined);

const waterAreaSections = ({properties}) => {
  const visitFields = ['phone', 'website', 'email', 'opening_hours', 'wheelchair', 'level', 'cuisine'];
  return [
    {title: 'Type and name', fields: nameFields},
    {title: 'Water', fields: ['riverEntityId', 'intermittent', 'tunnel', 'visibilityOverride']},
    {
      title: 'A place to visit',
      fields: [roleFieldName, ...visitFields],
      isCollapsed: !hasAny(properties, [...placeRoles, ...visitFields])
    },
    {title: 'More', fields: linkFields, isCollapsed: !hasAny(properties, linkFields)}
  ];
};

const waterwaySections = ({properties}) => [
  {title: 'Type and name', fields: nameFields},
  {title: 'Water', fields: ['intermittent', 'tunnel', 'visibilityOverride']},
  {title: 'More', fields: linkFields, isCollapsed: !hasAny(properties, linkFields)}
];

// Only water that is a river, a canal or a stream can say which line it belongs to.
const waterAreaControls = edit => ({
  ...roleControls(edit),
  ...riverControls(edit),
  kind: kindControl(areaKinds)
});

// The name of standing water is written at a point inside it. That of a river runs along its line instead.
const labelledKinds = new Set(['lake', 'reservoir', 'pond', 'basin', 'water']);

function withLabelPoint(feature) {
  const {kind, name, labelPoint} = feature.properties;
  if (!labelledKinds.has(kind) || (name && labelPoint)) return feature;
  return withFacts(feature, {labelPoint: name ? placeInside(feature.geometry) : undefined});
}

function preparedArea(feature, context, {filename, key}) {
  const before = context.session.workingFeature(filename, key);
  if (before) return withLabelPoint(withFollowedPoints(feature, before.geometry));
  const {geometry} = newGroundOf({filename, key, feature, before: null}, context);
  return withLabelPoint(geometry ? {...feature, geometry} : feature);
}

const groundOf = (change, context) => (change.before ? outlineFollowers(change, context) : newGroundOf(change, context));

// What a shared outline does in every layer that has one.
export const sharedOutline = {
  prepared: preparedArea,
  problem: (change, context) => groundOf(change, context).problem ?? null,
  companionEdits: (change, context) => groundOf(change, context).edits ?? []
};

function waterAreaDeletion(entry, context) {
  const {problem, edits} = groundGivenBack(entry, context);
  if (problem) return {problem};
  return {message: edits.length > 0 ? 'The land takes its place.' : '', edits};
}

export const waterBehaviors = {
  waterArea: {
    ...sharedOutline,
    kind: () => 'Water area',
    title: waterTitle,
    sections: waterAreaSections,
    controls: waterAreaControls,
    tools: holeTool('Cut an island'),
    renderExtras: renderHoles('Island'),
    deletion: waterAreaDeletion,
    measures: areaFacts
  },
  sea: {
    ...sharedOutline,
    kind: () => 'Sea',
    title: ({properties}) => properties.name || 'Sea',
    sections: () => [{title: 'Name', fields: ['name', 'name:en', 'name:sr-Latn']}],
    tools: holeTool('Cut an island'),
    renderExtras: renderSeaExtras,
    deletion: () => ({problem: 'The land and its borders end at the sea, so it cannot be deleted.'}),
    measures: areaFacts
  },
  waterway: {
    kind: () => 'Water line',
    title: waterTitle,
    sections: waterwaySections,
    controls: () => ({kind: kindControl(lineKinds)}),
    tools: waterwayTools,
    renderExtras: renderWaterwayExtras,
    prepared: preparedWaterway,
    snappedPoint: drawnWaterPoint,
    limitedGeometry: snappedWhileDragged,
    joinsLines: true,
    hasMagnet: () => true,
    vertexTools: waterwayVertexTools,
    joinedPoints: (entry, context) => joinedWaterPoints(entry, waterEntriesOf(context)),
    problem: waterwayProblem,
    companionEdits: waterwayEdits,
    deletion: (entry, context) => ({message: '', edits: riverLinkEdits(entry, context)}),
    measures: feature => {
      const {coordinates} = feature.geometry;
      return coordinates.length > 1 ? [`Length ${formatLength(lineLengthMetres(coordinates))}`] : [];
    }
  }
};
