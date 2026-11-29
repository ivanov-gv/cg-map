// Version 5 roads hold their own streets, junctions and turn rules. A road names a street for its label, its ends name
// junctions, and nothing derives a surface fact from land cover. A link is followed only for display, never stored back
// on the road ([ADR 0049](../../../../../docs/decisions/0049-data-stored-as-shown.md)).
import {createElementWithText} from '../../shared/dom.js';
import {valueLabel} from '../../inspector/field-catalog.js';
import {chosenField} from '../../inspector/form-controls.js';
import {distanceMetres} from '../../geometry/geometry-measures.js';
import {defaultBehavior} from '../shared/layer-behaviors.js';

const roadsFile = 'roads.geojson';
const roadsLayerId = 'roads';
const junctionSnapMetres = 8;
const forbiddenFields = ['startLevel', 'endLevel', 'inGreenArea'];
const junctionFacts = ['level', 'crossing', 'traffic_signals', 'junctionKind'];
const junctionOnlyFields = [...junctionFacts];
const restrictionOnlyFields = ['restriction', 'from', 'to', 'viaNodes', 'viaWays'];
const pathClasses = new Set(['park', 'city', 'trail']);
const recordKinds = new Set(['street', 'junction', 'restriction']);
const isSameValue = (first, second) => JSON.stringify(first) === JSON.stringify(second);
// A working feature added here has only its session key; the exporter adopts that key as its entity ID. The preview
// carries the key as selectionKey. All three paths must name a new object the same way.
const identityOf = (feature, key) => feature.properties.entityId ?? feature.properties.selectionKey ?? key;
const idOf = ({key, feature}) => identityOf(feature, key);
const isKind = (entry, kind) => entry?.feature?.properties.kind === kind;
const isRoadLine = entry =>
  entry?.feature?.geometry?.type === 'LineString' && !recordKinds.has(entry.feature.properties.kind);
const listOf = value => (Array.isArray(value) ? value : value === undefined ? [] : [value]);

function chooseFromDialog(title, entries, labelOf, onChosen) {
  const dialog = document.createElement('dialog');
  dialog.className = 'street-dialog';
  dialog.append(createElementWithText('h2', title));
  for (const entry of entries) {
    const button = createElementWithText('button', labelOf(entry));
    button.type = 'button';
    button.onclick = () => {
      dialog.close();
      onChosen(idOf(entry));
    };
    dialog.append(button);
  }
  const cancel = createElementWithText('button', 'Cancel');
  cancel.type = 'button';
  cancel.onclick = () => dialog.close();
  dialog.append(cancel);
  dialog.addEventListener('close', () => dialog.remove(), {once: true});
  document.body.append(dialog);
  dialog.showModal();
}

// A road picks a street or a junction from the same file; the field keeps the identity Apply reads like any property.
export function streetField(value, context) {
  return chosenField('streetEntityId', value, 'Choose', (_current, onChosen) =>
    chooseFromDialog('Choose a street', context.entriesOf(roadsFile).filter(entry => isKind(entry, 'street')),
      entry => entry.feature.properties.name || idOf(entry), onChosen)
  );
}

export function junctionField(name, value, context) {
  return chosenField(
    name,
    value,
    'Choose',
    (_current, onChosen) =>
      chooseFromDialog('Choose a junction', context.entriesOf(roadsFile).filter(entry => isKind(entry, 'junction')),
        entry => idOf(entry), onChosen),
    'Clear'
  );
}

function roadField(name, value, context) {
  return chosenField(
    name,
    value,
    'Choose',
    (_current, onChosen) =>
      chooseFromDialog('Choose a road', context.entriesOf(roadsFile).filter(isRoadLine),
        entry => idOf(entry), onChosen),
    'Clear'
  );
}

