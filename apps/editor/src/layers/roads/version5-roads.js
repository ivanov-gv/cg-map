// Version 5 roads hold their own streets, junctions and turn rules. A road names a street for its label, its ends name
// junctions, and nothing derives a surface fact from land cover. A link is followed only for display, never stored back
// on the road ([ADR 0049](../../../../../docs/decisions/0049-data-stored-as-shown.md)).
import {createElementWithText} from '../../shared/dom.js';
import {valueLabel} from '../../inspector/field-catalog.js';
import {chosenField} from '../../inspector/form-controls.js';

const roadsFile = 'roads.geojson';
const forbiddenFields = ['startLevel', 'endLevel', 'inGreenArea'];
const junctionFacts = ['level', 'crossing', 'traffic_signals', 'junctionKind'];
const junctionOnlyFields = [...junctionFacts];
const restrictionOnlyFields = ['restriction', 'from', 'to', 'viaNodes', 'viaWays'];
const pathClasses = new Set(['park', 'city', 'trail']);
const recordKinds = new Set(['street', 'junction', 'restriction']);
const isSameValue = (first, second) => JSON.stringify(first) === JSON.stringify(second);
const idOf = ({key, feature}) => feature.properties.entityId ?? key;
const isKind = (entry, kind) => entry?.feature?.properties.kind === kind;
const isRoadLine = entry =>
  entry?.feature?.geometry?.type === 'LineString' && !recordKinds.has(entry.feature.properties.kind);

