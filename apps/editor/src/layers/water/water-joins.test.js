import test from 'node:test';
import assert from 'node:assert/strict';
import {withoutJoin} from '../../geometry/line-joining.js';
import {behaviorContextOf, sessionWith} from '../../../tests/session-support.mjs';
import {waterBehaviors} from './layer-water.js';
import {
  flowsInto,
  joinedWaterPoints,
  linesTouched,
  riverEndingOnShores,
  waterJointsIn,
  waterwaysKeepingShore
} from './water-joins.js';

const origin = [19.25, 42.44];
// About eight metres east and eleven north.
const step = 0.0001;
const at = (east, north) => [origin[0] + east * step, origin[1] + north * step].map(value => Math.round(value * 1e7) / 1e7);
const entry = (key, kind, geometry, properties = {}) => ({
  filename: 'surface.geojson',
  key,
  feature: {type: 'Feature', properties: {kind, entityId: key, ...properties}, geometry}
});
const line = (key, points, kind = 'stream', properties = {}) =>
  entry(key, kind, {type: 'LineString', coordinates: points.map(([east, north]) => at(east, north))}, properties);
const lake = entry('lake', 'lake', {type: 'Polygon', coordinates: [[at(4, 0), at(6, 0), at(6, 2), at(4, 2), at(4, 0)]]});
// A context over these entries, and the edits that a changed waterway makes there. Keys are those of the session.
function waterwayEdits(change, entries) {
  const session = sessionWith({'surface.geojson': entries.map(({feature}) => feature)});
  const keyOf = key => session.entriesOfEntity('surface.geojson', key)[0]?.key ?? key;
  const edits = waterBehaviors.waterway.companionEdits({extras: {}, ...change, key: keyOf(change.key)}, behaviorContextOf(session));
  return edits.map(({after}) => ({key: after.properties.entityId, after}));
}
const everything = [19.2, 42.4, 19.3, 42.5];
const river = line('river', [[0, 0], [2, 0], [4, 1]], 'river');
const ringOf = (...corners) => [...corners, corners[0]].map(([east, north]) => at(east, north));
// The land around the lake, and south of it the sea.
const land = entry('land', 'land', {
  type: 'Polygon',
  coordinates: [ringOf([-9, -2], [9, -2], [9, 9], [-9, 9]), ringOf([4, 0], [6, 0], [6, 2], [4, 2])]
});
const sea = entry('sea', 'sea', {type: 'MultiPolygon', coordinates: [[ringOf([-9, -9], [9, -9], [9, -2], [-9, -2])]]});
const statusesOf = (...entries) => waterJointsIn(everything, entries).map(({status}) => status).sort();

test('a waterway joins another that has its point and the shore it ends on, and a spring is loose', () => {
  assert.deepEqual(statusesOf(river, lake), ['deadEnd', 'joined']);
  assert.deepEqual(statusesOf(river, lake, line('brook', [[2, 3], [2, 0]])), ['deadEnd', 'deadEnd', 'joined', 'joined']);
});

test('an end beside other water and a crossing without a join are found, and a culvert under a canal is not', () => {
  assert.ok(statusesOf(river, line('brook', [[1, 3], [1, 0.2]])).includes('near'));
  assert.ok(statusesOf(river, line('brook', [[1, 3], [1, -3]])).includes('crossing'));
  assert.ok(!statusesOf(river, line('brook', [[1, 3], [1, -3]], 'stream', {tunnel: 'culvert'})).includes('crossing'));
  assert.deepEqual(statusesOf(lake, land), [], 'an outline is no waterway');
});

test('the joined points of a waterway are those of other lines and the ends on a shore', () => {
  const brook = line('brook', [[2, 3], [2, 0]]);
  assert.deepEqual(joinedWaterPoints(river, [river, brook, lake]), [at(2, 0), at(4, 1)]);
});

test('a drawn brook gives the river it is put on a point there', () => {
  const drawn = line('local:1', [[1, 3], [1, 0]]);
  const [joined] = waterwayEdits({key: 'local:1', feature: drawn.feature, before: null}, [river]);
  assert.deepEqual(joined.after.geometry.coordinates[1], at(1, 0));
  assert.deepEqual(linesTouched('local:1', null, line('x', [[1, 3], [1, 2]]).feature.geometry, [river]), []);
});

test('a disconnected end is pulled back and takes nothing along', () => {
  const brook = line('brook', [[2, 3], [2, 0]]);
  const geometry = withoutJoin(brook.feature.geometry, 1);
  assert.ok(geometry.coordinates[1][1] > at(2, 0)[1]);
  const change = {key: 'brook', feature: {...brook.feature, geometry}, before: brook.feature};
  assert.equal(waterwayEdits(change, [river, brook]).length, 1);
  assert.deepEqual(waterwayEdits({...change, extras: {freePoints: ['19.250200 42.440000']}}, [river, brook]), []);
});