// A multi-link field keeps the comma-separated form Apply parses, but offers the objects it may name.
function linkedListField(name, value, entries, labelOf, pickTitle) {
  return chosenField(
    name,
    listOf(value).join(', '),
    'Choose',
    (current, onChosen) =>
      chooseFromDialog(pickTitle, entries, labelOf, id => {
        const chosen = current.split(',').map(item => item.trim()).filter(Boolean);
        onChosen([...new Set([...chosen, id])].join(', '));
      }),
    'Clear'
  );
}

function junctionAtPoint(context, coordinate) {
  return context.entriesOf(roadsFile).find(
    entry => isKind(entry, 'junction') && isSameValue(entry.feature.geometry?.coordinates, coordinate)
  );
}

function junctionNearPoint(context, coordinate) {
  return (context?.entriesOf?.(roadsFile) ?? [])
    .filter(entry => isKind(entry, 'junction') && entry.feature.geometry?.type === 'Point')
    .find(entry => distanceMetres(coordinate, entry.feature.geometry.coordinates) <= junctionSnapMetres);
}

// A drawn end that lands on a junction states the link the graph would otherwise only infer from shared coordinates.
function linkEndsAtJunctions(feature, context) {
  if (feature.geometry?.type !== 'LineString') return feature;
  const entries = context?.entriesOf?.(roadsFile) ?? [];
  const coordinates = feature.geometry.coordinates;
  const properties = {...feature.properties};
  for (const [end, field] of [['start', 'startNode'], ['end', 'endNode']]) {
    if (properties[field] !== undefined) continue;
    const coordinate = end === 'start' ? coordinates[0] : coordinates.at(-1);
    const junction = junctionAtPoint({entriesOf: () => entries}, coordinate);
    if (junction) properties[field] = idOf(junction);
  }
  return {...feature, properties};
}

// A link a person types is still checked against the resulting file before it can be recorded.
export function linkField(name, value) {
  const input = document.createElement('input');
  input.name = name;
  input.value = Array.isArray(value) ? value.join(', ') : (value ?? '');
  return input;
}

function withEndAt(feature, end, coordinate) {
  if (!feature.geometry) return feature;
  const coordinates = [...feature.geometry.coordinates];
  coordinates[end === 'start' ? 0 : coordinates.length - 1] = coordinate;
  return {...feature, geometry: {...feature.geometry, coordinates}};
}

function endsAtNode(entry, node) {
  const {startNode, endNode} = entry.feature.properties;
  return [startNode === node ? 'start' : null, endNode === node ? 'end' : null].filter(Boolean);
}

const roadEndsOf = entry => {
  const coordinates = entry.feature.geometry?.coordinates ?? [];
  const {startNode, endNode} = entry.feature.properties;
  return [
    {node: startNode, coordinate: coordinates[0]},
    {node: endNode, coordinate: coordinates.at(-1)}
  ].filter(end => end.coordinate !== undefined);
};

const endCoordinatesOf = entry => roadEndsOf(entry).map(({coordinate}) => coordinate);

const isSameEndpoint = (first, second) =>
  (Boolean(first.node) && first.node === second.node) || isSameValue(first.coordinate, second.coordinate);

// Roads meet when they name the same junction, or when their ends share a place before a junction has been added there.
function sharesAnEnd(first, second) {
  return roadEndsOf(first).some(end => roadEndsOf(second).some(other => isSameEndpoint(end, other)));
}

const restrictionStandsAt = (entry, coordinate) =>
  isKind(entry, 'restriction') &&
  coordinate !== undefined &&
  entry.feature.geometry?.type === 'Point' &&
  isSameValue(entry.feature.geometry.coordinates, coordinate);

// One component through all of the roads means no via way is left out of the path.
function roadsConnect(roads) {
  const uniqueRoads = [...new Set(roads)];
  if (uniqueRoads.length === 0) return false;
  const reached = new Set([uniqueRoads[0]]);
  const waiting = [uniqueRoads[0]];
  while (waiting.length > 0) {
    const current = waiting.shift();
    for (const candidate of uniqueRoads) {
      if (reached.has(candidate) || !sharesAnEnd(current, candidate)) continue;
      reached.add(candidate);
      waiting.push(candidate);
    }
  }
  return reached.size === uniqueRoads.length;
}

