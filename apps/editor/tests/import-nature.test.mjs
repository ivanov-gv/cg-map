// What the water, green, relief and settlement layers record is accepted by the importer. Every test edits the fixture
// city as the inspector does and runs the changes through the pinned importer, which refuses any gap or overlap.
import test from 'node:test';
import assert from 'node:assert/strict';
import {greenBehaviors} from '../src/layers/green/layer-green.js';
import {reliefBehaviors} from '../src/layers/relief/layer-relief.js';
import {settlementBehaviors} from '../src/layers/settlements/layer-settlements.js';
import {behaviorOf, registerBehaviors} from '../src/layers/shared/layer-behaviors.js';
import {operationProblem} from '../src/layers/shared/layer-rules.js';
import {waterBehaviors} from '../src/layers/water/layer-water.js';
import {insertVertex, moveVertex, removeVertex, vertexHandles, withHole, withoutHole} from '../src/geometry/geometry-editing.js';
import {at, stepsOf} from './e2e/fixture-city.mjs';
import {importSession} from './importer.mjs';
import {pinnedRules} from './pinned-rules.mjs';
import {behaviorContextOf, citySession, entryOf} from './session-support.mjs';

for (const behaviors of [waterBehaviors, greenBehaviors, reliefBehaviors, settlementBehaviors]) registerBehaviors(behaviors);

const surfaceFile = 'surface.geojson';
const administrativeFile = 'administrative.geojson';
const greenFile = 'green-areas.geojson';
const reliefFile = 'relief.geojson';
const rimsFile = 'canyon-rims.geojson';
const settlementsFile = 'settlements.geojson';

const localId = number => `local:00000000-0000-4000-8000-0000000009${String(number).padStart(2, '0')}`;
const areaAt = (...corners) => ({type: 'Polygon', coordinates: [[...corners, corners[0]].map(([east, north]) => at(east, north))]});
const lineAt = (...points) => ({type: 'LineString', coordinates: points.map(([east, north]) => at(east, north))});
const pointAt = (east, north) => ({type: 'Point', coordinates: at(east, north)});
const cornersAt = geometry => geometry.coordinates.flat(geometry.type === 'MultiPolygon' ? 2 : 1).map(corner => stepsOf(corner).join());

// The handle of the corner at these steps, as the inspector has it when that corner is dragged.
function handleAt(geometry, east, north) {
  return vertexHandles(geometry).find(({coordinate}) => String(stepsOf(coordinate)) === String([east, north]));
}
const withCornerMoved = (geometry, from, to) => moveVertex(geometry, handleAt(geometry, ...from), at(...to));

// The city with the steps of Apply: prepared, judged, and recorded with everything that goes along.
function editedCity() {
  const city = citySession();
  const {session} = city;
  const context = behaviorContextOf(session);

  function apply(filename, key, feature) {
    const before = session.workingFeature(filename, key);
    const behavior = behaviorOf(filename, feature);
    const edit = {filename, key, isNew: before === null, context, extras: {}, origins: null};
    const prepared = behavior.prepared(feature, context, {...edit, feature});
    const change = {filename, key, feature: prepared, before, extras: {}, origins: null};
    const problem = behavior.problem(change, context);
    if (problem) return problem;
    const edits = [{filename, key, after: prepared}, ...behavior.companionEdits(change, context)];
    const ruleProblems = edits.filter(({after}) => after).map(({filename: editedFile, key: editedKey, after}) => {
      const base = session.baseFeature(editedFile, editedKey);
      const operation = base ? 'modify' : 'add';
      return operationProblem({filename: editedFile, operation, reference: {localId: editedKey}, before: base, after}, pinnedRules);
    });
    const ruleProblem = ruleProblems.find(Boolean);
    if (ruleProblem) return ruleProblem;
    session.recordEdits(filename, edits);
    return null;
  }

  return {
    city,
    session,
    context,
    entry: (filename, entityId) => entryOf(session, filename, entityId),
    // Changes one object and gives why that is refused, or null.
    change(filename, entityId, changed) {
      const {key, feature} = entryOf(session, filename, entityId);
      return apply(filename, key, {...feature, ...changed(feature)});
    },
    add(filename, number, properties, geometry) {
      const key = localId(number);
      return apply(filename, key, {type: 'Feature', properties: {...properties, entityId: key}, geometry});
    },
    remove(filename, entityId) {
      const entry = entryOf(session, filename, entityId);
      const {problem, edits} = behaviorOf(filename, entry.feature).deletion(entry, context);
      if (problem) return problem;
      session.recordEdits(filename, [{filename, key: entry.key, after: null}, ...edits]);
      return null;
    }
  };
}

