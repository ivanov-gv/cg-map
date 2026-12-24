import test from 'node:test';
import assert from 'node:assert/strict';
import {routeBehaviors, turnIndex, wayPath} from '../src/layers/routes/layer-routes.js';
import {movedStop, newWay, oppositeWay, reversedStops, storedWays} from '../src/layers/routes/line-ways.js';
import {roadsidePosition, stopBehaviors, stopIdText} from '../src/layers/stops/layer-stops.js';
import {RoadNetwork} from '../src/layers/roads/road-paths.js';
import {wrappedRecord} from '../src/source-data/source-records.js';
import {behaviorContextOf, entryOf, lineOf, pointAt, sessionWith, sourceFeature} from './session-support.mjs';

const placesFile = 'places.geojson';
const transitFile = 'transit-routes.json';
const mainStreet = 'local:00000000-0000-4000-8000-000000000001';
const step = 0.001;
const at = (east, north) => [Math.round((19.26 + east * step) * 1e6) / 1e6, Math.round((42.44 + north * step) * 1e6) / 1e6];

let roadCount = 0;
const road = (coordinates, properties = {}) => {
  roadCount += 1;
  return sourceFeature(`way/${roadCount}`, {kind: 'residential', ...properties}, lineOf(...coordinates));
};
const stop = (number, position = [0, 0]) =>
  sourceFeature(`epodgorica:${number}`, {kind: 'place', highway: 'bus_stop', name: `Stop ${number}`}, pointAt(at(...position)));
const stopIds = (...numbers) => numbers.map(number => `epodgorica:${number}`);
const record = (recordKind, entityId, facts) =>
  wrappedRecord(recordKind, {entityId, ...facts, entityVersion: 1, sourceMemberships: []});

// The records of a line whose directions have these stops. The line is relation/<number>.
function lineRecords(number, stopLists, facts = {}) {
  const lineEntityId = `relation/${number}`;
  const directions = stopLists.flatMap((stops, index) => {
    const directionEntityId = `relation/${number}0${index}`;
    return [
      record('direction', directionEntityId, {lineEntityId, headsign: `End ${index + 1}`}),
      record('variant', `relation/${number}1${index}`, {directionEntityId, stops})
    ];
  });
  return [record('line', lineEntityId, {number: String(number), network: 'bus', ...facts}), ...directions];
}
const timesOf = (variantEntityId, offsets) => record('timingProfile', 'epodgorica:trip-1', {variantEntityId, offsets});

const contextWith = featuresByFile => behaviorContextOf(sessionWith(featuresByFile));
const lineEntry = (context, number) => entryOf(context.session, transitFile, `relation/${number}`);
const stopsOf = edits => edits.map(({after}) => after.properties.stops).filter(Boolean);
const newLine = facts => ({...wrappedRecord('line', {entityId: 'local:1', network: 'bus', ...facts})});

test('a stop is put on the side of the road someone clicks', () => {
  const context = contextWith({
    'roads.geojson': [
      sourceFeature(mainStreet, {kind: 'street', name: 'Main street'}),
      road([at(0, 0), at(5, 0)], {streetEntityId: mainStreet}),
      road([at(0, 0.1), at(5, 0.1)], {kind: 'footway'})
    ]
  });
  const north = roadsidePosition(at(2, 0.09), context);
  const south = roadsidePosition(at(2, -0.09), context);
  assert.deepEqual([north.side, south.side], ['north', 'south']);
  assert.equal(north.roadName, 'Main street');
  assert.ok(north.coordinate[1] > 42.44 && south.coordinate[1] < 42.44);
  assert.equal(roadsidePosition(at(2, 5), context), null, 'no road is near');
  const {problem} = stopBehaviors.stop;
  assert.equal(problem({feature: stop(1, [2, 0.05]), before: null}, context), null);
  assert.match(problem({feature: stop(1, [2, 5]), before: null}, context), /on a road/);
  const untouched = stop(1, [2, 5]);
  assert.equal(problem({feature: untouched, before: untouched}, context), null, 'a source stop stands as it is');
});

test('the ID of a stop is the number that the transport import gave it', () => {
  const textOf = (key, entityId) => stopIdText({key, feature: {properties: {entityId}}});
  assert.equal(textOf('3', 'epodgorica:214'), 'ePG 214');
  assert.match(textOf('3', 'node/5'), /^none/);
  assert.match(textOf('local:1', 'local:1'), /^none yet/);
});

