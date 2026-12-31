import test from 'node:test';
import assert from 'node:assert/strict';
import {at} from './e2e/fixture-city.mjs';
import {importSession, rulesForNewFacts} from './importer.mjs';
import {citySession, entryOf} from './session-support.mjs';

test('the importer accepts an added, a changed and a deleted object of the city', async () => {
  const city = citySession();
  const {session} = city;
  const cafe = entryOf(session, 'places.geojson', 'node/20');
  const forest = entryOf(session, 'green-areas.geojson', 'way/51');
  session.recordEdit('places.geojson', cafe.key, {
    ...cafe.feature,
    properties: {...cafe.feature.properties, name: 'Renamed cafe'}
  });
  session.recordEdit('green-areas.geojson', forest.key, null);
  const localId = 'local:11111111-2222-4333-8444-555555555555';
  session.recordEdit('places.geojson', localId, {
    type: 'Feature',
    properties: {entityId: localId, kind: 'place', shop: 'bakery', name: 'Bakery'},
    geometry: cafe.feature.geometry
  });

  const {changeset, files} = await importSession(city);

  assert.deepEqual(changeset.operations.map(({operation}) => operation).sort(), ['add', 'delete', 'modify']);
  const names = files.get('places.geojson').features.map(({properties}) => properties.name);
  assert.ok(names.includes('Renamed cafe') && names.includes('Bakery'));
  const areas = files.get('green-areas.geojson').features.map(({properties}) => properties.entityId);
  assert.deepEqual(areas, ['way/50']);
});

test('the importer refuses a change that breaks the map', async () => {
  const city = citySession();
  const lake = entryOf(city.session, 'surface.geojson', 'way/60');
  const [shore] = lake.feature.geometry.coordinates;
  const movedShore = shore.map(([longitude, latitude]) => [longitude + 0.0001, latitude]);
  city.session.recordEdit('surface.geojson', lake.key, {
    ...lake.feature,
    geometry: {type: 'Polygon', coordinates: [movedShore]}
  });
  await assert.rejects(importSession(city), /canonical geometry validation failed/);
});

test('a fact that was cleared and stated again is no change, and what else was changed is still accepted', async () => {
  const city = citySession();
  const {session} = city;
  const {key, feature} = entryOf(session, 'buildings.geojson', 'way/1');
  const {'building:levels': levels, ...clearedProperties} = feature.properties;
  assert.notEqual(Object.keys(feature.properties).at(-1), 'building:levels', 'stating it again changes its place');
  session.recordEdit('buildings.geojson', key, {...feature, properties: clearedProperties});
  session.recordEdit('buildings.geojson', key, {...feature, properties: {...clearedProperties, 'building:levels': levels}});
  assert.equal(session.changeCount(), 0);

  const cafe = entryOf(session, 'places.geojson', 'node/20');
  session.recordEdit('places.geojson', cafe.key, {
    ...cafe.feature,
    properties: {...cafe.feature.properties, name: 'Renamed cafe'}
  });
  const {changeset} = await importSession(city);
  assert.deepEqual(changeset.operations.map(({filename}) => filename), ['places.geojson']);
});

// These kinds must say how they were found, and the import lets no new object say so. When a later version of map-data
// takes them, this fails, and then their layers can offer to draw them.
test('the pinned importer takes no new canyon edge or protected area', async () => {
  const localId = 'local:11111111-2222-4333-8444-555555555556';
  const importNew = (filename, properties, geometry) => {
    const city = citySession();
    city.session.recordEdit(filename, localId, {type: 'Feature', properties: {entityId: localId, ...properties}, geometry});
    return importSession(city, rulesForNewFacts);
  };
  const edge = {type: 'LineString', coordinates: [at(-9, 11), at(-7, 11)]};
  const rim = {kind: 'canyon-rim', bank: 'left', height: 10};
  await assert.rejects(importNew('canyon-rims.geojson', rim, edge), /method/);
  await assert.rejects(importNew('canyon-rims.geojson', {...rim, method: 'dem-canyon-bank'}, edge), /method is not editable/);

  const corners = [at(8, -9), at(10, -9), at(10, -7), at(8, -7), at(8, -9)];
  const outline = {type: 'Polygon', coordinates: [corners]};
  const reserve = {kind: 'protected-area', name: 'New reserve'};
  await assert.rejects(importNew('green-areas.geojson', reserve, outline), /osmTag/);
  const tagged = {...reserve, osmTag: 'boundary=protected_area'};
  await assert.rejects(importNew('green-areas.geojson', tagged, outline), /osmTag is not editable/);
});