const reshaped = change => ({geometry}) => ({geometry: change(geometry)});
const importedCorners = (files, filename, entityId) =>
  cornersAt(files.get(filename).features.find(({properties}) => properties.entityId === entityId).geometry);

test('a moved lake shore moves the hole of the land, and the creek still ends on it', async () => {
  const {city, change} = editedCity();
  assert.equal(change(surfaceFile, 'way/60', reshaped(geometry => withCornerMoved(geometry, [-6, 5], [-5, 6]))), null);
  const {files} = await importSession(city);
  for (const entityId of ['way/60', 'derived:land']) {
    const corners = importedCorners(files, surfaceFile, entityId);
    assert.ok(corners.includes('-5,6') && !corners.includes('-6,5'), entityId);
  }
  const creek = files.get(surfaceFile).features.find(({properties}) => properties.entityId === 'way/61');
  assert.notDeepEqual(stepsOf(creek.geometry.coordinates.at(-1)), [-7.5, 5]);
});

test('points added to a shore and taken out of it are those of the land too', async () => {
  const {city, change} = editedCity();
  const withPoint = geometry => {
    const added = insertVertex(geometry, handleAt(geometry, -9, 2));
    return withCornerMoved(added, [-7.5, 2], [-7.5, 1]);
  };
  assert.equal(change(surfaceFile, 'way/60', reshaped(withPoint)), null);
  assert.equal(change(surfaceFile, 'way/60', reshaped(geometry => removeVertex(geometry, handleAt(geometry, -9, 2)))), null);
  const {files} = await importSession(city);
  const corners = importedCorners(files, surfaceFile, 'derived:land');
  assert.ok(corners.includes('-7.5,1') && !corners.includes('-9,2'));
});

test('a new pond cuts its hole out of the land, and one across the lake takes only land', async () => {
  const {city, add} = editedCity();
  assert.equal(add(surfaceFile, 1, {kind: 'pond', name: 'New pond'}, areaAt([20, 20], [23, 20], [23, 23], [20, 23])), null);
  assert.equal(add(surfaceFile, 2, {kind: 'river'}, areaAt([-7, 3], [-2, 3.5], [-2, 4.5], [-7, 4])), null);
  const {changeset, files} = await importSession(city);
  assert.deepEqual(changeset.operations.map(({operation}) => operation).sort(), ['add', 'add', 'modify', 'modify']);
  const corners = importedCorners(files, surfaceFile, 'derived:land');
  assert.ok(corners.includes('20,20') && corners.includes('-2,3.5'));
});

test('a pond beside the lake shares its shore', async () => {
  const {city, add, change} = editedCity();
  assert.equal(add(surfaceFile, 1, {kind: 'pond'}, areaAt([-6, 2], [-4, 2], [-4, 5], [-6, 5])), null);
  assert.equal(change(surfaceFile, 'way/60', reshaped(geometry => withCornerMoved(geometry, [-6, 5], [-5.5, 5.5]))), null);
  const {files} = await importSession(city);
  assert.ok(importedCorners(files, surfaceFile, localId(1)).includes('-5.5,5.5'));
});

test('a deleted lake gives its ground to the land, with its island', async () => {
  const {city, change, remove} = editedCity();
  const island = [[-8, 3], [-7, 3], [-7, 4]].map(([east, north]) => at(east, north));
  assert.equal(change(surfaceFile, 'way/60', reshaped(geometry => withHole(geometry, island))), null);
  assert.equal(remove(surfaceFile, 'way/60'), null);
  const {files} = await importSession(city);
  const land = files.get(surfaceFile).features.find(({properties}) => properties.entityId === 'derived:land');
  assert.equal(land.geometry.coordinates.flat(land.geometry.type === 'MultiPolygon' ? 1 : 0).length, 1);
});

