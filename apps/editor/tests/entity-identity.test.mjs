import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {EditSession} from '../src/editing/edit-session.js';
import {buildChangeset, importChangeset} from '../src/editing/changeset.js';
import {operationProblem} from '../src/layers/shared/layer-rules.js';
import {pinnedRules} from './pinned-rules.mjs';
import {pointAt, sourceFeature} from './session-support.mjs';

const fixturePath = import.meta.resolve('@ivanov-gv/map-contracts/fixtures/entity-identity-cases.json');
const {valid: identities} = JSON.parse(readFileSync(new URL(fixturePath)));
const filename = 'places.geojson';
const envelope = {
  id: 'identity-test',
  author: 'Reviewer',
  reason: 'Name correction',
  createdAt: '2026-11-08T00:00:00Z'
};

function placeWith(identity) {
  const place = sourceFeature('node/1', {kind: 'place', amenity: 'cafe', name: 'Cafe'}, pointAt([19.2505, 42.4405]));
  return {...place, properties: {...place.properties, ...identity}};
}

const sourcesOf = feature => new Map([
  [filename, {metadata: {filename, sha256: 'a'.repeat(64)}, collection: {type: 'FeatureCollection', features: [feature]}}]
]);

for (const {name, properties} of identities) {
  test(`editor preserves and locks identity through edit, export and import for ${name}`, async () => {
    const feature = placeWith(properties);
    const sources = sourcesOf(feature);
    const session = new EditSession(sources);
    const after = structuredClone(feature);
    after.properties.name = 'Reviewed cafe';
    session.recordEdit(filename, '0', after);
    const changeset = await buildChangeset(session, sources, envelope, pinnedRules);
    const [operation] = changeset.operations;
    const {entityId, entityPart} = properties;
    assert.deepEqual(operation.reference, entityPart === undefined ? {entityId} : {entityId, entityPart});
    assert.deepEqual(operation.before, feature);
    assert.deepEqual(operation.after, after);
    for (const field of ['entityId', 'entityVersion', 'entityPart']) {
      const invalid = structuredClone(operation);
      invalid.after.properties[field] = field === 'entityId' ? 'node/999' : 999;
      assert.match(operationProblem(invalid, pinnedRules), /is not editable/);
    }
    const desk = new EditSession(sources);
    await importChangeset(JSON.parse(JSON.stringify(changeset)), desk, sources, pinnedRules);
    assert.deepEqual(desk.workingFeature(filename, '0'), after);
    session.undo(filename);
    assert.equal(session.changes(filename).length, 0);
    session.redo(filename);
    assert.deepEqual(session.changes(filename)[0].after, after);
  });
}

test('the parts of one entity are different objects', async () => {
  const parts = [0, 1].map(entityPart => placeWith({entityId: 'way/456', entityPart, name: `Part ${entityPart}`}));
  const sources = sourcesOf(parts[0]);
  sources.get(filename).collection.features.push(parts[1]);
  const session = new EditSession(sources);
  session.recordEdit(filename, '1', {...parts[1], properties: {...parts[1].properties, name: 'Renamed'}});
  const changeset = await buildChangeset(session, sources, envelope, pinnedRules);
  assert.deepEqual(changeset.operations[0].reference, {entityId: 'way/456', entityPart: 1});
  const desk = new EditSession(sources);
  await importChangeset(changeset, desk, sources, pinnedRules);
  assert.deepEqual(desk.workingEntries(filename).map(({feature}) => feature.properties.name), ['Part 0', 'Renamed']);
});
