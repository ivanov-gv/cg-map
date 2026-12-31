import test from 'node:test';
import assert from 'node:assert/strict';
import {streetBehaviors} from '../src/layers/roads/layer-streets.js';
import {likelyTownId, streetNameProblem, townsNear} from '../src/layers/roads/street-records.js';
import {at} from './e2e/fixture-city.mjs';
import {behaviorContextOf, citySession, entryOf, pointAt, sessionWith, sourceFeature} from './session-support.mjs';

const roadsFile = 'roads.geojson';
const mainStreet = 'local:00000000-0000-4000-8000-000000000001';

const town = (entityId, name, [east, north]) =>
  sourceFeature(entityId, {kind: 'settlement', settlementType: 'town', name}, pointAt(at(east, north)));
const street = (entityId, name, settlementEntityId) => sourceFeature(entityId, {kind: 'street', name, settlementEntityId});

test('a street has a name of its own in its town, whatever its case and spaces', () => {
  const context = behaviorContextOf(
    sessionWith({[roadsFile]: [street('way/1', 'Main  Street', 'node/1'), street('way/2', 'Side street', 'node/1')]})
  );
  const problemOf = facts => streetNameProblem(facts, context);
  assert.match(problemOf({name: ' main street ', settlementEntityId: 'node/1'}), /already has a street/);
  assert.equal(problemOf({name: 'Main street', settlementEntityId: 'node/2'}), null, 'another town');
  assert.equal(problemOf({entityId: 'way/1', name: 'Main street', settlementEntityId: 'node/1'}), null, 'itself');
  assert.match(problemOf({name: '  ', settlementEntityId: 'node/1'}), /needs a name/);
});

test('a new street belongs to the town of the street beside it, or else to the nearest town', () => {
  const towns = [town('node/1', 'Near', [1, 0]), town('node/2', 'Far', [50, 0])];
  const alone = behaviorContextOf(sessionWith({'settlements.geojson': towns}));
  assert.deepEqual(townsNear(at(0, 0), alone).map(({name}) => name), ['Near', 'Far']);
  assert.equal(likelyTownId(at(0, 0), alone), 'node/1');
  const line = {type: 'LineString', coordinates: [at(0, 0), at(0, 1)]};
  const named = sourceFeature('way/9', {kind: 'residential', streetEntityId: 'way/1'}, line);
  const roads = [street('way/1', 'Main street', 'node/2'), named];
  const session = sessionWith({'settlements.geojson': towns, [roadsFile]: roads});
  assert.equal(likelyTownId(at(0, 0), behaviorContextOf(session)), 'node/2');
});

// Bug: a street that only the address of a cafe or a lake names was said to be unused, and its deletion could not be imported.
test('an address of any object keeps its street', () => {
  const lonely = street('way/1', 'Lonely street', 'node/1');
  const addressed = {'addr:streetEntityId': 'way/1'};
  const cafe = sourceFeature('node/5', {kind: 'place', amenity: 'cafe', ...addressed}, pointAt(at(1, 2)));
  const pond = sourceFeature('way/6', {kind: 'pond', ...addressed}, pointAt(at(5, 5)));
  const session = sessionWith({[roadsFile]: [lonely], 'places.geojson': [cafe], 'surface.geojson': [pond]});
  const context = behaviorContextOf(session);
  const {deletion, controls} = streetBehaviors.street;
  assert.match(deletion({feature: lonely}, context).problem, /still has 2 addresses/);
  assert.ok(controls({feature: lonely, context}).settlementEntityId, 'its town is chosen from those near the address');
});

test('a street that roads or addresses still name is not deleted', () => {
  const {session} = citySession();
  const context = behaviorContextOf(session);
  const {deletion} = streetBehaviors.street;
  const main = entryOf(session, roadsFile, mainStreet);
  assert.match(deletion(main, context).problem, /still has 1 road and 2 addresses/);
  for (const {key} of context.entriesOf(roadsFile).filter(({feature}) => feature.properties.streetEntityId === mainStreet)) {
    session.recordEdit(roadsFile, key, null);
  }
  assert.match(deletion(main, context).problem, /still has 2 addresses/);
  const unused = {filename: roadsFile, key: 'x', feature: street('way/77', 'Unused', 'node/80')};
  assert.equal(deletion(unused, context).problem, undefined);
});