const endpointKeyOf = ({coordinate}) => JSON.stringify(coordinate);

// Via ways are a chain when they connect end to end with exactly two open ends and no branch.
function viaChainEnds(wayEntries) {
  const ways = [...new Set(wayEntries)];
  if (!roadsConnect(ways)) return null;
  const endsByPlace = new Map();
  for (const way of ways) {
    for (const end of roadEndsOf(way)) {
      const key = endpointKeyOf(end);
      endsByPlace.set(key, {...end, count: (endsByPlace.get(key)?.count ?? 0) + 1});
    }
  }
  const places = [...endsByPlace.values()];
  const openEnds = places.filter(place => place.count === 1);
  const isChain = openEnds.length === 2 && places.every(place => place.count <= 2);
  return isChain ? openEnds.map(({node, coordinate}) => ({node, coordinate})) : null;
}

const meetsEnd = (road, end) => roadEndsOf(road).some(candidate => isSameEndpoint(candidate, end));

const junctionAtCoordinate = (junctions, coordinate) =>
  junctions.find(entry => isSameValue(entry.feature.geometry?.coordinates, coordinate));

function viaWayProblem(geometry, byId, fromParts, toParts, viaWayParts) {
  const chainEnds = viaChainEnds(viaWayParts);
  if (!chainEnds) return 'The via ways must form one chain.';
  const [firstEnd, secondEnd] = chainEnds;
  const runsThroughChain =
    (fromParts.some(part => meetsEnd(part, firstEnd)) && toParts.some(part => meetsEnd(part, secondEnd))) ||
    (fromParts.some(part => meetsEnd(part, secondEnd)) && toParts.some(part => meetsEnd(part, firstEnd)));
  if (!runsThroughChain) return 'The turn must join its roads through its via ways.';
  const junctions = [...byId.values()].flat().filter(entry => isKind(entry, 'junction'));
  const pathCoordinates = viaWayParts.flatMap(endCoordinatesOf);
  const standsAtPathJunction = pathCoordinates.some(
    coordinate => isSameValue(coordinate, geometry.coordinates) && junctionAtCoordinate(junctions, coordinate)
  );
  return standsAtPathJunction ? null : 'A turn rule must stand at a junction on its via path.';
}

// Where a new junction may stand, and which road ends it can claim without taking a junction from another point.
function endsAtPoint(entries, coordinate) {
  return entries.filter(isRoadLine).flatMap(entry => {
    const coordinates = entry.feature.geometry.coordinates;
    return [
      {end: 'start', coordinate: coordinates[0], node: entry.feature.properties.startNode},
      {end: 'end', coordinate: coordinates.at(-1), node: entry.feature.properties.endNode}
    ]
      .filter(candidate => isSameValue(candidate.coordinate, coordinate))
      .map(({end, node}) => ({entry, end, node}));
  });
}

function movedEnds(before, after) {
  if (!before?.geometry || !after?.geometry) return [];
  const first = before.geometry.coordinates;
  const following = after.geometry.coordinates;
  if (first.length !== following.length) return [];
  return [['start', 0], ['end', first.length - 1]]
    .filter(([_end, index]) => !isSameValue(first[index], following[index]))
    .map(([end, index]) => ({end, coordinate: following[index], node: after.properties[`${end}Node`]}));
}

// The result of the pending edits, without recording them. An open edit is overlaid on the working file.
export function resultingRoadEntries(change, context, extraEdits = []) {
  const entries = new Map(
    context
      .entriesOf(roadsFile)
      .filter(entry => !entry.filename || entry.filename === roadsFile)
      .map(entry => [entry.key, {...entry}])
  );
  for (const edit of [change, ...extraEdits]) {
    if (!edit || edit.filename && edit.filename !== roadsFile) continue;
    const after = Object.hasOwn(edit, 'after') ? edit.after : edit.feature;
    if (!after) {
      entries.delete(edit.key);
      continue;
    }
    entries.set(edit.key, {filename: roadsFile, key: edit.key, feature: {...after, properties: {...after.properties}}});
  }
  return [...entries.values()];
}

