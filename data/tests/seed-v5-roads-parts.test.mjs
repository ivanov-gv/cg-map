import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {roadParts} from '../tools/seed-v5/roads-ways.mjs';
import {buildStreets} from '../tools/seed-v5/roads-streets.mjs';
import {compareRoadIds} from '../tools/seed-v5/roads-shared.mjs';
import {sourceIndex} from '../tools/seed-v5/roads-source.mjs';

const sourceDirectory = path.join(import.meta.dirname, 'fixtures/seed-v5-roads');
const noTurnRequirements = {requirements: new Map(), conflicts: new Set()};

test('a named split road copies streetEntityId to every part', () => {
  const source = sourceIndex(sourceDirectory);
  const interior = {
    plans: [{nodeId: '202', coordinate: [0.5, 0], roadIndexes: [0]}]
  };
  const parts = roadParts(source.roads[0], {
    interior,
    junctions: new Set(['202']),
    restrictions: noTurnRequirements,
    roadIndex: 0,
    copiedFields: new Set(['kind', 'surface']),
    fieldRules: {kind: {maxLength: 64}, surface: {maxLength: 64}},
    droppedFields: [],
    droppedKeys: new Set(),
    streetEntityId: 'way/1'
  });
  assert.equal(parts.length, 2);
  assert.deepEqual(parts.map(part => part.properties.entityPart), [0, 1]);
  for (const part of parts) {
    assert.equal(part.properties.streetEntityId, 'way/1');
  }
  assert.equal(parts[0].properties.endNode, 'node/202');
  assert.equal(parts[1].properties.startNode, 'node/202');
});

test('a split road needed at its start puts that part last', () => {
  const source = sourceIndex(sourceDirectory);
  const interior = {
    plans: [{nodeId: '202', coordinate: [0.5, 0], roadIndexes: [0]}]
  };
  const parts = roadParts(source.roads[0], {
    interior,
    restrictions: {requirements: new Map([['way/1', 0]]), conflicts: new Set()},
    junctions: new Set(['100', '202']),
    roadIndex: 0,
    copiedFields: new Set(['kind']),
    fieldRules: {kind: {maxLength: 64}},
    droppedFields: [],
    droppedKeys: new Set()
  });
  assert.deepEqual(parts.map(part => part.properties.entityPart), [0, 1]);
  assert.equal(parts.at(-1).properties.startNode, 'node/100');
});

test('OSM road IDs are compared as BigInt, not rounded Number', () => {
  const ids = ['way/9007199254740993', 'way/9007199254740992', 'way/10'];
  assert.ok(compareRoadIds('way/9007199254740993', 'way/9007199254740992') > 0);
  assert.deepEqual([...ids].sort(compareRoadIds), ['way/10', 'way/9007199254740992', 'way/9007199254740993']);
});

test('a multipart road identity cannot become a street object', () => {
  const source = {
    roads: [{properties: {entityId: 'way/7', entityVersion: 1, name: 'Multipart Street'}}],
    endsByRoadIndex: new Map([[0, []]]),
    roadEntityIds: new Set(['way/7'])
  };
  const result = buildStreets(source);
  assert.equal(result.features.length, 0);
  assert.equal(result.collisions.length, 1);
  assert.equal(result.collisions[0].entityId, 'way/7');
});
