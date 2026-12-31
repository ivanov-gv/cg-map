import test from 'node:test';
import assert from 'node:assert/strict';
import {addressBehaviors, addressLayerBehaviors, buildingsWithoutNumber, nearestGap} from '../src/layers/addresses/layer-addresses.js';
import {addressText, matchingStreets, streetsNear} from '../src/layers/addresses/street-choices.js';
import {isOnArea} from '../src/layers/buildings/moved-shapes.js';
import {buildingAt, placeBehaviors} from '../src/layers/places/layer-places.js';
import {areaOf, behaviorContextOf, entryOf, lineOf, pointAt, sessionWith, sourceFeature} from './session-support.mjs';

const buildingsFile = 'buildings.geojson';
const mainStreet = 'local:00000000-0000-4000-8000-000000000001';
const farStreet = 'local:00000000-0000-4000-8000-000000000003';

const square = (west, size = 0.001) =>
  areaOf([west, 42.44], [west + size, 42.44], [west + size, 42.44 + size], [west, 42.44 + size]);
const building = (entityId, west, properties = {}, size = 0.001) =>
  sourceFeature(entityId, {kind: 'building', building: 'yes', ...properties}, square(west, size));
const addressPoint = (properties, coordinates = [19.2505, 42.4405]) =>
  sourceFeature('node/1', {kind: 'address', ...properties}, pointAt(coordinates));
const street = (entityId, name) => sourceFeature(entityId, {kind: 'street', name});
let roadCount = 0;
const road = (streetEntityId, latitude) => {
  roadCount += 1;
  const link = streetEntityId ? {streetEntityId} : {};
  return sourceFeature(`way/90${roadCount}`, {kind: 'residential', ...link}, lineOf([19.24, latitude], [19.26, latitude]));
};

const contextWith = (featuresByFile, host = {}) => behaviorContextOf(sessionWith(featuresByFile), host);

// Presses a button of an address inspector, which renders into anything that takes children.
async function pressExtra(renderExtras, label, edit) {
  const buttons = [];
  globalThis.document = {
    createElement: () => {
      const element = {append() {}};
      buttons.push(element);
      return element;
    }
  };
  renderExtras({append() {}}, edit);
  delete globalThis.document;
  await buttons.find(({textContent}) => textContent === label).onclick();
}

// An open edit of an entry, with what is typed in its form, that remembers what a button did with it.
function openEdit(entry, typedFeature, context, recorded) {
  const edit = {
    ...entry,
    context,
    isOpen: () => true,
    typedFeature: () => typedFeature,
    latest: () => edit,
    showProblem: message => (recorded.problem = message),
    replaceWith: edits => (recorded.edits = edits),
    setFeature: feature => (recorded.feature = feature)
  };
  return edit;
}

test('the Addresses form has exactly the house number and the street', () => {
  const fieldsOf = sections => sections.flatMap(({fields}) => fields);
  assert.deepEqual(fieldsOf(addressBehaviors.address.sections()), ['addr:housenumber', 'addr:streetEntityId']);
  assert.deepEqual(fieldsOf(addressLayerBehaviors.entrance.sections()), ['addr:housenumber', 'addr:streetEntityId']);
  const context = contextWith({[buildingsFile]: [building('way/1', 19.25)]});
  const edit = {...entryOf(context.session, buildingsFile, 'way/1'), context};
  const buildingFields = fieldsOf(addressLayerBehaviors.building.sections(edit.feature, edit));
  assert.deepEqual(buildingFields, ['addr:housenumber', 'addr:streetEntityId', 'nohousenumber']);
});

