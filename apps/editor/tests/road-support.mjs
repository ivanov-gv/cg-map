// A few roads to edit, and the edits of roads and junctions as the inspector makes them: what Apply records, checked by
// the rules of this app.
import assert from 'node:assert/strict';
import {startingOrigins} from '../src/geometry/line-origins.js';
import {junctionBehaviors, junctionFile} from '../src/layers/roads/layer-junctions.js';
import {roadBehaviors} from '../src/layers/roads/layer-roads.js';
import {operationProblem} from '../src/layers/shared/layer-rules.js';
import {at} from './e2e/fixture-city.mjs';
import {pinnedRules} from './pinned-rules.mjs';
import {behaviorContextOf, entryOf, lineOf, pointAt, sessionWith, sourceFeature} from './session-support.mjs';

const roadsFile = 'roads.geojson';

// Points are steps east and north of the centre of the fixture city.
export const pointsAt = steps => steps.map(([east, north]) => at(east, north));

// A road from a node to a node. An end without one is cut off by the edge of the detailed map.
export const road = (entityId, steps, [startNode, endNode] = [], properties = {}) =>
  sourceFeature(
    entityId,
    {kind: 'residential', ...properties, ...(startNode ? {startNode} : {}), ...(endNode ? {endNode} : {})},
    lineOf(...pointsAt(steps))
  );

// The junction record of a node, or of a place where roads only pass.
export const record = (entityId, [east, north], properties) =>
  sourceFeature(entityId, {kind: 'junction', ...properties}, pointAt(at(east, north)));

export const rule = (entityId, properties) =>
  sourceFeature(entityId, {kind: 'restriction', restriction: 'no_left_turn', ...properties});

export const contextWith = (...features) => behaviorContextOf(sessionWith({[roadsFile]: features}));

export const roadEntries = context => context.entriesOf(roadsFile);
export const roadEntry = (context, entityId) => entryOf(context.session, roadsFile, entityId);

// What an edit leaves of an object: its feature, null when it is deleted, or undefined when it is not touched.
export function afterOf(edits, entityId, context) {
  const key = roadEntry(context, entityId)?.key ?? entityId;
  return edits.find(edit => edit.key === key)?.after;
}

// The objects of one kind that the edits add.
export const addedOf = (edits, kind) =>
  edits.filter(({key, after}) => key.startsWith('local:') && after?.properties.kind === kind).map(({after}) => after);

function assertAllowed(edits, session) {
  for (const {filename, key, after} of edits) {
    const before = session.baseFeature(filename, key);
    if (!after || JSON.stringify(before) === JSON.stringify(after)) continue;
    const operation = {filename, operation: before ? 'modify' : 'add', reference: {localId: key}, before, after};
    assert.equal(operationProblem(operation, pinnedRules), null, JSON.stringify(after.properties));
  }
}

// What Apply of a road records: {own, edits, problem}, where edits are those of everything else. A change has the points
// of the road and which of them each was, its facts, and what was chosen beside the form. A key without a road draws one.
export function editedRoad(context, key, {coordinates, origins, properties = {}, extras = {}}) {
  const {session} = context;
  const before = session.workingFeature(roadsFile, key) ?? null;
  const geometry = coordinates ? {type: 'LineString', coordinates} : before.geometry;
  const known = before ?? {type: 'Feature', properties: {entityId: key}};
  const feature = {...known, properties: {...known.properties, ...properties}, geometry};
  const knownOrigins = origins ?? (before && startingOrigins(before.geometry));
  const edit = {filename: roadsFile, key, extras, origins: knownOrigins, context, isNew: !before};
  const {prepared, problem, companionEdits} = roadBehaviors.road;
  const own = prepared(feature, context, edit);
  const change = {...edit, feature: own, before};
  const foundProblem = problem(change, context);
  if (foundProblem) return {own, edits: [], problem: foundProblem};
  const edits = companionEdits(change, context);
  assertAllowed([{filename: roadsFile, key, after: own}, ...edits], session);
  return {own, edits, problem: null};
}

export function applyRoad(context, key, change) {
  const {own, edits, problem} = editedRoad(context, key, change);
  assert.equal(problem, null);
  context.session.recordEdits('roads', [{filename: roadsFile, key, after: own}, ...edits]);
}

// What Apply of the junction at a place records: {edits, problem}. to is where it is moved, and extras are the choices.
export function editedJunction(context, entry, {to, extras = {}}) {
  const {problem, companionEdits} = junctionBehaviors[junctionFile];
  const geometry = {type: 'Point', coordinates: to ?? entry.feature.geometry.coordinates};
  const edit = {...entry, feature: {...entry.feature, geometry}, extras};
  const foundProblem = problem(edit, context);
  const edits = companionEdits(edit, context);
  assertAllowed(edits, context.session);
  return {edits, problem: foundProblem};
}

export function applyEdits(context, {edits, problem}) {
  assert.equal(problem, null);
  assertAllowed(edits, context.session);
  context.session.recordEdits('roads', edits);
}