// Bug: a line with four ways was copied from the next one, which can be a variant of the same direction.
test('the way back of a line with several is the one between the same ends, on whatever side its stops are', () => {
  const placeOfStop = {north: at(0, 0), northAcross: at(0.1, 0), middle: at(0, 5), south: at(0, 9), southAcross: at(0.1, 9), farSouth: at(0, 20)};
  const positionOf = stop => placeOfStop[stop] ?? null;
  const [down, farDown, up, farUp] = [
    ['north', 'middle', 'south'],
    ['north', 'middle', 'farSouth'],
    ['southAcross', 'middle', 'northAcross'],
    ['farSouth', 'middle', 'northAcross']
  ].map(newWay);
  const ways = [down, farDown, up, farUp];
  assert.deepEqual(ways.map(way => ways.indexOf(oppositeWay(way, ways, positionOf))), [2, 3, 0, 1]);
  assert.equal(oppositeWay(newWay(), ways, positionOf), down, 'a way without stops starts from any');
  assert.equal(oppositeWay(down, [down, newWay()], positionOf), null, 'nothing to copy');
});

// Bug: the list of lines in view would hide a line that has no recorded way, or show one that was changed at its old place.
test('a line runs along its recorded way while its stops are the same, and otherwise from stop to stop', () => {
  const path = [at(0, 0), at(0, 3), at(4, 0)];
  const [line, , variant, ...others] = lineRecords(6, [stopIds(1, 2), stopIds(2, 1)]);
  const recorded = record('variant', variant.properties.entityId, {...variant.properties, path});
  const context = contextWith({
    [placesFile]: [stop(1), stop(2, [4, 0])],
    [transitFile]: [line, record('direction', 'relation/600', {lineEntityId: 'relation/6'}), recorded, ...others]
  });
  const {course} = routeBehaviors.line;
  assert.deepEqual(course(line, context), [path, [at(4, 0), at(0, 0)]]);
  assert.deepEqual(course(newLine({number: '7'}), context), [], 'a new line runs nowhere yet');
});

test('a removed stop leaves its lines, and a line that needs it keeps it', () => {
  const {deletion} = stopBehaviors.stop;
  const context = contextWith({
    [placesFile]: [stop(1), stop(2), stop(3)],
    [transitFile]: lineRecords(6, [stopIds(1, 2, 3), stopIds(3, 2, 1)])
  });
  const {message, edits} = deletion({feature: stop(2)}, context);
  assert.match(message, /Line 6 · to End 1, Line 6 · to End 2/);
  assert.deepEqual(stopsOf(edits), [stopIds(1, 3), stopIds(3, 1)]);

  const shortStops = ['epodgorica:1', {turn: at(1, 1)}, 'epodgorica:2'];
  const shortContext = contextWith({[transitFile]: lineRecords(7, [shortStops])});
  assert.match(deletion({feature: stop(2)}, shortContext).problem, /Line 7 .* fewer than two stops/);
});

test('a stop of a line with imported times stays, because every stop has its time', () => {
  const context = contextWith({
    [transitFile]: [...lineRecords(6, [stopIds(1, 2, 3)]), timesOf('relation/610', [0, 60, 120])]
  });
  assert.match(stopBehaviors.stop.deletion({feature: stop(2)}, context).problem, /Line 6 · to End 1 has imported times for 3 stops/);
  assert.deepEqual(stopBehaviors.stop.deletion({feature: stop(9)}, context), {message: '', edits: []});
});

test('stops are moved in their order, and the other direction starts as the reverse without turns', () => {
  assert.deepEqual(movedStop(['a', 'b', 'c'], 0, 2), ['b', 'c', 'a']);
  assert.deepEqual(reversedStops(['a', {turn: [1, 2]}, 'b']), ['b', 'a']);
});

test('Apply writes the stops of a way to its variant, and where it goes to its direction', () => {
  const context = contextWith({[placesFile]: [stop(1), stop(2), stop(3)], [transitFile]: lineRecords(6, [stopIds(1, 2)])});
  const {companionEdits, problem} = routeBehaviors.line;
  const line = lineEntry(context, 6);
  const [way] = storedWays(line.feature, context);
  const ways = [{...way, stops: stopIds(1, 3, 2)}, newWay(stopIds(2, 1))];
  const change = {...line, before: line.feature, extras: {ways}};
  assert.equal(problem(change, context), null);
  const [direction, variant, newDirection, newVariant] = companionEdits(change, context).map(({after}) => after);
  assert.equal(direction.properties.headsign, 'End 1');
  assert.deepEqual(variant.properties.stops, stopIds(1, 3, 2));
  assert.deepEqual([newDirection.recordKind, newVariant.recordKind], ['direction', 'variant']);
  assert.equal(newDirection.properties.lineEntityId, 'relation/6');
  assert.equal(newDirection.properties.headsign, 'Stop 1', 'by default a bus says where it ends');
  assert.equal(newVariant.properties.directionEntityId, newDirection.properties.entityId);
  assert.deepEqual(companionEdits({...change, extras: {}}, context), [], 'only what was opened is written');
});

