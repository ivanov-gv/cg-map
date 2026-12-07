import test from 'node:test';
import assert from 'node:assert/strict';
import {settlementBehaviors} from './layer-settlements.js';

const town = {
  type: 'Feature',
  properties: {kind: 'settlement', entityId: 'node/1', place: 'village', rank: 'village'},
  geometry: {type: 'Point', coordinates: [0, 0]}
};
const area = {
  type: 'Feature',
  properties: {kind: 'settlement-area', entityId: 'way/2', settlementEntityId: 'node/1'},
  geometry: {type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]]}
};
const municipality = {
  type: 'Feature',
  properties: {kind: 'municipality', 'ISO3166-2': 'ME-01'},
  geometry: {type: 'Polygon', coordinates: [[[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]]]}
};

function canonicalContext() {
  const entries = {
    'settlements.geojson': [town, area].map((feature, index) => ({filename: 'settlements.geojson', key: String(index), feature})),
    'administrative.geojson': [{filename: 'administrative.geojson', key: '0', feature: municipality}]
  };
  return {
    hasFile: filename => Object.hasOwn(entries, filename),
    entriesOf: filename => entries[filename] ?? [],
    session: {workingFeature: (_filename, key) => entries['settlements.geojson'][Number(key)].feature}
  };
}

test('a canonical settlement does not derive legacy rank or municipality fields', () => {
  const context = canonicalContext();
  const canonicalTown = {...town, properties: {kind: 'settlement', entityId: 'node/1', place: 'village'}};
  const prepared = settlementBehaviors['settlements.geojson'].prepared(canonicalTown, context, {key: '0'});
  assert.equal(prepared, canonicalTown);
  assert.equal(prepared.properties.rank, undefined);
  assert.equal(prepared.properties.municipality, undefined);
});

test('deleting a canonical settlement also deletes its linked area in the same file', () => {
  const context = canonicalContext();
  const deletion = settlementBehaviors['settlements.geojson'].deletion({key: '0', feature: town}, context);
  assert.deepEqual(deletion, {
    message: 'Its area goes with it.',
    edits: [{filename: 'settlements.geojson', key: '1', after: null}]
  });
});

test('moving a shared administrative vertex updates the adjacent polygon', () => {
  const west = {
    ...municipality,
    properties: {...municipality.properties, entityId: 'relation/90', name: 'West'},
    geometry: {type: 'Polygon', coordinates: [[[-1, -1], [0, -1], [0, 0], [-1, 0], [-1, -1]]]}
  };
  const east = {
    ...municipality,
    properties: {...municipality.properties, entityId: 'relation/91', name: 'East'},
    geometry: {type: 'Polygon', coordinates: [[[0, 0], [0, -1], [1, -1], [1, 0], [0, 0]]]}
  };
  const entries = [west, east].map((feature, index) => ({filename: 'administrative.geojson', key: String(index), feature}));
  const context = {entriesOf: filename => (filename === 'administrative.geojson' ? entries : [])};
  const movedWest = {
    ...west,
    geometry: {type: 'Polygon', coordinates: [[[-1, -1], [0, -1], [2, 0], [-1, 0], [-1, -1]]]}
  };
  const edits = settlementBehaviors['administrative.geojson'].companionEdits(
    {before: west, feature: movedWest},
    context
  );
  assert.equal(edits.length, 1);
  assert.equal(edits[0].filename, 'administrative.geojson');
  assert.deepEqual(edits[0].after.geometry.coordinates[0][0], [2, 0]);
  assert.deepEqual(edits[0].after.geometry.coordinates[0].at(-1), [2, 0]);
});