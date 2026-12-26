import test from 'node:test';
import assert from 'node:assert/strict';
import {at, stepsOf} from '../../../tests/e2e/fixture-city.mjs';
import {behaviorContextOf, citySession, entryOf, sessionWith, sourceFeature} from '../../../tests/session-support.mjs';
import {waterBehaviors} from './layer-water.js';
import {nearbyRivers} from './river-links.js';

const surfaceFile = 'surface.geojson';
const administrativeFile = 'administrative.geojson';

const areaAt = (...corners) => ({type: 'Polygon', coordinates: [[...corners, corners[0]].map(([east, north]) => at(east, north))]});
const changeOf = (entry, geometry) => ({...entry, feature: {...entry.feature, geometry}, before: entry.feature, extras: {}});
const cornersIn = geometry => geometry.coordinates.flat(geometry.type === 'MultiPolygon' ? 2 : 1).map(corner => stepsOf(corner).join());
const withCorner = (geometry, from, to) => ({
  ...geometry,
  coordinates: geometry.coordinates.map(ring => ring.map(corner => (String(stepsOf(corner)) === String(from) ? at(...to) : corner)))
});

test('the land, the country and the municipality all follow a moved coast of the sea, and nothing else does', () => {
  const {session} = citySession();
  const context = behaviorContextOf(session);
  const sea = entryOf(session, surfaceFile, 'derived:ocean');
  const edits = waterBehaviors.sea.companionEdits(changeOf(sea, withCorner(sea.feature.geometry, [-600, 0], [-590, 10])), context);
  const changed = edits.map(({filename, after}) => `${filename} ${after.properties.entityId}`).sort();
  assert.deepEqual(changed, [
    `${administrativeFile} relation/1`,
    `${administrativeFile} relation/90`,
    `${surfaceFile} derived:land`
  ]);
  for (const {after} of edits) {
    const corners = cornersIn(after.geometry);
    assert.ok(corners.includes('-590,10') && !corners.includes('-600,0'), `${after.properties.entityId} keeps the old point`);
  }
});

test('an edit of the facts alone changes no other shape', () => {
  const {session} = citySession();
  const context = behaviorContextOf(session);
  const lake = entryOf(session, surfaceFile, 'way/60');
  const renamed = {...changeOf(lake, structuredClone(lake.feature.geometry)), extras: {}};
  assert.equal(waterBehaviors.waterArea.problem(renamed, context), null);
  assert.deepEqual(waterBehaviors.waterArea.companionEdits(renamed, context), []);
});

test('named standing water has a place for its name inside it, and water without a name has none', () => {
  const {session} = citySession();
  const context = behaviorContextOf(session);
  const {filename, key, feature} = entryOf(session, surfaceFile, 'way/60');
  const prepare = properties => waterBehaviors.waterArea.prepared({...feature, properties}, context, {filename, key}).properties;
  const {labelPoint} = prepare({...feature.properties});
  const [east, north] = stepsOf(labelPoint);
  assert.ok(east > -9 && east < -6 && north > 2 && north < 5);
  assert.equal(prepare({...feature.properties, name: undefined, labelPoint}).labelPoint, undefined);
  assert.equal(prepare({...feature.properties, kind: 'river'}).labelPoint, undefined, 'a river has its name along its line');
});

test('a corner put on the side of another water area becomes a corner of that one and of the land', () => {
  const {session} = citySession();
  const context = behaviorContextOf(session);
  const key = 'local:00000000-0000-4000-8000-000000000901';
  const pond = {type: 'Feature', properties: {kind: 'pond', entityId: key}, geometry: areaAt([-4, 2], [-2, 2], [-2, 5])};
  const {geometry} = waterBehaviors.waterArea.prepared(pond, context, {filename: surfaceFile, key});
  const added = {filename: surfaceFile, key, feature: {...pond, geometry}, before: null, extras: {}};
  session.recordEdits(surfaceFile, [{filename: surfaceFile, key, after: added.feature}, ...waterBehaviors.waterArea.companionEdits(added, context)]);

  const entry = entryOf(session, surfaceFile, key);
  const change = changeOf(entry, withCorner(geometry, [-4, 2], [-6, 3]));
  assert.equal(waterBehaviors.waterArea.problem(change, context), null);
  const edits = waterBehaviors.waterArea.companionEdits(change, context);
  assert.deepEqual(edits.map(({after}) => after.properties.entityId).sort(), ['derived:land', 'way/60']);
  for (const {after} of edits) assert.ok(cornersIn(after.geometry).includes('-6,3'), after.properties.entityId);
});