test('an address moves with what is typed, and never to a building that has one', async () => {
  const {renderExtras} = addressLayerBehaviors.building;
  const session = sessionWith({
    [buildingsFile]: [
      building('way/1', 19.25, {'addr:housenumber': '14', name: 'Hall'}),
      building('way/2', 19.26, {'addr:housenumber': '20'}),
      building('way/3', 19.27, {nohousenumber: 'yes'})
    ]
  });
  const entry = entryOf(session, buildingsFile, 'way/1');
  const typed = building('way/1', 19.25, {'addr:housenumber': '16', name: 'Hall'});
  const recorded = {};
  const editPicking = entityId => {
    const pick = async () => entryOf(session, buildingsFile, entityId);
    return openEdit(entry, typed, behaviorContextOf(session, {pick}), recorded);
  };
  await pressExtra(renderExtras, 'Change building', editPicking('way/2'));
  assert.match(recorded.problem, /already has an address/);
  assert.equal(recorded.edits, undefined);

  await pressExtra(renderExtras, 'Change building', editPicking('way/3'));
  const [left, reached] = recorded.edits;
  assert.deepEqual([left.key, reached.key], ['0', '2']);
  assert.equal(left.after.properties['addr:housenumber'], undefined);
  assert.equal(left.after.properties.name, 'Hall');
  assert.equal(reached.after.properties['addr:housenumber'], '16');
  assert.equal(reached.after.properties.nohousenumber, undefined);
  assert.ok(isOnArea(reached.after.properties.labelPoint, reached.after.geometry), 'the map shows a number at its label point');
});

test('an address point goes to another building with what is typed, and stands inside it', async () => {
  const session = sessionWith({
    [buildingsFile]: [
      building('way/1', 19.25),
      building('way/2', 19.26),
      addressPoint({'addr:housenumber': '14b', buildingEntityId: 'way/1'})
    ]
  });
  const context = behaviorContextOf(session, {pick: async () => entryOf(session, buildingsFile, 'way/2')});
  const typed = addressPoint({'addr:housenumber': '14c', buildingEntityId: 'way/1'});
  const recorded = {};
  const edit = openEdit(entryOf(session, buildingsFile, 'node/1'), typed, context, recorded);
  await pressExtra(addressBehaviors.address.renderExtras, 'Change building', edit);
  assert.equal(recorded.feature.properties.buildingEntityId, 'way/2');
  assert.equal(recorded.feature.properties['addr:housenumber'], '14c');
  assert.ok(isOnArea(recorded.feature.geometry.coordinates, square(19.26)));
});

test('an address that is no number goes, and its building says that it has none', async () => {
  const pressNoNumber = async buildingFacts => {
    const point = addressPoint({'addr:housenumber': '14b', buildingEntityId: 'way/1'});
    const session = sessionWith({[buildingsFile]: [building('way/1', 19.25, buildingFacts), point]});
    const recorded = {};
    const edit = openEdit(entryOf(session, buildingsFile, 'node/1'), point, behaviorContextOf(session), recorded);
    await pressExtra(addressBehaviors.address.renderExtras, 'Building has no number', edit);
    return recorded;
  };
  const {edits} = await pressNoNumber({});
  assert.deepEqual(edits.map(({key, after}) => [key, after?.properties.nohousenumber]), [['1', undefined], ['0', 'yes']]);
  const refused = await pressNoNumber({'addr:housenumber': '14'});
  assert.match(refused.problem, /other numbers/);
  assert.equal(refused.edits, undefined);
});

test('a dragged address point stops at the wall of its building', () => {
  const context = contextWith({[buildingsFile]: [building('way/1', 19.25)]});
  const feature = addressPoint({buildingEntityId: 'way/1'});
  const inside = pointAt([19.2509, 42.4409]);
  const outside = pointAt([19.252, 42.4409]);
  const change = {feature, previousGeometry: feature.geometry};
  const {limitedGeometry} = addressBehaviors.address;
  assert.equal(limitedGeometry(inside, change, context), inside);
  assert.equal(limitedGeometry(outside, change, context), feature.geometry);
});