test('a way with imported times keeps as many stops as it has', () => {
  const context = contextWith({
    [transitFile]: [...lineRecords(6, [stopIds(1, 2, 3)]), timesOf('relation/610', [0, 60, 120])]
  });
  const line = lineEntry(context, 6);
  const [way] = storedWays(line.feature, context);
  const problemOf = stops => routeBehaviors.line.problem({...line, before: line.feature, extras: {ways: [{...way, stops}]}}, context);
  assert.match(problemOf(stopIds(1, 2)), /direction to End 1 has imported times for 3 stops/);
  assert.equal(problemOf(stopIds(3, 9, 1)), null, 'stops can be reordered and exchanged');
  assert.equal(problemOf(['epodgorica:1', {turn: at(1, 1)}, ...stopIds(2, 3)]), null, 'a turn has no time');
});

test('a line needs a name and stops, and its number is its own where it serves', () => {
  const context = contextWith({[placesFile]: [stop(1), stop(2)], [transitFile]: lineRecords(6, [stopIds(1, 2)])});
  const problemOf = (facts, ...stopLists) =>
    routeBehaviors.line.problem({key: 'local:1', feature: newLine(facts), before: null, extras: {ways: stopLists.map(newWay)}}, context);
  assert.match(problemOf({number: '6'}, stopIds(2, 1)), /already exists/);
  assert.equal(problemOf({number: '6'}, stopIds(8, 9)), null, 'another town has a line 6 too');
  assert.equal(problemOf({number: '7'}, stopIds(1, 2)), null);
  assert.match(problemOf({}, stopIds(1, 2)), /number or a name/);
  assert.match(problemOf({number: '7'}, stopIds(1)), /at least two stops/);
  assert.match(problemOf({number: '7'}), /at least two stops/);
  const line = lineEntry(context, 6);
  assert.equal(routeBehaviors.line.problem({...line, before: line.feature, extras: {}}, context), null);
});

test('a deleted line takes its directions along, unless the import gave it times', () => {
  const {deletion} = routeBehaviors.line;
  const context = contextWith({[transitFile]: lineRecords(6, [stopIds(1, 2), stopIds(2, 1)])});
  const {edits} = deletion(lineEntry(context, 6), context);
  assert.deepEqual(edits.map(({key, after}) => [key, after]), [['1', null], ['3', null], ['2', null], ['4', null]]);
  const timedContext = contextWith({[transitFile]: [...lineRecords(6, [stopIds(1, 2)]), timesOf('relation/610', [0, 60])]});
  assert.match(deletion(lineEntry(timedContext, 6), timedContext).problem, /Line 6 has times/);
});

test('the imported way of a direction is drawn until its stops change', () => {
  const path = [at(0, 0), at(1, 1), at(2, 0)];
  const [line, direction, variant] = lineRecords(6, [stopIds(1, 2)]);
  const recorded = {...variant, properties: {...variant.properties, path}};
  const context = contextWith({
    [placesFile]: [stop(1, [0, 0]), stop(2, [2, 0])],
    [transitFile]: [line, direction, recorded]
  });
  const [way] = storedWays(line, context);
  assert.deepEqual(wayPath(way, context), path);
  assert.deepEqual(wayPath({...way, stops: stopIds(2, 1)}, context), [at(2, 0), at(0, 0)]);
});

test('the way follows the streets, against no one-way street, and is straight where none is known', () => {
  const network = new RoadNetwork([
    road([at(0, 0), at(0, 2), at(2, 2)]),
    road([at(0, 0), at(2, 0), at(2, 2)], {oneway: '-1'}),
    road([at(0, 0), at(2, 2)], {kind: 'footway'})
  ]);
  assert.deepEqual(network.pathBetween(at(0, 0), at(2, 2)), [at(0, 0), at(0, 0), at(0, 2), at(2, 2), at(2, 2)]);
  const back = network.pathBetween(at(2, 2), at(0, 0)).map(String);
  assert.ok(back.includes(String(at(2, 0))) || back.includes(String(at(0, 2))));
  assert.deepEqual(network.pathBetween(at(0, 0), at(50, 50)), [at(0, 0), at(50, 50)]);
});

test('a turn point goes between the stops whose way it bends least', () => {
  const positions = [at(0, 0), at(4, 0), at(4, 4)];
  assert.equal(turnIndex(positions, at(2, 0.1)), 1);
  assert.equal(turnIndex(positions, at(4.1, 2)), 2);
});