function propertyProblem(properties, geometry) {
  const {kind} = properties;
  const forbidden = forbiddenFields.find(name => properties[name] !== undefined);
  if (forbidden) return `${forbidden} is not a stored version 5 fact.`;
  if (!kind) return 'An object needs a kind.';
  if (kind === 'street' && !properties.name) return 'A street needs a name.';
  if (kind !== 'street' && (properties.name !== undefined || properties['name:en'] !== undefined)) {
    return 'Only a street stores a name.';
  }
  for (const field of junctionOnlyFields) {
    if (kind !== 'junction' && properties[field] !== undefined) return `${field} belongs to a junction.`;
  }
  for (const field of restrictionOnlyFields) {
    if (kind !== 'restriction' && properties[field] !== undefined) return `${field} belongs to a turn rule.`;
  }
  if (properties.pathClass !== undefined && !pathClasses.has(properties.pathClass)) {
    return 'A path class must be park, city or trail.';
  }
  if (kind === 'street' && geometry !== null) return 'A street has no geometry.';
  if (kind === 'junction' && geometry?.type !== 'Point') return 'A junction needs a Point.';
  if (kind === 'restriction' && geometry?.type !== 'Point') return 'A turn rule needs a Point at its junction.';
  if (!recordKinds.has(kind) && geometry?.type !== 'LineString') return 'A road needs a line.';
  return null;
}

// A turn rule is a Point at the junction where the turn is stated. A via-node rule joins its two roads at that junction;
// via ways run from one road to the other as one chain, and the Point stands at a junction on that path.
function roadParts(byId, entityId) {
  return partsOf(byId, entityId).filter(isRoadLine);
}

function restrictionProblem(properties, geometry, byId) {
  if (properties.kind !== 'restriction') return null;
  if (geometry?.type !== 'Point') return 'A turn rule needs a Point at its junction.';
  if (!properties.restriction || !properties.from || !properties.to) return 'A turn rule needs its turn and two roads.';
  const viaNodes = listOf(properties.viaNodes);
  const viaWays = listOf(properties.viaWays);
  if (viaNodes.length + viaWays.length === 0) return 'A turn rule needs at least one via link.';
  if ([properties.viaNodes, properties.viaWays].some(value => value !== undefined && !Array.isArray(value))) {
    return 'A turn rule needs via links as lists.';
  }
  const fromParts = roadParts(byId, properties.from);
  const toParts = roadParts(byId, properties.to);
  const viaWayParts = viaWays.flatMap(way => roadParts(byId, way));
  const namedViaWayIds = new Set(viaWays);
  const missingViaWay = viaWays.some(way => !anyPartIs(byId, way, isRoadLine));
  if (fromParts.length === 0 || toParts.length === 0 || missingViaWay) {
    return 'A turn rule must name a road in this file.';
  }
  if (viaNodes.some(node => !anyPartIs(byId, node, entry => isKind(entry, 'junction')))) {
    return 'A turn rule must name a junction in this file.';
  }
  const viaPositions = [
    ...viaNodes.flatMap(node =>
      partsOf(byId, node)
        .filter(entry => isKind(entry, 'junction'))
        .map(entry => entry.feature.geometry?.coordinates)
    ),
    ...viaWayParts.flatMap(entry => endCoordinatesOf(entry))
  ].filter(Boolean);
  if (!viaPositions.some(position => isSameValue(position, geometry.coordinates))) {
    return 'A turn rule must stand at one of its via links.';
  }
  if (viaWays.length > 0) {
    return viaWayProblem(geometry, byId, fromParts, toParts, viaWayParts, namedViaWayIds);
  }
  const meetsAtViaNode = viaNodes.some(
    node => fromParts.some(part => endsAtNode(part, node).length > 0) && toParts.some(part => endsAtNode(part, node).length > 0)
  );
  return meetsAtViaNode ? null : 'Both roads of a turn must end at its via junction.';
}