test('only buildings whose number is unknown are gaps, and the nearest comes next', () => {
  const entrance = sourceFeature(
    'node/2',
    {kind: 'entrance', entrance: 'main', 'addr:housenumber': '7', buildingEntityId: 'way/6'},
    pointAt([19.31, 42.44])
  );
  const context = contextWith({
    [buildingsFile]: [
      building('way/1', 19.25),
      building('way/2', 19.26, {'addr:housenumber': '2'}),
      building('way/3', 19.27, {nohousenumber: 'yes'}),
      building('way/4', 19.28),
      building('way/5', 19.3),
      building('way/6', 19.31),
      addressPoint({'addr:housenumber': '1', buildingEntityId: 'way/1'}),
      entrance
    ]
  });
  const gaps = buildingsWithoutNumber(context);
  assert.deepEqual(gaps.map(({key}) => key), ['3', '4']);
  assert.equal(nearestGap(gaps, [19.29, 42.44]).key, '3');
  assert.equal(nearestGap(gaps, [19.29, 42.44], new Set(['3'])).key, '4');
  assert.equal(nearestGap(gaps, [19.29, 42.44], new Set(['3', '4'])), null);
});

test('only a building without a number is saved with a jump to the next one', () => {
  const context = contextWith({
    [buildingsFile]: [building('way/1', 19.25), building('way/2', 19.26, {'addr:housenumber': '2'})]
  });
  const labelOf = entityId =>
    addressLayerBehaviors.building.applyLabel({...entryOf(context.session, buildingsFile, entityId), context});
  assert.deepEqual([labelOf('way/1'), labelOf('way/2')], ['Save and next', 'Apply']);
});

test('streets come from the roads, one entry per street, nearest first', () => {
  const nearStreet = mainStreet;
  const {session} = contextWith({
    'roads.geojson': [
      street(nearStreet, 'Near street'),
      street(farStreet, 'Far street'),
      road(farStreet, 42.46),
      road(nearStreet, 42.4401),
      road(nearStreet, 42.45),
      road(null, 42.44)
    ]
  });
  const streets = streetsNear(session.workingEntries('roads.geojson'), [19.25, 42.44]);
  assert.deepEqual(streets.map(({entityId, name}) => [entityId, name]), [[nearStreet, 'Near street'], [farStreet, 'Far street']]);
  assert.ok(streets[0].distanceMetres > 10 && streets[0].distanceMetres < 12);
  assert.deepEqual(matchingStreets(streets, ' FAR').map(({name}) => name), ['Far street']);
});

test('an address reads as its street and number, whichever of them is known', () => {
  const context = contextWith({'roads.geojson': [street(mainStreet, 'Main street')]});
  const textOf = properties => addressText(properties, context);
  assert.equal(textOf({'addr:streetEntityId': mainStreet, 'addr:housenumber': '14'}), 'Main street 14');
  assert.equal(textOf({'addr:housenumber': '14'}), '14');
  assert.equal(textOf({'addr:streetEntityId': mainStreet}), 'Main street');
  assert.equal(textOf({}), '');
});

test('a placed or moved place belongs to the smallest building it is on, or stands on its own', () => {
  const place = coordinates =>
    sourceFeature('node/5', {kind: 'place', amenity: 'cafe', name: 'Cafe', buildingEntityId: 'way/9'}, pointAt(coordinates));
  const unmoved = place([19.3, 42.44]);
  const context = contextWith({
    [buildingsFile]: [building('way/1', 19.25), building('way/2', 19.25, {}, 0.0004)],
    'places.geojson': [unmoved]
  });
  assert.equal(buildingAt([19.2502, 42.4402], context).feature.properties.entityId, 'way/2');
  const entry = entryOf(context.session, 'places.geojson', 'node/5');
  const buildingIdOf = feature => placeBehaviors.place.prepared(feature, context, entry).properties.buildingEntityId;
  assert.equal(buildingIdOf(place([19.2508, 42.4408])), 'way/1');
  assert.equal(buildingIdOf(place([19.3, 42.4408])), undefined);
  assert.equal(placeBehaviors.place.prepared(unmoved, context, entry), unmoved, 'an unmoved place keeps what it says');
});