test('an island cut into a lake is land, and a removed one is water again', async () => {
  const {city, change, session} = editedCity();
  const island = [[-8, 3], [-7, 3], [-7, 4]].map(([east, north]) => at(east, north));
  assert.equal(change(surfaceFile, 'way/60', reshaped(geometry => withHole(geometry, island))), null);
  const {files} = await importSession(city);
  const land = files.get(surfaceFile).features.find(({properties}) => properties.entityId === 'derived:land');
  assert.equal(land.geometry.type, 'MultiPolygon');
  assert.equal(land.geometry.coordinates.length, 2);

  assert.equal(change(surfaceFile, 'way/60', reshaped(geometry => withoutHole(geometry, 1))), null);
  assert.equal(entryOf(session, surfaceFile, 'derived:land').feature.geometry.coordinates.flat(3).length, 2 * (6 + 5));
});

test('a point of the coast moves the sea, the land, the municipality and the country', async () => {
  const {city, change} = editedCity();
  assert.equal(change(surfaceFile, 'derived:ocean', reshaped(geometry => withCornerMoved(geometry, [-600, 0], [-590, 10]))), null);
  const {files} = await importSession(city);
  const outlines = [
    [surfaceFile, 'derived:ocean'],
    [surfaceFile, 'derived:land'],
    [administrativeFile, 'relation/90'],
    [administrativeFile, 'relation/1']
  ];
  for (const [filename, entityId] of outlines) {
    const corners = importedCorners(files, filename, entityId);
    assert.ok(corners.includes('-590,10') && !corners.includes('-600,0'), entityId);
  }
});

test('a border between two municipalities moves for both, and their labels stay inside', async () => {
  const {city, change} = editedCity();
  const moved = geometry => withCornerMoved(geometry, [0, 0], [-400, 0]);
  assert.equal(change(administrativeFile, 'relation/91', reshaped(moved)), null);
  const {files} = await importSession(city);
  for (const entityId of ['relation/90', 'relation/91']) {
    assert.ok(importedCorners(files, administrativeFile, entityId).includes('-400,0'), entityId);
  }
});

test('a drawn creek joins the shore it ends on, and a removed river is named by nothing', async () => {
  const {city, add, change, remove, session} = editedCity();
  assert.equal(add(surfaceFile, 1, {kind: 'river', name: 'New river'}, lineAt([-20, 3], [-9, 3])), null);
  assert.equal(add(surfaceFile, 2, {kind: 'river', riverEntityId: localId(1)}, areaAt([-20, -4], [-14, -4], [-14, -1])), null);
  assert.equal(change(surfaceFile, 'way/60', reshaped(geometry => withCornerMoved(geometry, [-9, 5], [-10, 5]))), null);
  await importSession(city);
  const [, mouth] = entryOf(session, surfaceFile, localId(1)).feature.geometry.coordinates;
  assert.ok(stepsOf(mouth)[0] < -9, 'the river still ends on the shore that moved');

  assert.equal(remove(surfaceFile, localId(1)), null);
  assert.equal(entryOf(session, surfaceFile, localId(2)).feature.properties.riverEntityId, undefined);
  await importSession(city);
});

test('a contour changes its shape and height, and a new one runs with the higher ground on its left', async () => {
  const {city, add, change, remove, session} = editedCity();
  const moved = geometry => {
    const coordinates = geometry.coordinates.map(point => (String(stepsOf(point)) === '10,0' ? at(9, -1) : point));
    return {...geometry, coordinates};
  };
  assert.equal(change(reliefFile, 'derived:contour-40', reshaped(moved)), null);
  assert.equal(remove(reliefFile, 'derived:contour-60'), null);
  assert.equal(change(reliefFile, 'derived:contour-80', ({properties}) => ({properties: {...properties, elevation: 60}})), null);
  const clockwise = lineAt([14.5, 4.5], [14.5, 5.5], [15.5, 5.5], [15.5, 4.5], [14.5, 4.5]);
  assert.equal(add(reliefFile, 1, {kind: 'contour', elevation: 80}, clockwise), null);
  const hollow = lineAt([30, 0], [40, 0], [40, 10], [30, 10], [30, 0]);
  assert.equal(add(reliefFile, 2, {kind: 'contour', elevation: 40}, hollow), null);
  assert.equal(add(reliefFile, 3, {kind: 'contour', elevation: 20}, lineAt([32, 2], [38, 2], [38, 8], [32, 2])), null);
  await importSession(city);
  const turned = entryOf(session, reliefFile, localId(2)).feature.geometry.coordinates;
  assert.deepEqual(turned, hollow.coordinates.toReversed(), 'lower ground inside turns the line around it');
});