function linkedEntriesProblem(entries, byId) {
  for (const entry of entries) {
    const {properties, geometry} = entry.feature;
    const problem = propertyProblem(properties, geometry);
    if (problem) return problem;
    const {streetEntityId, startNode, endNode} = properties;
    if (streetEntityId !== undefined && !anyPartIs(byId, streetEntityId, entry => isKind(entry, 'street'))) {
      return 'A road must name a street in this file.';
    }
    for (const node of [startNode, endNode].filter(Boolean)) {
      if (!anyPartIs(byId, node, entry => isKind(entry, 'junction'))) {
        return 'A road must name a junction in this file.';
      }
    }
    const turnRuleProblem = restrictionProblem(properties, geometry, byId);
    if (turnRuleProblem) return turnRuleProblem;
  }
  return null;
}

function junctionProblems(entries, byId) {
  const endsByNode = new Map();
  for (const entry of entries.filter(isRoadLine)) {
    for (const end of ['start', 'end']) {
      const node = entry.feature.properties[`${end}Node`];
      if (!node) continue;
      const coordinates = entry.feature.geometry.coordinates;
      const coordinate = coordinates[end === 'start' ? 0 : coordinates.length - 1];
      endsByNode.set(node, [...(endsByNode.get(node) ?? []), {entry, end, coordinate}]);
    }
  }
  for (const entry of entries.filter(current => isKind(current, 'junction'))) {
    const {geometry} = entry.feature;
    if (geometry?.type !== 'Point') return 'A junction needs a Point.';
    if (!junctionFacts.some(name => entry.feature.properties[name] !== undefined)) {
      return 'A junction must state a fact.';
    }
    const ends = endsByNode.get(idOf(entry)) ?? [];
    if (ends.length === 0) return 'A junction must be where a road ends.';
    if (!ends.every(({coordinate}) => isSameValue(coordinate, geometry.coordinates))) {
      return 'A junction must stay where its roads end.';
    }
  }
  for (const [node, ends] of endsByNode) {
    if (ends.length < 2) continue;
    const {coordinate} = ends[0];
    if (!ends.every(end => isSameValue(end.coordinate, coordinate)) && anyPartIs(byId, node, entry => isKind(entry, 'junction'))) {
      return 'Road ends of one junction must share its point.';
    }
  }
  return null;
}

// Checks every object of the resulting file, including links that one open edit cannot see on its own.
export function partsById(roads) {
  const byId = new Map();
  for (const entry of roads) {
    const id = idOf(entry);
    const parts = byId.get(id);
    if (parts) parts.push(entry);
    else byId.set(id, [entry]);
  }
  return byId;
}

const partsOf = (byId, entityId) => byId.get(entityId) ?? [];
const firstPartOf = (byId, entityId) => partsOf(byId, entityId)[0];
const anyPartIs = (byId, entityId, check) => partsOf(byId, entityId).some(check);

export function version5RoadsResultProblem(entries) {
  const roads = entries.filter(entry => !entry.filename || entry.filename === roadsFile);
  const byId = partsById(roads);
  return linkedEntriesProblem(roads, byId) ?? junctionProblems(roads, byId);
}

// Apply, Delete, import, Undo and Redo all judge the file the step would leave against the reviewed source.
export function version5RoadResultProblemForEdits(_session, context, edits) {
  const roadEdits = edits.filter(({filename}) => !filename || filename === roadsFile);
  if (roadEdits.length === 0) return null;
  const [change, ...extraEdits] = roadEdits;
  return version5RoadsResultProblem(resultingRoadEntries(change, context, extraEdits));
}