function chooseStreet(entries, onChosen) {
  const streets = entries.filter(entry => isKind(entry, 'street'));
  const dialog = document.createElement('dialog');
  dialog.className = 'street-dialog';
  dialog.append(createElementWithText('h2', 'Choose a street'));
  for (const entry of streets) {
    const label = entry.feature.properties.name || idOf(entry);
    const button = createElementWithText('button', label);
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

// A road picks a street from the same file; the field keeps the identity Apply reads like any other property.
export function streetField(value, context) {
  return chosenField('streetEntityId', value, 'Choose', (_current, onChosen) =>
    chooseStreet(context.entriesOf(roadsFile), onChosen)
  );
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
    const after = edit.after ?? edit.feature;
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
  if (!recordKinds.has(kind) && geometry?.type !== 'LineString') return 'A road needs a line.';
  return null;
}

function restrictionProblem(properties, geometry, byId, viaNodes = [], viaWays = []) {
  if (properties.kind !== 'restriction') return null;
  if (geometry !== null) return 'A turn rule has no geometry.';
  const roads = [properties.from, properties.to, ...viaWays];
  if (roads.some(reference => !isRoadLine(byId.get(reference) ?? {}))) {
    return 'A turn rule must name a road in this file.';
  }
  if (viaNodes.some(node => !isKind(byId.get(node) ?? {}, 'junction'))) {
    return 'A turn rule must name a junction in this file.';
  }
  return null;
}

function linkedEntriesProblem(entries, byId) {
  for (const entry of entries) {
    const {properties, geometry} = entry.feature;
    const problem = propertyProblem(properties, geometry);
    if (problem) return problem;
    const {kind, streetEntityId, startNode, endNode, viaNodes = [], viaWays = []} = properties;
    if (kind === 'street' && geometry !== null) return 'A street has no geometry.';
    if (streetEntityId !== undefined && !isKind(byId.get(streetEntityId) ?? {}, 'street')) {
      return 'A road must name a street in this file.';
    }
    for (const node of [startNode, endNode].filter(Boolean)) {
      if (!isKind(byId.get(node) ?? {}, 'junction')) return 'A road must name a junction in this file.';
    }
    const turnRuleProblem = restrictionProblem(properties, geometry, byId, viaNodes, viaWays);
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
    if (!ends.every(end => isSameValue(end.coordinate, coordinate)) && byId.get(node)) {
      return 'Road ends of one junction must share its point.';
    }
  }
  return null;
}

// Checks every object of the resulting file, including links that one open edit cannot see on its own.
export function version5RoadsResultProblem(entries) {
  const roads = entries.filter(entry => !entry.filename || entry.filename === roadsFile);
  const byId = new Map(roads.map(entry => [idOf(entry), entry]));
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

// A new junction takes the unlinked ends at its point in the same step, so it is a fact about those roads at once.
function newJunctionCompanions(edit, context) {
  if (edit.before || edit.feature?.properties.kind !== 'junction' || !edit.feature.geometry) return [];
  const node = idOf(edit);
  return endsAtPoint(context.entriesOf(roadsFile), edit.feature.geometry.coordinates)
    .filter(({node: linked}) => !linked)
    .map(({entry, end}) => ({
      filename: roadsFile,
      key: entry.key,
      after: {...entry.feature, properties: {...entry.feature.properties, [`${end}Node`]: node}}
    }));
}

// An open edit is judged with the companion changes it records, so a junction may follow a moved road end.
export function version5RoadEditProblem(change, context) {
  const ownProblem = newJunctionProblem(change, context);
  if (ownProblem) return ownProblem;
  const companions = version5RoadCompanions(change, context);
  const entries = resultingRoadEntries(change, context, companions);
  return version5RoadsResultProblem(entries);
}

function movedJunctionProblem(edit, context) {
  if (edit.feature.properties.kind !== 'junction' || !edit.before || !edit.feature.geometry) return null;
  const coordinate = edit.feature.geometry.coordinates;
  if (isSameValue(edit.before.geometry.coordinates, coordinate)) return null;
  const node = idOf({key: edit.key, feature: edit.before});
  const linked = context.entriesOf(roadsFile).filter(entry => endsAtNode(entry, node).length > 0);
  return linked.length === 0 ? 'A junction must stay where a road ends.' : null;
}

function junctionMoveCompanions(edit, context) {
  if (!edit.before || !edit.feature.geometry) return [];
  const coordinate = edit.feature.geometry.coordinates;
  if (isSameValue(edit.before.geometry.coordinates, coordinate)) return [];
  const node = idOf({key: edit.key, feature: edit.before});
  return context
    .entriesOf(roadsFile)
    .filter(entry => endsAtNode(entry, node).length > 0)
    .map(entry => ({
      filename: roadsFile,
      key: entry.key,
      after: endsAtNode(entry, node).reduce(
        (feature, end) => withEndAt(feature, end, coordinate),
        entry.feature
      )
    }));
}

// A moved road end takes its junction with it, and every other road end at that junction, in the same step.
export function roadEndCompanions(edit, context) {
  if (!edit.before || !edit.feature.properties.startNode && !edit.feature.properties.endNode) return [];
  const edits = new Map();
  for (const {coordinate, node} of movedEnds(edit.before, edit.feature)) {
    if (!node) continue;
    const junction = context.entriesOf(roadsFile).find(entry => idOf(entry) === node);
    if (!isKind(junction ?? {}, 'junction')) continue;
    edits.set(junction.key, {
      filename: roadsFile,
      key: junction.key,
      after: {...junction.feature, geometry: {type: 'Point', coordinates: coordinate}}
    });
    for (const entry of context.entriesOf(roadsFile)) {
      if (entry.key === edit.key || endsAtNode(entry, node).length === 0) continue;
      edits.set(entry.key, {
        filename: roadsFile,
        key: entry.key,
        after: endsAtNode(entry, node).reduce((feature, part) => withEndAt(feature, part, coordinate), entry.feature)
      });
    }
  }
  return [...edits.values()];
}

export function version5RoadCompanions(edit, context) {
  if (!edit.feature) return [];
  if (edit.feature.properties.kind === 'junction') {
    return edit.before ? junctionMoveCompanions(edit, context) : newJunctionCompanions(edit, context);
  }
  return movedJunctionProblem(edit, context) ? [] : roadEndCompanions(edit, context);
}

// A linked object cannot disappear while roads or turn rules still name it.
export function version5RoadDeletion(entry, context) {
  const entries = context.entriesOf(roadsFile);
  const id = idOf(entry);
  const {kind} = entry.feature.properties;
  if (kind === 'street') {
    const linked = entries.filter(current => isRoadLine(current) && current.feature.properties.streetEntityId === id);
    return linked.length === 0 ? {problem: null, edits: [], message: ''} : {
      problem: `${linked.length} road${linked.length === 1 ? '' : 's'} still name this street. Unlink them first.`
    };
  }
  if (kind === 'junction') {
    const roads = entries.filter(current => endsAtNode(current, id).length > 0);
    const rules = entries.filter(current =>
      isKind(current, 'restriction') && (current.feature.properties.viaNodes ?? []).includes(id)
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
      ['from', 'to', ...(current.feature.properties.viaWays ?? [])].includes(id)
    );
    if (linked.length > 0) {
      return {
        problem: `${linked.length} turn rule${linked.length === 1 ? '' : 's'} still name this road. Delete them first.`
      };
    }
    // No junction may be left pointing at nothing. Take the ones this road was the last to reach in the same step.
    const remaining = entries.filter(current => idOf(current) !== id);
    const orphans = remaining.filter(current =>
      isKind(current, 'junction') &&
      !remaining.some(candidate => endsAtNode(candidate, idOf(current)).length > 0)
    );
    const namedOrphans = orphans.filter(orphan =>
      remaining.some(current =>
        isKind(current, 'restriction') && (current.feature.properties.viaNodes ?? []).includes(idOf(orphan))
      )
    );
    if (namedOrphans.length > 0) {
      return {
        problem: `${namedOrphans.length} junction${namedOrphans.length === 1 ? '' : 's'} left without a road ` +
          'still name turn rules. Delete them first.'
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
    road: {title: 'Road', fields: ['kind', 'streetEntityId', 'pathClass', 'ref']}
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

// A typed list of identities becomes the array the contract asks for. Nothing is copied from a linked street.
function preparedRoad(feature) {
  const prepared = {...feature, properties: {...feature.properties}};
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
      .map(feature => [feature.properties.entityId, feature.properties.name])
  );
  return features.flatMap(feature => {
    if (recordKinds.has(feature.properties?.kind)) return [];
    const name = names.get(feature.properties?.streetEntityId);
    return name ? [{...feature, properties: {...feature.properties, name}}] : [];
  });
}

export const version5RoadBehaviors = {
  [roadsFile]: {
    kind: ({properties}) => valueLabel('kind', properties.kind ?? 'road'),
    title: roadTitle,
    sections: roadSections,
    controls: edit => ({
      streetEntityId: value => streetField(value, edit.context),
      from: value => linkField('from', value),
      to: value => linkField('to', value),
      viaNodes: value => linkField('viaNodes', value),
      viaWays: value => linkField('viaWays', value)
    }),
    prepared: preparedRoad,
    problem: version5RoadEditProblem,
    resultProblem: (edits, context) => version5RoadResultProblemForEdits(context.session, context, edits),
    companionEdits: version5RoadCompanions,
    deletion: version5RoadDeletion,
    // The streets and junctions are objects of the same file but not of the roads layer. The public cartography still
    // draws the whole file, so the label layer must see the linked street, not just the pickable road lines.
    previewEntries: (filename, {session, sources}) =>
      sources.has(filename) ? session.workingEntries(filename) : null,
    previewFeatures: roadPreviewFeatures
  }
};