test('a summit moves, changes its height and is added', async () => {
  const {city, add, change} = editedCity();
  const raised = ({properties}) => ({properties: {...properties, ele: 95, name: 'New name'}, geometry: pointAt(15.2, 5.2)});
  assert.equal(change(reliefFile, 'node/70', raised), null);
  assert.equal(add(reliefFile, 1, {kind: 'summit', name: 'Small hill', ele: 55}, pointAt(11, 1)), null);
  const {files} = await importSession(city);
  assert.equal(files.get(reliefFile).features.find(({properties}) => properties.entityId === 'node/70').properties.ele, 95);
});

test('a canyon edge changes its shape, its facts and its river', async () => {
  const {city, change, remove} = editedCity();
  const changed = ({properties}) => ({
    properties: {...properties, height: 14, width: 20, name: 'Edge', riverEntityId: 'way/61'},
    geometry: lineAt([-9.5, 9], [-8, 9.5], [-7, 9])
  });
  assert.equal(change(rimsFile, 'derived:rim-1', changed), null);
  const {files} = await importSession(city);
  assert.equal(files.get(rimsFile).features[0].properties.riverEntityId, 'way/61');
  assert.equal(remove(surfaceFile, 'way/61'), null);
  const withoutRiver = await importSession(city);
  assert.equal(withoutRiver.files.get(rimsFile).features[0].properties.riverEntityId, undefined);
});

test('a town moves within its area, a new one gets an area, and both go together', async () => {
  const {city, add, change, remove} = editedCity();
  assert.equal(change(settlementsFile, 'node/80', () => ({geometry: pointAt(-4, 7)})), null);
  assert.equal(change(settlementsFile, 'way/81', reshaped(geometry => withCornerMoved(geometry, [-5, 6], [-6, 5.5]))), null);
  assert.equal(add(settlementsFile, 1, {kind: 'settlement', name: 'Village', place: 'village'}, pointAt(50, 50)), null);
  const area = areaAt([48, 48], [52, 48], [52, 52], [48, 52]);
  assert.equal(add(settlementsFile, 2, {kind: 'settlement-area', settlementEntityId: localId(1)}, area), null);
  await importSession(city);
  assert.equal(remove(settlementsFile, 'node/80'), null);
  const {files} = await importSession(city);
  const names = files.get(settlementsFile).features.map(({properties}) => properties.name ?? properties.settlementEntityId);
  assert.deepEqual(names, ['Village', localId(1)]);
});

test('a green area is drawn, named and cut, and its shade stays inside', async () => {
  const {city, add, change, session} = editedCity();
  assert.equal(add(greenFile, 1, {kind: 'woods', name: 'New woods'}, areaAt([30, 30], [40, 30], [40, 40], [30, 40])), null);
  const shade = {type: 'MultiPolygon', coordinates: [areaAt([30, 30], [40, 30], [40, 40]).coordinates]};
  assert.equal(add(greenFile, 2, {kind: 'shade', greenAreaEntityId: localId(1)}, shade), null);
  await importSession(city);

  assert.equal(change(greenFile, localId(1), reshaped(geometry => withCornerMoved(geometry, [40, 30], [38, 32]))), null);
  const hole = [[36, 34], [37, 34], [37, 35]].map(([east, north]) => at(east, north));
  assert.equal(change(greenFile, localId(1), reshaped(geometry => withHole(geometry, hole))), null);
  await importSession(city);
  const {coordinates} = entryOf(session, greenFile, localId(2)).feature.geometry;
  assert.equal(coordinates[0].length, 2, 'the hole is in the shade too');
});