function newJunctionProblem(edit, context) {
  if (edit.before || edit.feature?.properties.kind !== 'junction' || !edit.feature.geometry) return null;
  const ends = endsAtPoint(context.entriesOf(roadsFile), edit.feature.geometry.coordinates);
  if (ends.length === 0) return 'Put the junction at the end of a road.';
  if (ends.every(({node}) => node)) return 'That road end already has a junction.';
  return null;
}

// One feature gets one companion edit, even when both of its ends or several links name the same junction. Building on
// the edit already recorded keeps the changes of one step from overwriting each other.
function companionWith(edits, entry, change) {
  const current = edits.get(entry.key)?.after ?? entry.feature;
  const after = change(current);
  edits.set(entry.key, {filename: roadsFile, key: entry.key, after});
}

function companionWithProperties(edits, entry, properties) {
  companionWith(edits, entry, current => ({
    ...current,
    properties: {...current.properties, ...properties}
  }));
}

function companionWithEnd(edits, entry, end, coordinate) {
  companionWith(edits, entry, current => withEndAt(current, end, coordinate));
}

// A new junction takes the unlinked ends at its point in the same step, so it is a fact about those roads at once.
function newJunctionCompanions(edit, context) {
  if (edit.before || edit.feature?.properties.kind !== 'junction' || !edit.feature.geometry) return [];
  const node = idOf(edit);
  const edits = new Map();
  for (const {entry, end, node: linked} of endsAtPoint(context.entriesOf(roadsFile), edit.feature.geometry.coordinates)) {
    if (!linked) companionWithProperties(edits, entry, {[`${end}Node`]: node});
  }
  return [...edits.values()];
}

// An open edit is judged with the companion changes it records, so a junction may follow a moved road end.
export function version5RoadEditProblem(change, context) {
  const ownProblem = newJunctionProblem(change, context);
  if (ownProblem) return ownProblem;
  const companions = version5RoadCompanions(change, context);
  const entries = resultingRoadEntries(change, context, companions);
  return version5RoadsResultProblem(entries);
}

function junctionMoveCompanions(edit, context) {
  if (!edit.before || !edit.feature.geometry) return [];
  const coordinate = edit.feature.geometry.coordinates;
  if (isSameValue(edit.before.geometry.coordinates, coordinate)) return [];
  const node = idOf({key: edit.key, feature: edit.before});
  const edits = new Map();
  for (const entry of context.entriesOf(roadsFile)) {
    for (const end of endsAtNode(entry, node)) companionWithEnd(edits, entry, end, coordinate);
  }
  return [...edits.values()];
}

// A moved road end takes its junction with it, and every other road end at that junction, in the same step.
export function roadEndCompanions(edit, context) {
  if (!edit.before || !edit.feature.properties.startNode && !edit.feature.properties.endNode) return [];
  const edits = new Map();
  for (const {coordinate, node} of movedEnds(edit.before, edit.feature)) {
    if (!node) continue;
    const junction = context.entriesOf(roadsFile).find(entry => idOf(entry) === node);
    if (!isKind(junction ?? {}, 'junction')) continue;
    companionWith(edits, junction, current => ({
      ...current,
      geometry: {type: 'Point', coordinates: coordinate}
    }));
    for (const entry of context.entriesOf(roadsFile)) {
      if (entry.key === edit.key) continue;
      for (const end of endsAtNode(entry, node)) companionWithEnd(edits, entry, end, coordinate);
    }
  }
  return [...edits.values()];
}

export function version5RoadCompanions(edit, context) {
  if (!edit.feature) return [];
  if (edit.feature.properties.kind === 'junction') {
    return edit.before ? junctionMoveCompanions(edit, context) : newJunctionCompanions(edit, context);
  }
  return roadEndCompanions(edit, context);
}

const hasOtherParts = (entry, entries) => {
  const id = idOf(entry);
  return id !== undefined && entries.some(other => other.key !== entry.key && idOf(other) === id);
};

