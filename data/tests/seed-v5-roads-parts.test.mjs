import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {roadParts} from '../tools/seed-v5/roads-ways.mjs';
import {buildStreets} from '../tools/seed-v5/roads-streets.mjs';
import {compareEntityIds} from '../tools/seed-v5/roads-shared.mjs';
import {sourceIndex} from '../tools/seed-v5/roads-source.mjs';

const sourceDirectory = path.join(import.meta.dirname, 'fixtures/seed-v5-roads');
const fixtureStreetId = 'local:a8529740-5fa8-56d9-aab8-5aed1f2249a0';

function context(roadIndex, overrides = {}) {
  return {
    interior: {plans: [{nodeId: '202', coordinate: [0.5, 0], roadIndexes: [0]}]},
    junctions: new Set(['100', '202']),
    roadIndex,
    copiedFields: new Set(['kind', 'surface']),
    fieldRules: {kind: {maxLength: 64}, surface: {maxLength: 64}},
    droppedFields: [],
    droppedKeys: new Set(),
    ...overrides
  };
}

test('a named split road copies its local street identity and version to every part', () => {
  const source = sourceIndex(sourceDirectory);
  const parts = roadParts(source.roads[0], context(0, {
    streetEntityId: fixtureStreetId
  }));
  assert.equal(parts.length, 2);
  assert.deepEqual(parts.map(part => part.properties.entityPart), [0, 1]);
  for (const part of parts) {
    assert.equal(part.properties.streetEntityId, fixtureStreetId);
    assert.equal(part.properties.entityVersion, 2);
    assert.equal(part.properties.kind, 'residential');
    assert.equal(part.properties.startLevel, undefined);
    assert.equal(part.properties.endLevel, undefined);
    assert.equal(part.properties.restrictions, undefined);
  }
  assert.equal(parts[0].properties.endNode, 'node/202');
  assert.equal(parts[1].properties.startNode, 'node/202');
});

test('a road split into parts keeps coordinate order without a turn-rule exception', () => {
  const source = sourceIndex(sourceDirectory);
  const parts = roadParts(source.roads[0], context(0));
  assert.deepEqual(parts.map(part => part.properties.entityPart), [0, 1]);
  assert.deepEqual(parts[0].geometry.coordinates[0], [0, 0]);
  assert.deepEqual(parts.at(-1).geometry.coordinates.at(-1), [1, 0]);
  assert.equal(parts.at(-1).properties.startNode, 'node/202');
});

test('entity IDs naming OSM ways are compared as BigInt, not rounded Number', () => {
  const ids = ['way/9007199254740993', 'way/9007199254740992', 'way/10'];
  assert.ok(compareEntityIds('way/9007199254740993', 'way/9007199254740992') > 0);
  assert.deepEqual([...ids].sort(compareEntityIds), ['way/10', 'way/9007199254740992', 'way/9007199254740993']);
});

test('a computed street takes a deterministic local identity even when its lowest way is multipart', () => {
  const source = {
    roads: [{
      type: 'Feature',
      geometry: {type: 'LineString', coordinates: [[0, 0], [1, 0]]},
      properties: {entityId: 'way/7', entityVersion: 1, name: 'Multipart Street', entityPart: 0}
    }],
    settlementAreas: {features: [{
      type: 'Feature',
      geometry: {type: 'Polygon', coordinates: [[[-1, -1], [2, -1], [2, 1], [-1, 1], [-1, -1]]]},
      properties: {settlementEntityId: 'node/90000006'}
    }]},
    municipalities: {features: []},
    endsByRoadIndex: new Map([[0, []]])
  };
  const streetId = 'local:2fccc6f3-c17a-5adc-a5e5-5874536389de';
  const first = buildStreets(source);
  const second = buildStreets(source);
  for (const result of [first, second]) {
    assert.equal(result.features.length, 1);
    assert.equal(result.features[0].properties.entityId, streetId);
    assert.match(result.features[0].properties.entityId,
      /^local:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
    assert.equal(result.features[0].properties.name, 'Multipart Street');
    assert.match(result.features[0].properties.entityVersion, /^sha256:[a-f0-9]{64}$/u);
    assert.equal(result.streetOfRoad.get(0), streetId);
  }
});