// Bug: each of these passed every check here, and the importer then refused the whole file.
test('a line of water stays on the map, and one piece of a river stays a river while others belong to it', async () => {
  const {city, add, change, remove, session} = editedCity();
  assert.match(add(surfaceFile, 1, {kind: 'stream'}, lineAt([590, 0], [610, 0])), /edges of the map/);
  assert.match(change(surfaceFile, 'way/61', () => ({geometry: lineAt([-9, 900], [-7.5, 5])})), /edges of the map/);

  const {key, feature} = entryOf(session, surfaceFile, 'way/61');
  const pieceKey = localId(2);
  const piece = {...feature, properties: {...feature.properties, entityPart: 2}, geometry: lineAt([-12, 9], [-9, 8])};
  session.recordEdits(surfaceFile, [{filename: surfaceFile, key: pieceKey, after: piece}]);
  assert.equal(add(surfaceFile, 3, {kind: 'river', riverEntityId: 'way/61'}, areaAt([20, 20], [23, 20], [23, 23])), null);
  const asDitch = ({properties}) => ({properties: {...properties, kind: 'ditch'}});
  assert.match(change(surfaceFile, 'way/61', asDitch), /one of several pieces/);

  session.recordEdits(surfaceFile, [{filename: surfaceFile, key: pieceKey, after: null}]);
  assert.equal(change(surfaceFile, 'way/61', asDitch), null);
  assert.equal(entryOf(session, surfaceFile, localId(3)).feature.properties.riverEntityId, undefined);
  assert.equal(session.workingFeature(surfaceFile, key).properties.kind, 'ditch');
  await importSession(city);
  assert.equal(remove(surfaceFile, localId(3)), null);
});

test('water that lies over other water becomes no canal, and water on its own does', async () => {
  const {city, add, change} = editedCity();
  const withKind = kind => ({properties}) => ({properties: {...properties, kind}});
  assert.equal(add(surfaceFile, 1, {kind: 'river'}, areaAt([-7, 3], [-2, 3.5], [-2, 4.5], [-7, 4])), null);
  assert.match(change(surfaceFile, localId(1), withKind('canal')), /lies over Town lake/);
  assert.equal(change(surfaceFile, localId(1), withKind('pond')), null);
  assert.equal(add(surfaceFile, 2, {kind: 'river'}, areaAt([20, 20], [23, 20], [23, 23], [20, 23])), null);
  assert.equal(change(surfaceFile, localId(2), withKind('canal')), null);
  await importSession(city);
});

test('what the importer would refuse is refused by name', () => {
  const {add, change, remove} = editedCity();
  const moved = (from, to) => reshaped(geometry => withCornerMoved(geometry, from, to));
  assert.match(change(surfaceFile, 'way/60', moved([-6, 5], [-12, 3])), /cross itself/);
  assert.match(change(surfaceFile, 'derived:ocean', moved([-900, 600], [-890, 600])), /edge of the map/);
  assert.match(change(administrativeFile, 'relation/91', moved([0, 0], [-700, 0])), /run into|cross/);
  assert.match(change(administrativeFile, 'relation/91', reshaped(geometry => removeVertex(geometry, handleAt(geometry, 0, 600)))), /corner|edge/);
  assert.match(remove(surfaceFile, 'derived:ocean'), /cannot be deleted/);
  assert.match(add(surfaceFile, 1, {kind: 'canal'}, areaAt([-10, 3], [-7, 3], [-7, 4], [-10, 4])), /over Town lake/);
  assert.match(add(surfaceFile, 1, {kind: 'pond'}, areaAt([590, 0], [610, 0], [610, 10])), /edges of the map/);
  assert.match(change(settlementsFile, 'node/80', () => ({geometry: pointAt(20, 20)})), /inside its area/);
  assert.match(add(settlementsFile, 1, {kind: 'settlement-area', settlementEntityId: 'node/80'}, areaAt([-4, 7], [-2, 7], [-3, 9])), /area already/);
});