// A linked object cannot disappear while roads or turn rules still name it.
export function version5RoadDeletion(entry, context) {
  const entries = context.entriesOf(roadsFile);
  const id = idOf(entry);
  const {kind} = entry.feature.properties;
  const anotherPartRemains = hasOtherParts(entry, entries);
  if (kind === 'street') {
    if (anotherPartRemains) return {problem: null, edits: [], message: ''};
    const linked = entries.filter(current => isRoadLine(current) && current.feature.properties.streetEntityId === id);
    return linked.length === 0 ? {problem: null, edits: [], message: ''} : {
      problem: `${linked.length} road${linked.length === 1 ? '' : 's'} still name this street. Unlink them first.`
    };
  }
  if (kind === 'junction') {
    if (anotherPartRemains) return {problem: null, edits: [], message: ''};
    const roads = entries.filter(current => endsAtNode(current, id).length > 0);
    const rules = entries.filter(current =>
      isKind(current, 'restriction') &&
      (restrictionStandsAt(current, entry.feature.geometry?.coordinates) ||
        listOf(current.feature.properties.viaNodes).includes(id))
    );
    if (roads.length === 0 && rules.length === 0) return {problem: null, edits: [], message: ''};
    if (roads.length > 0) {
      return {problem: `${roads.length} road${roads.length === 1 ? '' : 's'} still end at this junction. Disconnect them first.`};
    }
    return {problem: `${rules.length} turn rule${rules.length === 1 ? '' : 's'} still name this junction. Delete them first.`};
  }
  if (isRoadLine(entry)) {
    const linked = entries.filter(current =>
      isKind(current, 'restriction') &&
      [
        current.feature.properties.from,
        current.feature.properties.to,
        ...listOf(current.feature.properties.viaWays)
      ].includes(id)
    );
    if (linked.length > 0 && !anotherPartRemains) {
      return {
        problem: `${linked.length} turn rule${linked.length === 1 ? '' : 's'} still name this road. Delete them first.`
      };
    }
    // No junction may be left pointing at nothing. Take the ones this road was the last to reach in the same step.
    const remaining = entries.filter(current => current.key !== entry.key);
    const orphans = remaining.filter(current =>
      isKind(current, 'junction') &&
      !remaining.some(candidate => endsAtNode(candidate, idOf(current)).length > 0)
    );
    const namedOrphans = orphans.filter(orphan =>
      remaining.some(current =>
        restrictionStandsAt(current, orphan.feature.geometry?.coordinates) ||
        listOf(current.feature.properties.viaNodes).includes(idOf(orphan))
      )
    );
    if (namedOrphans.length > 0) {
      return {
        problem: `${namedOrphans.length} junction${namedOrphans.length === 1 ? '' : 's'} left without a road ` +
          'still belong to turn rules. Delete them first.'
      };
    }
    return {
      problem: null,
      edits: orphans.map(orphan => ({filename: roadsFile, key: orphan.key, after: null})),
      message: orphans.length
        ? `${orphans.length} junction${orphans.length === 1 ? '' : 's'} left without a road will also be removed.`
        : ''
    };
  }
  return {problem: null, edits: [], message: ''};
}

const roadTitle = ({properties}, context) => {
  const {kind, streetEntityId} = properties;
  if (recordKinds.has(kind)) return properties.name || valueLabel('kind', kind);
  const street = context.entriesOf(roadsFile).find(entry => idOf(entry) === streetEntityId);
  return street?.feature.properties.name || valueLabel('kind', properties.kind ?? 'road');
};

