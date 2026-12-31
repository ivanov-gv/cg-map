import test from 'node:test';
import assert from 'node:assert/strict';
import {addressBehaviors, addressLayerBehaviors} from '../src/layers/addresses/layer-addresses.js';
import {buildingBehaviors} from '../src/layers/buildings/layer-buildings.js';
import {placeBehaviors} from '../src/layers/places/layer-places.js';
import {routeBehaviors} from '../src/layers/routes/layer-routes.js';
import {newWay, storedWays} from '../src/layers/routes/line-ways.js';
import {behaviorOf, registerBehaviors} from '../src/layers/shared/layer-behaviors.js';
import {stopBehaviors} from '../src/layers/stops/layer-stops.js';
import {translateGeometry} from '../src/geometry/geometry-editing.js';
import {wrappedRecord} from '../src/source-data/source-records.js';
import {at} from './e2e/fixture-city.mjs';
import {importSession} from './importer.mjs';
import {behaviorContextOf, citySession, entryOf, pointAt} from './session-support.mjs';

for (const behaviors of [buildingBehaviors, addressBehaviors, placeBehaviors, stopBehaviors, routeBehaviors]) {
  registerBehaviors(behaviors);
}
registerBehaviors(addressLayerBehaviors, 'addresses');

const buildingsFile = 'buildings.geojson';
const placesFile = 'places.geojson';
const transitFile = 'transit-routes.json';
const mainStreet = 'local:00000000-0000-4000-8000-000000000001';
const newId = 'local:11111111-2222-4333-8444-555555555555';

// Records what Apply does with an object of the city: the object as its layer prepares it, and all that goes along.
function apply({session}, {filename, key, feature, extras = {}}, host = {}) {
  const context = behaviorContextOf(session, host);
  const behavior = behaviorOf(filename, feature);
  const before = session.workingFeature(filename, key);
  const prepared = behavior.prepared(feature, context, {filename, key});
  const change = {filename, key, feature: prepared, before, extras, origins: []};
  assert.equal(behavior.problem(change, context), null);
  session.recordEdits(filename, [{filename, key, after: prepared}, ...behavior.companionEdits(change, context)]);
}

function remove({session}, {filename, key, feature}, chosenEdits = () => []) {
  const deletion = behaviorOf(filename, feature).deletion({filename, key, feature}, behaviorContextOf(session));
  assert.equal(deletion.problem, undefined);
  session.recordEdits(filename, [{filename, key, after: null}, ...deletion.edits, ...chosenEdits(deletion)]);
}

const cityBuilding = ({session}, number = 1) => entryOf(session, buildingsFile, `way/${number}`);
const reshaped = (entry, geometry) => ({...entry, feature: {...entry.feature, geometry}});
const withProperties = (entry, facts) => ({
  ...entry,
  feature: {...entry.feature, properties: {...entry.feature.properties, ...facts}}
});
const featureIn = (files, filename, entityId) =>
  files.get(filename).features.find(({properties}) => properties.entityId === entityId);

// The city with the wall of building 1 where its entrance is on a slant.
function reshapeToSlantedWall(city) {
  const building = cityBuilding(city);
  const corners = [at(-3, 1), at(-1, 0.63), at(-1, 3), at(-3, 3), at(-3, 1)];
  apply(city, reshaped(building, {type: 'Polygon', coordinates: [corners]}));
}

test('the importer accepts a moved building with everything that belongs to it', async () => {
  const city = citySession();
  const building = cityBuilding(city);
  apply(city, reshaped(building, translateGeometry(building.feature.geometry, 0.0000123, 0.0000321)));
  const {changeset, files} = await importSession(city);
  assert.equal(changeset.operations.length, 4, 'the building, its entrance, its address point and the cafe inside');
  const moved = featureIn(files, buildingsFile, 'way/1');
  assert.notDeepEqual(moved.properties.labelPoint, building.feature.properties.labelPoint);
});

test('the importer accepts an entrance on a slanted wall as a corner of it, and nowhere else', async () => {
  const city = citySession();
  reshapeToSlantedWall(city);
  const {files} = await importSession(city);
  const entrance = featureIn(files, buildingsFile, 'node/10');
  const [outline] = featureIn(files, buildingsFile, 'way/1').geometry.coordinates;
  assert.ok(outline.some(corner => String(corner) === String(entrance.geometry.coordinates)));

  // The same entrance on the same wall without that corner: rounded to 7 decimals it is beside the line.
  const withoutCorner = outline.filter(corner => String(corner) !== String(entrance.geometry.coordinates));
  const {session} = city;
  session.recordEdit(buildingsFile, '0', reshaped(cityBuilding(city), {type: 'Polygon', coordinates: [withoutCorner]}).feature);
  await assert.rejects(importSession(city), /canonical geometry validation failed/);
});

test('the importer accepts a new entrance on a slanted wall and an entrance dragged along it', async () => {
  const city = citySession();
  reshapeToSlantedWall(city);
  const {session} = city;
  const properties = {entityId: newId, kind: 'entrance', entrance: 'main', ref: '2', buildingEntityId: 'way/1'};
  const added = {type: 'Feature', properties, geometry: null};
  const {snappedPoint} = buildingBehaviors.entrance;
  const placedAt = (coordinate, entrance) =>
    pointAt(snappedPoint({lngLat: {toArray: () => coordinate}}, behaviorContextOf(session), entrance));
  apply(city, {filename: buildingsFile, key: newId, feature: {...added, geometry: placedAt(at(-1.37, 0.5), added)}});
  const first = entryOf(session, buildingsFile, 'node/10');
  apply(city, reshaped(first, placedAt(at(-2.41, 0.4), first.feature)));
  const {files} = await importSession(city);
  assert.ok(featureIn(files, buildingsFile, newId));
});