test('a new canal may not even lie over the corner of a lake, and a new pond may', () => {
  const {session} = citySession();
  const context = behaviorContextOf(session);
  const key = 'local:00000000-0000-4000-8000-000000000902';
  const problemOf = kind => {
    const feature = {type: 'Feature', properties: {kind, entityId: key}, geometry: areaAt([-7, 6], [-6.5, 4.5], [-5, 4.5], [-5, 6])};
    return waterBehaviors.waterArea.problem({filename: surfaceFile, key, feature, before: null, extras: {}}, context);
  };
  assert.match(problemOf('canal'), /over Town lake/);
  assert.equal(problemOf('pond'), null);
});

test('a neighbour whose corners are elsewhere is named instead of left with a gap', () => {
  const lake = sourceFeature('way/1', {kind: 'lake', name: 'Lake'}, areaAt([2, 2], [5, 2], [5, 5], [2, 5]));
  const island = sourceFeature('way/2', {kind: 'lake', name: 'Pool'}, areaAt([6, 2], [8, 2], [8, 5]));
  const ground = {
    type: 'Polygon',
    coordinates: [areaAt([0, 0], [10, 0], [10, 10], [0, 10]), lake.geometry, island.geometry].map(({coordinates}) => coordinates[0])
  };
  const session = sessionWith({[surfaceFile]: [lake, island, sourceFeature('derived:land', {kind: 'land'}, ground)]});
  const entry = entryOf(session, surfaceFile, 'way/1');
  const change = changeOf(entry, withCorner(lake.geometry, [5, 2], [7.5, 2.5]));
  assert.match(waterBehaviors.waterArea.problem(change, behaviorContextOf(session)), /run into Pool here/);
  assert.deepEqual(waterBehaviors.waterArea.companionEdits(change, behaviorContextOf(session)), []);
});

// Bug: outlines that the source has a hair apart were taken for water that lies over other water.
test('water beside other water becomes a canal, though the source has its shore a digit off', () => {
  const pool = sourceFeature('way/1', {kind: 'river', name: 'Pool'}, areaAt([2, 2], [5, 2], [5, 5], [2, 5]));
  const beside = areaAt([5, 2], [8, 2], [8, 5], [5, 5]);
  const apart = {...beside, coordinates: beside.coordinates.map(ring => ring.map(([east, north]) => [east + 1e-7, north - 1e-7]))};
  const problemBeside = geometry => {
    const lake = sourceFeature('way/2', {kind: 'lake', name: 'Lake'}, geometry);
    const session = sessionWith({[surfaceFile]: [pool, lake]});
    const entry = entryOf(session, surfaceFile, 'way/1');
    const asCanal = {...entry.feature, properties: {...entry.feature.properties, kind: 'canal'}};
    return waterBehaviors.waterArea.problem({...entry, feature: asCanal, before: entry.feature, extras: {}}, behaviorContextOf(session));
  };
  assert.equal(problemBeside(apart), null);
  assert.match(problemBeside(areaAt([4, 2], [8, 2], [8, 5], [4, 5])), /lies over Lake/);
});

// Bug: a river of which one piece had become a ditch was still offered, and the importer refused what belonged to it.
test('a river with a ditch among its pieces is not offered to belong to', () => {
  const lineAt = (...points) => ({type: 'LineString', coordinates: points.map(([east, north]) => at(east, north))});
  const river = sourceFeature('way/1', {kind: 'river', name: 'River'}, lineAt([0, 0], [1, 0]));
  const piece = (entityPart, kind) => sourceFeature('way/2', {kind, name: 'Brook', entityPart}, lineAt([entityPart, 1], [entityPart, 2]));
  const namesWith = kind => {
    const session = sessionWith({[surfaceFile]: [river, piece(1, 'stream'), piece(2, kind)]});
    const shape = sourceFeature('way/9', {kind: 'river'}, areaAt([0, 0], [1, 0], [1, 1]));
    return nearbyRivers(shape, behaviorContextOf(session)).map(({name}) => name);
  };
  assert.deepEqual(namesWith('stream'), ['Brook', 'River']);
  assert.deepEqual(namesWith('ditch'), ['River']);
});