const roadSections = ({properties}, {context}) => {
  const sections = {
    street: {title: 'Street', fields: ['kind', 'name', 'name:en']},
    junction: {title: 'Junction', fields: ['kind', ...junctionFacts]},
    restriction: {title: 'Turn rule', fields: ['kind', ...restrictionOnlyFields]},
    road: {title: 'Road', fields: ['kind', 'streetEntityId', 'startNode', 'endNode', 'pathClass', 'ref']}
  };
  const section = sections[recordKinds.has(properties.kind) ? properties.kind : 'road'];
  if (context.isPhone()) return [{title: 'Object', fields: section.fields}];
  if (section !== sections.road) return [section];
  return [
    section,
    {
      title: 'Who may use it',
      fields: ['motor_vehicle', 'foot', 'bicycle', 'oneway', 'maxspeed', 'access']
    },
    {title: 'More', fields: ['surface', 'lit', 'smoothness', 'bridge', 'tunnel', 'layer', 'junction'], isCollapsed: true}
  ];
};

// A drawn end states its junction, and a typed list becomes the array the contract asks for. Nothing is copied from a
// linked street or junction.
function preparedRoad(feature, context) {
  const linked = linkEndsAtJunctions(feature, context);
  const prepared = {...linked, properties: {...linked.properties}};
  for (const name of ['viaNodes', 'viaWays']) {
    const value = prepared.properties[name];
    if (typeof value !== 'string') continue;
    const entries = value.split(',').map(item => item.trim()).filter(Boolean);
    if (entries.length === 0) delete prepared.properties[name];
    else prepared.properties[name] = entries;
  }
  return prepared;
}

// The public road-label layer gets the linked street's name for this preview only; the source road keeps no name.
export function roadPreviewFeatures(publishedLayer, features) {
  if (publishedLayer?.id !== 'road-labels') return features;
  const names = new Map(
    features
      .filter(feature => feature.properties?.kind === 'street')
      .map(feature => [identityOf(feature), feature.properties.name])
  );
  return features.flatMap(feature => {
    if (recordKinds.has(feature.properties?.kind)) return [];
    const name = names.get(feature.properties?.streetEntityId);
    return name ? [{...feature, properties: {...feature.properties, name}}] : [];
  });
}

export const version5RoadBehaviors = {
  [roadsFile]: {
    ...defaultBehavior(roadsFile, null, 5),
    kind: ({properties}) => valueLabel('kind', properties.kind ?? 'road'),
    title: roadTitle,
    sections: roadSections,
    controls: edit => ({
      streetEntityId: value => streetField(value, edit.context),
      startNode: value => junctionField('startNode', value, edit.context),
      endNode: value => junctionField('endNode', value, edit.context),
      from: value => roadField('from', value, edit.context),
      to: value => roadField('to', value, edit.context),
      viaNodes: value =>
        linkedListField(
          'viaNodes',
          value,
          edit.context.entriesOf(roadsFile).filter(entry => isKind(entry, 'junction')),
          entry => idOf(entry),
          'Choose a via junction'
        ),
      viaWays: value =>
        linkedListField(
          'viaWays',
          value,
          edit.context.entriesOf(roadsFile).filter(isRoadLine),
          entry => idOf(entry),
          'Choose a via road'
        )
    }),
    prepared: preparedRoad,
    problem: version5RoadEditProblem,
    resultProblem: (edits, context) => version5RoadResultProblemForEdits(context.session, context, edits),
    companionEdits: version5RoadCompanions,
    deletion: version5RoadDeletion,
    // A turn rule or a road end placed near a junction lands on it, so the stored link and the drawn line agree.
    snappedPoint: (event, context) => {
      const coordinate = event.lngLat?.toArray?.();
      const junction = coordinate && junctionNearPoint(context, coordinate);
      return junction ? junction.feature.geometry.coordinates : null;
    },
    // The streets, junctions and rules are objects of the same file but not of the roads layer. The public cartography
    // draws the whole file while that layer is open or its edits are pending; another layer keeps its published form.
    previewEntries: (filename, {session, sources, layer}) => {
      if (!sources.has(filename)) return null;
      const hasRoadEdits = session.changedFiles?.().includes(filename) ?? false;
      return layer?.id === roadsLayerId || hasRoadEdits ? session.workingEntries(filename) : null;
    },
    previewFeatures: roadPreviewFeatures
  }
};