test('a mouth on the coast, in the sea or inside a water area is joined, and one on dry land is not', () => {
  assert.deepEqual(statusesOf(line('brook', [[3, 3], [3, -2]]), land, sea), ['deadEnd', 'joined']);
  assert.deepEqual(statusesOf(line('brook', [[3, 3], [3, -5]]), land, sea), ['deadEnd', 'joined']);
  assert.deepEqual(statusesOf(line('brook', [[3, 3], [3, 5]]), land, sea), ['deadEnd', 'deadEnd']);
  const through = line('through', [[3, 1], [5, 1]], 'river');
  assert.deepEqual(statusesOf(through, lake), ['deadEnd', 'joined']);
  assert.equal(flowsInto(through, [through, lake]).key, 'lake');
  const brook = line('brook', [[5, 3], [5, 1]]);
  const river = line('river', [[4.5, 1], [5, 1], [5, 3]]);
  assert.equal(flowsInto(brook, [lake, river]).key, 'river', 'the line it shares a point with comes before the area around it');
});

test('a river that is drawn as an area too does not flow into itself', () => {
  const wide = entry('wide', 'river', lake.feature.geometry, {riverEntityId: 'river'});
  const inside = line('river', [[5, 1], [6, 1]], 'river');
  assert.equal(flowsInto(inside, [inside, wide, land]), undefined);
  assert.equal(flowsInto(line('brook', [[8, 1], [6, 1]]), [inside, wide, land]).key, 'river');
});

test('a river keeps its mouth on the coast when either of them is dragged', () => {
  const brook = line('brook', [[3, 3], [3, -2]]);
  const dragged = {...brook.feature.geometry, coordinates: [at(3, 3), at(4, -1.5)]};
  assert.deepEqual(riverEndingOnShores(brook.feature.geometry, dragged, [sea, land]).coordinates[1], at(4, -2));

  const [oldSide, newSide] = [[at(-9, -2), at(9, -2)], [at(-9, -3), at(9, -3)]];
  const moved = {moved: new Map([[String(at(-9, -2)), at(-9, -3)], [String(at(9, -2)), at(9, -3)]])};
  const [edit] = waterwaysKeepingShore(moved, [{oldSides: [oldSide], newSides: [newSide]}], [brook, sea, land]);
  assert.equal(edit.key, 'brook');
  assert.deepEqual(edit.after.geometry.coordinates[1], at(3, -3));
});

test('a waterway that shares a corner with a shore goes with that corner, wherever along it that is', () => {
  const through = line('through', [[2, 0], [4, 0], [5, 1]]);
  const [from, to] = [at(4, 0), at(3.5, 0.5)];
  const ring = {oldSides: [[at(4, 2), from], [from, at(6, 0)]], newSides: [[at(4, 2), to], [to, at(6, 0)]]};
  const [edit] = waterwaysKeepingShore({moved: new Map([[String(from), to]])}, [ring], [through, lake]);
  assert.deepEqual(edit.after.geometry.coordinates, [at(2, 0), to, at(5, 1)]);
  assert.deepEqual(waterwaysKeepingShore({moved: new Map()}, [], [through, lake]), []);
});

test('only a disconnected end leaves its shore', () => {
  const pond = entry('pond', 'pond', {type: 'Polygon', coordinates: [[at(-2, 0), at(0, 0), at(0, 2), at(-2, 2), at(-2, 0)]]});
  const channel = line('channel', [[0, 1], [4, 1]]);
  const dragged = {...channel.feature.geometry, coordinates: [at(0.5, 0.5), at(3.5, 1.5)]};
  const facts = {origins: [0, 1], freePoints: new Set(['19.250000 42.440100'])};
  const kept = riverEndingOnShores(channel.feature.geometry, dragged, [pond, lake], facts);
  assert.deepEqual(kept.coordinates, [at(0.5, 0.5), at(4, 1.5)]);
});

test('a line that moves along and is touched gets both', () => {
  const brook = line('brook', [[2, 3], [2, 0]]);
  // The joint goes east, and the new point of the river lies on the brook as it is then.
  const coordinates = [at(0, 0), at(2.2, 1.5), at(2.4, 0), at(4, 1)];
  const change = {key: 'river', feature: {...river.feature, geometry: {type: 'LineString', coordinates}}, before: river.feature};
  const edits = waterwayEdits({...change, origins: [0, null, 1, 2]}, [river, brook]);
  assert.equal(edits.length, 1);
  assert.deepEqual(edits[0].after.geometry.coordinates, [at(2, 3), at(2.2, 1.5), at(2.4, 0)]);
});

test('a point taken out of a river leaves no water behind, and a disconnected one moves nobody', () => {
  const brook = line('brook', [[2, 3], [2, 0]]);
  const geometry = {type: 'LineString', coordinates: [at(0, 0), at(4, 1)]};
  const change = {key: 'river', feature: {...river.feature, geometry}, before: river.feature, origins: [0, 2]};
  const [edit] = waterwayEdits(change, [river, brook]);
  assert.deepEqual(edit.after.geometry.coordinates.at(-1), at(0, 0));
  const freed = {...change, extras: {freePoints: ['19.250200 42.440000']}};
  assert.deepEqual(waterwayEdits(freed, [river, brook]), []);
});