test('the importer accepts a number and a role on a building that had none', async () => {
  const city = citySession();
  const facts = {'addr:streetEntityId': mainStreet, 'addr:housenumber': '16', tourism: 'hotel'};
  apply(city, withProperties(cityBuilding(city, 2), facts));
  const {files} = await importSession(city);
  const {labelPoint, iconPoint} = featureIn(files, buildingsFile, 'way/2').properties;
  assert.ok(labelPoint && iconPoint);
});

test('the importer accepts a symbol moved inside its building, and none beside it', async () => {
  const city = citySession();
  apply(city, withProperties(cityBuilding(city, 3), {iconPoint: at(-1.2, -2.7)}));
  const {changeset, files} = await importSession(city);
  assert.equal(changeset.operations.length, 1);
  assert.deepEqual(featureIn(files, buildingsFile, 'way/3').properties.iconPoint, at(-1.2, -2.7));

  const {session} = city;
  const {key, feature} = withProperties(cityBuilding(city, 3), {iconPoint: at(-0.5, -2)});
  session.recordEdit(buildingsFile, key, feature);
  await assert.rejects(importSession(city), /iconPoint/);
});

test('the importer accepts a deleted building, whether its places move or go too', async () => {
  const moving = citySession();
  const target = cityBuilding(moving, 2);
  const context = behaviorContextOf(moving.session, {pick: async () => target});
  const {edits, options} = buildingBehaviors.building.deletion(cityBuilding(moving), context);
  const movedPlaces = await options[0].resolve();
  moving.session.recordEdits(buildingsFile, [{filename: buildingsFile, key: '0', after: null}, ...edits, ...movedPlaces]);
  const {files} = await importSession(moving);
  assert.equal(featureIn(files, placesFile, 'node/20').properties.buildingEntityId, 'way/2');
  assert.equal(featureIn(files, buildingsFile, 'node/10'), undefined);

  const removing = citySession();
  remove(removing, cityBuilding(removing), deletion => deletion.options[1].edits);
  const {files: filesAfter} = await importSession(removing);
  assert.equal(featureIn(filesAfter, placesFile, 'node/20'), undefined);
});

test('the importer accepts a new place in a building, one moved out of it and an address in another', async () => {
  const city = citySession();
  const {session} = city;
  const added = {type: 'Feature', properties: {entityId: newId, kind: 'place', shop: 'bakery'}, geometry: pointAt(at(2, 2))};
  apply(city, {filename: placesFile, key: newId, feature: added});
  apply(city, reshaped(entryOf(session, placesFile, 'node/20'), pointAt(at(0, 2))));
  const address = withProperties(entryOf(session, buildingsFile, 'node/11'), {buildingEntityId: 'way/2'});
  apply(city, reshaped(address, pointAt(at(2, 2))));
  const {files} = await importSession(city);
  assert.equal(featureIn(files, placesFile, newId).properties.buildingEntityId, 'way/2');
  assert.equal(featureIn(files, placesFile, 'node/20').properties.buildingEntityId, undefined);
});

test('the importer accepts a stop taken out of a line, and a new stop beside the road', async () => {
  const city = citySession();
  const {session} = city;
  const {snappedPoint} = stopBehaviors.stop;
  const event = {lngLat: {toArray: () => at(3, 0.2)}};
  const properties = {entityId: newId, kind: 'place', highway: 'bus_stop', name: 'New stop'};
  const geometry = pointAt(snappedPoint(event, behaviorContextOf(session)));
  apply(city, {filename: placesFile, key: newId, feature: {type: 'Feature', properties, geometry}});
  const line = entryOf(session, transitFile, 'relation/600');
  const ways = storedWays(line.feature, behaviorContextOf(session));
  const [first, ...others] = ways;
  const longer = {...first, stops: [...first.stops, 'epodgorica:3', newId]};
  apply(city, {...line, extras: {ways: [longer, ...others]}});
  remove(city, entryOf(session, placesFile, 'epodgorica:3'));
  const {files} = await importSession(city);
  const {variants} = files.get(transitFile);
  assert.deepEqual(variants[0].stops, ['epodgorica:1', 'epodgorica:2', newId]);
});

test('the importer accepts a new line, and a line deleted with its directions', async () => {
  const city = citySession();
  const feature = wrappedRecord('line', {entityId: newId, number: '9', network: 'bus'});
  const ways = [
    newWay(['epodgorica:1', {turn: at(6, 0)}, 'epodgorica:3']),
    newWay(['epodgorica:3', 'epodgorica:2', 'epodgorica:1'])
  ];
  apply(city, {filename: transitFile, key: newId, feature, extras: {ways}});
  remove(city, entryOf(city.session, transitFile, 'relation/600'));
  const {files} = await importSession(city);
  const {lines, directions, variants} = files.get(transitFile);
  assert.deepEqual(lines.map(({number}) => number), ['9']);
  assert.deepEqual(directions.map(({headsign, lineEntityId}) => [headsign, lineEntityId]), [['East stop', newId], ['West stop', newId]]);
  assert.deepEqual(variants.map(({directionEntityId}) => directionEntityId), directions.map(({entityId}) => entityId));
});
