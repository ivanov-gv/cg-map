import test from 'node:test';
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import {
  buildChangeset,
  importChangeset,
  materializedLayer
} from '../src/editing/changeset.js';
import {labelJoinProblems} from '../src/editing/cross-file-checks.js';
import {createActiveLayerCommands} from '../src/editing/active-layer-commands.js';
import {
  clearSetAsideDrafts,
  openSavedDraft,
  readSavedDraftText,
  readSetAsideDrafts,
  removeSavedDraft,
  saveDraft
} from '../src/editing/draft-store.js';
import {EditSession} from '../src/editing/edit-session.js';
import {editorLayers} from '../src/layers/shared/editor-layers.js';
import {canonicalEditableFilenames, canonicalEditingRules} from '../src/data-client/editing-rules.js';
import {newDeletionMark} from '../src/editing/field-items.js';
import {
  insertVertex,
  moveVertex,
  removeVertex,
  translateGeometry,
  vertexHandles
} from '../src/geometry/geometry-editing.js';
import {lineProblem, pointInsidePolygon, polygonProblem, ringProblem} from '../src/geometry/geometry-validation.js';
import {
  featureCapabilities,
  featureProblem,
  layerLockReason,
  operationProblem,
  propertyProblem,
  validateLayerRules
} from '../src/layers/shared/layer-rules.js';

const readContract = name =>
  JSON.parse(fileSystem.readFileSync(new URL(import.meta.resolve(`@ivanov-gv/map-contracts/${name}`))));
const rules = readContract('editor-layers.json');
const canonicalRules = canonicalEditingRules(
  {version: 6, layers: canonicalEditableFilenames.map(filename => ({filename}))},
  rules
);
const geometryCases = readContract('fixtures/editor-geometry-cases.json');
const levels = new Set(readContract('place-visibility.json').levels.map(({level}) => level));

const square = [
  [19.25, 42.44],
  [19.251, 42.44],
  [19.251, 42.441],
  [19.25, 42.441],
  [19.25, 42.44]
];
const placeFeature = (name = 'Cafe') => ({
  type: 'Feature',
  properties: {
    id: 'node/1',
    entityId: 'node/1',
    entityVersion: 1,
    sourceMemberships: [{sourceEntityId: 'node/1', sourceEntityVersion: 1}],
    name,
    category: 'food',
    kind: 'cafe',
    source: 'OpenStreetMap',
    visibilityLevel: 3,
    wikidata: 'Q1'
  },
  geometry: {type: 'Point', coordinates: [19.25, 42.44]}
});
const footprintFeature = () => ({
  type: 'Feature',
  properties: {
    entityId: 'way/1',
    entityVersion: 1,
    sourceMemberships: [{sourceEntityId: 'way/1', sourceEntityVersion: 1}],
    kind: 'building',
    building: 'yes'
  },
  geometry: {type: 'Polygon', coordinates: [square]}
});
const labelFeature = () => ({
  type: 'Feature',
  properties: {kind: 'building', 'addr:housenumber': '2', footprintIndex: 0},
  geometry: {type: 'Point', coordinates: [19.2505, 42.4405]}
});

function sourcesWith(featuresByFile) {
  const entries = Object.entries(featuresByFile).map(([filename, features]) => [
    filename,
    {
      metadata: {filename, sha256: 'a'.repeat(64), featureCount: features.length},
      collection: {type: 'FeatureCollection', features}
    }
  ]);
  return new Map(entries);
}

const renamed = (feature, name) => ({...feature, properties: {...feature.properties, name}});
const envelope = {id: 'test', createdAt: '2026-11-06T10:00:00.000Z', author: 'Editor', reason: 'Correction'};

for (const {name, ring, isValid} of geometryCases.rings) {
  test(`shared ring case: ${name}`, () => assert.equal(ringProblem(ring) === null, isValid));
}
for (const {name, line, isValid} of geometryCases.lines) {
  test(`shared line case: ${name}`, () => assert.equal(lineProblem(line) === null, isValid));
}

test('rules must cover every source file', () => {
  assert.throws(() => validateLayerRules(rules, ['unknown.geojson']), /do not cover unknown/);
  assert.equal(validateLayerRules(rules, ['places.geojson']), rules);
});

test('invalid details are refused by the rules of their file', () => {
  const rule = rules.layers['places.geojson'];
  assert.equal(featureProblem(placeFeature(), rule, levels), null);
  assert.match(featureProblem(renamed(placeFeature(), '  '), rule, levels), /name must be nonempty/);
  const badLevel = placeFeature();
  badLevel.properties.visibilityLevel = 99;
  assert.match(featureProblem(badLevel, rule, levels), /not a supported level/);
  const unreviewedLandmark = placeFeature();
  unreviewedLandmark.properties.visibilityLevel = 1;
  assert.match(featureProblem(unreviewedLandmark, rule, levels), /reserved for sights landmarks/);
  unreviewedLandmark.properties.category = 'sights';
  assert.equal(featureProblem(unreviewedLandmark, rule, levels), null);
  const badCategory = placeFeature();
  badCategory.properties.category = 'nightlife';
  assert.match(featureProblem(badCategory, rule, levels), /not an allowed value/);
  const missing = placeFeature();
  delete missing.properties.kind;
  assert.match(featureProblem(missing, rule, levels), /kind is required/);
});

test('canonical visibility overrides outside the contract range are refused', () => {
  const building = footprintFeature();
  building.properties.visibilityOverride = 99;
  const rule = canonicalRules.layers['buildings.geojson'];
  assert.match(featureProblem(building, rule, levels), /visibilityOverride is above 5/);
  const wrongGeometry = {...footprintFeature(), geometry: {type: 'Point', coordinates: [19, 42]}};
  assert.notEqual(featureProblem(wrongGeometry, rule, levels), null);
  assert.match(
    propertyProblem({kind: 'place', visibilityOverride: 2}, {visibilityOverride: rule.properties.visibilityOverride}, levels),
    /visibilityOverride is not allowed for place/
  );
});

test('files and kinds outside the rules stay inspect-only, with a reason', () => {
  const readOnly = {operations: [], readOnlyReason: 'Dated ePodgorica data. Change it through the transit import.'};
  assert.match(layerLockReason(readOnly), /transit import/);
  assert.equal(layerLockReason(rules.layers['transport-stops.geojson']), null, 'stops are editable in the pinned rules');
  assert.equal(layerLockReason(rules.layers['places.geojson']), null);
  const country = {type: 'Feature', properties: {kind: 'context'}, geometry: {type: 'Polygon', coordinates: [square]}};
  const contextLand = featureCapabilities(country, rules.layers['land.geojson']);
  assert.equal(contextLand.canModify, true, 'context land can still be renamed');
  assert.equal(contextLand.canReshape, false);
  assert.equal(contextLand.canDelete, false);
  const unlisted = {...country, properties: {kind: 'not-a-kind'}};
  assert.equal(featureCapabilities(unlisted, rules.layers['land.geojson']).canModify, false);
  assert.match(featureCapabilities(unlisted, rules.layers['land.geojson']).lockReason, /inspect-only/);
  const park = {...country, properties: {kind: 'park'}};
  assert.equal(featureCapabilities(park, rules.layers['land.geojson']).canModify, true);
  assert.equal(featureCapabilities(park, rules.layers['land.geojson']).canDelete, true);
  const ocean = {type: 'Feature', properties: {kind: 'ocean'}, geometry: {type: 'MultiPolygon', coordinates: []}};
  const oceanWater = featureCapabilities(ocean, rules.layers['water.geojson']);
  assert.equal(oceanWater.canModify, true, 'the derived ocean can still be renamed');
  assert.equal(oceanWater.canReshape, false);
  assert.equal(oceanWater.canDelete, false);
});

test('an edit keeps unknown fields, and returning to the source state leaves no change', () => {
  const session = new EditSession(sourcesWith({'places.geojson': [placeFeature()]}));
  assert.equal(session.recordEdit('places.geojson', '0', placeFeature()), false);
  assert.equal(session.canUndo('places.geojson'), false);
  session.recordEdit('places.geojson', '0', renamed(placeFeature(), 'Renamed'));
  const [change] = session.changes('places.geojson');
  assert.equal(change.operation, 'modify');
  assert.equal(change.after.properties.wikidata, 'Q1');
  session.recordEdit('places.geojson', '0', placeFeature());
  assert.deepEqual(session.changedFiles(), []);
});

test('undo and redo are per file, so one mode cannot change another file', () => {
  const session = new EditSession(sourcesWith({'places.geojson': [placeFeature()], 'roads.geojson': []}));
  session.recordEdit('places.geojson', '0', renamed(placeFeature(), 'Renamed'));
  assert.equal(session.undo('roads.geojson'), null);
  assert.equal(session.changes('places.geojson').length, 1);
  assert.equal(session.undo('places.geojson')[0].key, '0');
  assert.equal(session.changes('places.geojson').length, 0);
  assert.equal(session.redo('places.geojson')[0].key, '0');
  assert.equal(session.workingEntries('places.geojson')[0].feature.properties.name, 'Renamed');
});

test('a new edit clears redo', () => {
  const session = new EditSession(sourcesWith({'places.geojson': [placeFeature()]}));
  session.recordEdit('places.geojson', '0', renamed(placeFeature(), 'First'));
  session.undo('places.geojson');
  session.recordEdit('places.geojson', '0', renamed(placeFeature(), 'Second'));
  assert.equal(session.canRedo('places.geojson'), false);
});

test('a deletion removes the feature from the working view and undo restores it', () => {
  const session = new EditSession(sourcesWith({'places.geojson': [placeFeature(), placeFeature('Other')]}));
  session.recordEdit('places.geojson', '0', null);
  const entries = session.workingEntries('places.geojson');
  assert.deepEqual(
    entries.map(({key}) => key),
    ['1']
  );
  assert.equal(session.changes('places.geojson')[0].operation, 'delete');
  session.undo('places.geojson');
  assert.equal(session.workingEntries('places.geojson').length, 2);
});

test('an added feature comes last, and deleting it leaves no trace', () => {
  const session = new EditSession(sourcesWith({'places.geojson': [placeFeature()]}));
  const added = renamed(placeFeature(), 'New');
  session.recordEdit('places.geojson', 'local:1', added);
  assert.deepEqual(
    session.workingEntries('places.geojson').map(({key}) => key),
    ['0', 'local:1']
  );
  assert.deepEqual(session.changes('places.geojson')[0].reference, {localId: 'local:1'});
  session.recordEdit('places.geojson', 'local:1', null);
  assert.deepEqual(session.changedFiles(), []);
  session.undo('places.geojson');
  assert.equal(session.workingEntries('places.geojson').at(-1).feature.properties.name, 'New');
});

test('a ring stays closed through every vertex edit', () => {
  const polygon = {type: 'Polygon', coordinates: [square]};
  assert.equal(vertexHandles(polygon).length, 4);
  const firstCorner = {ringIndex: 0, vertexIndex: 0};
  const moved = moveVertex(polygon, firstCorner, [19.2495, 42.4395]);
  assert.deepEqual(moved.coordinates[0][0], [19.2495, 42.4395]);
  assert.deepEqual(moved.coordinates[0].at(-1), [19.2495, 42.4395]);
  assert.equal(ringProblem(moved.coordinates[0]), null);
  const inserted = insertVertex(polygon, {ringIndex: 0, vertexIndex: 3});
  assert.deepEqual(inserted.coordinates[0].at(-2), [19.25, 42.4405]);
  assert.equal(ringProblem(inserted.coordinates[0]), null);
  const removed = removeVertex(polygon, firstCorner);
  assert.equal(ringProblem(removed.coordinates[0]), null);
  assert.equal(removed.coordinates[0].length, 4);
  const tooFew = removeVertex(removed, firstCorner);
  assert.match(ringProblem(tooFew.coordinates[0]), /three corners/);
  assert.deepEqual(polygon.coordinates[0], square, 'edits return new geometry');
});

test('line vertices insert before the end', () => {
  const line = {
    type: 'LineString',
    coordinates: [
      [19, 42],
      [19.2, 42.2]
    ]
  };
  assert.deepEqual(insertVertex(line, {vertexIndex: 0}).coordinates[1], [19.1, 42.1]);
  assert.deepEqual(insertVertex(line, {vertexIndex: 1}).coordinates[1], [19.1, 42.1]);
  assert.match(lineProblem(removeVertex(line, {vertexIndex: 0}).coordinates), /at least two/);
});

test('a whole-footprint move keeps the shape and the closed ring', () => {
  const moved = translateGeometry({type: 'Polygon', coordinates: [square]}, 0.001, 0);
  assert.deepEqual(moved.coordinates[0][0], [19.251, 42.44]);
  assert.equal(ringProblem(moved.coordinates[0]), null);
});

test('a v3 changeset carries stable references, base hashes and both states', async () => {
  const sources = sourcesWith({'places.geojson': [placeFeature()]});
  const session = new EditSession(sources);
  session.recordEdit('places.geojson', '0', renamed(placeFeature(), 'Renamed'));
  const changeset = await buildChangeset(session, sources, envelope);
  assert.equal(changeset.version, 3);
  assert.deepEqual(changeset.bases, {'places.geojson': 'a'.repeat(64)});
  assert.deepEqual(changeset.operations[0].reference, {entityId: 'node/1'});
  assert.equal('fieldItems' in changeset, false);
  assert.match(changeset.operations[0].beforeFingerprint, /^[a-f0-9]{64}$/);
  assert.equal(changeset.operations[0].before.properties.name, 'Cafe');
  const resumed = new EditSession(sources);
  await importChangeset(changeset, resumed, sources, rules, levels);
  assert.equal(resumed.workingEntries('places.geojson')[0].feature.properties.name, 'Renamed');
  assert.deepEqual(materializedLayer(resumed, 'places.geojson').features[0].properties.name, 'Renamed');
  resumed.undo('places');
  assert.equal(resumed.hasChanges(), false, 'an import can be taken back on its layer');
});

test('a v2 changeset remains readable by its snapshot-bound feature index', async () => {
  const sources = sourcesWith({'places.geojson': [placeFeature()]});
  const session = new EditSession(sources);
  session.recordEdit('places.geojson', '0', renamed(placeFeature(), 'Renamed'));
  const v3Changeset = await buildChangeset(session, sources, envelope);
  const legacyChangeset = structuredClone(v3Changeset);
  legacyChangeset.version = 2;
  legacyChangeset.operations[0].reference = {featureIndex: 0};

  const resumed = new EditSession(sources);
  await importChangeset(legacyChangeset, resumed, sources, rules, levels);
  assert.equal(resumed.workingFeature('places.geojson', '0').properties.name, 'Renamed');
});

test('an import over several layers is taken back and made again as a whole', async () => {
  const sources = sourcesWith({
    'buildings.geojson': [footprintFeature()],
    'roads.geojson': [
      {
        type: 'Feature',
        properties: {
          entityId: 'way/2',
          entityVersion: 1,
          sourceMemberships: [{sourceEntityId: 'way/2', sourceEntityVersion: 1}],
          kind: 'residential'
        },
        geometry: {type: 'LineString', coordinates: square.slice(0, 2)}
      },
      {
        type: 'Feature',
        properties: {
          entityId: 'way/3',
          entityVersion: 1,
          sourceMemberships: [{sourceEntityId: 'way/3', sourceEntityVersion: 1}],
          kind: 'path'
        },
        geometry: {type: 'LineString', coordinates: square.slice(0, 2)}
      }
    ]
  });
  const session = new EditSession(sources);
  const move = feature => ({...feature, geometry: translateGeometry(feature.geometry, 0.0001, 0)});
  session.recordEdit('buildings.geojson', '0', move(footprintFeature()));
  session.recordEdit('roads.geojson', '0', move(sources.get('roads.geojson').collection.features[0]));
  const changeset = await buildChangeset(session, sources, envelope);
  const desk = new EditSession(sources);
  await importChangeset(changeset, desk, sources, rules, levels);
  // Later work on another road does not keep the import from being taken back across files.
  const otherRoad = sources.get('roads.geojson').collection.features[1];
  desk.recordEdits('roads', [{filename: 'roads.geojson', key: '1', after: move(otherRoad)}]);
  const resumed = new EditSession(sources);
  resumed.restoreDraft(JSON.parse(JSON.stringify(desk.exportDraft())));
  for (const desks of [desk, resumed]) {
    assert.ok(desks.undo('buildings'));
    assert.deepEqual(desks.changedFiles(), ['roads.geojson']);
    assert.equal(desks.changeCount(), 1);
    assert.equal(desks.canUndo('buildings'), false, 'the shared import is gone from the other layer history');
    assert.ok(desks.undo('roads'), 'the later work has its own step');
    assert.equal(desks.hasChanges(), false);
    assert.ok(desks.redo('buildings'));
    assert.equal(desks.changeCount(), 2);
  }
});

test('a stable-reference import tolerates unrelated snapshot changes but refuses a changed target', async () => {
  const sources = sourcesWith({'places.geojson': [placeFeature()]});
  const session = new EditSession(sources);
  session.recordEdit('places.geojson', '0', renamed(placeFeature(), 'Renamed'));
  const changeset = await buildChangeset(session, sources, envelope);
  const fresh = () => new EditSession(sources);
  const refuses = async (tampered, pattern) => {
    const target = fresh();
    await assert.rejects(importChangeset(tampered, target, sources, rules, levels), pattern);
    assert.deepEqual(target.changedFiles(), []);
  };
  const changedBase = sourcesWith({'places.geojson': [placeFeature()]});
  changedBase.get('places.geojson').metadata.sha256 = 'b'.repeat(64);
  const rebased = new EditSession(changedBase);
  await importChangeset(changeset, rebased, changedBase, rules, levels);
  assert.equal(rebased.workingEntries('places.geojson')[0].feature.properties.name, 'Renamed');
  await refuses({...changeset, version: 1}, /unsupported changeset version/);
  const positional = structuredClone(changeset);
  positional.operations[0].reference = {entityId: 'node/1', featureIndex: 0};
  await refuses(positional, /v3 references must use stable entity IDs/);
  const mismatched = structuredClone(changeset);
  mismatched.operations[0].beforeFingerprint = 'c'.repeat(64);
  await refuses(mismatched, /has changed/);
  const invalid = structuredClone(changeset);
  invalid.operations[0].after.properties.name = ' ';
  await refuses(invalid, /nonempty/);
  await assert.rejects(importChangeset(changeset, session, sources, rules, levels), /export or discard/);
});

test('the work of two devices comes together unless both changed one object', async () => {
  const secondPlace = {
    ...placeFeature('Library'),
    properties: {
      ...placeFeature('Library').properties,
      id: 'node/2',
      entityId: 'node/2',
      sourceMemberships: [{sourceEntityId: 'node/2', sourceEntityVersion: 1}]
    }
  };
  const sources = sourcesWith({'places.geojson': [placeFeature(), secondPlace]});
  const exportOf = async key => {
    const device = new EditSession(sources);
    device.recordEdit('places.geojson', key, renamed(device.baseFeature('places.geojson', key), `From ${key}`));
    return buildChangeset(device, sources, envelope);
  };
  const desk = new EditSession(sources);
  await importChangeset(await exportOf('0'), desk, sources, rules, levels);
  await importChangeset(await exportOf('1'), desk, sources, rules, levels);
  assert.equal(desk.changeCount(), 2);
  await assert.rejects(importChangeset(await exportOf('1'), desk, sources, rules, levels), /changed here too/);
});

test('a v3 reference still finds its entity after another entity is removed', async () => {
  const identified = number => ({
    ...placeFeature(),
    properties: {...placeFeature().properties, id: `node/${number}`, entityId: `node/${number}`, entityVersion: 1}
  });
  const sources = sourcesWith({'places.geojson': [identified(1), identified(2)]});
  const session = new EditSession(sources);
  session.recordEdit('places.geojson', '1', renamed(identified(2), 'Renamed'));
  const changeset = await buildChangeset(session, sources, envelope);
  assert.deepEqual(changeset.operations[0].reference, {entityId: 'node/2'});
  const refreshed = sourcesWith({'places.geojson': [identified(2)]});
  refreshed.get('places.geojson').metadata.sha256 = 'b'.repeat(64);
  const resumed = new EditSession(refreshed);
  await importChangeset(changeset, resumed, refreshed, rules, levels);
  assert.equal(resumed.workingEntries('places.geojson')[0].feature.properties.name, 'Renamed');
});

function memoryStorage() {
  const stored = new Map();
  return {
    stored,
    getItem: key => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: key => stored.delete(key)
  };
}

test('a draft survives a reload with its history', () => {
  const storage = memoryStorage();
  const sources = sourcesWith({'places.geojson': [placeFeature()]});
  const session = new EditSession(sources);
  session.recordEdit('places.geojson', '0', renamed(placeFeature(), 'Renamed'));
  saveDraft(storage, session.exportDraft());
  const resumed = new EditSession(sources);
  resumed.restoreDraft(openSavedDraft(storage, sources));
  assert.equal(resumed.workingEntries('places.geojson')[0].feature.properties.name, 'Renamed');
  assert.equal(resumed.undo('places.geojson')[0].key, '0');
  saveDraft(storage, resumed.exportDraft());
  assert.equal(new EditSession(sources).canRedo('places.geojson'), false);
  const again = new EditSession(sources);
  again.restoreDraft(openSavedDraft(storage, sources));
  assert.equal(again.canRedo('places.geojson'), true, 'undo history alone is still worth keeping');
});

test('a draft on another snapshot is set aside, and later saves cannot overwrite it', () => {
  const storage = memoryStorage();
  const sources = sourcesWith({'places.geojson': [placeFeature()]});
  const session = new EditSession(sources);
  session.recordEdit('places.geojson', '0', renamed(placeFeature(), 'Old work'));
  saveDraft(storage, session.exportDraft());
  const changedSnapshot = sourcesWith({'places.geojson': [placeFeature()]});
  changedSnapshot.get('places.geojson').metadata.sha256 = 'f'.repeat(64);

  assert.equal(openSavedDraft(storage, changedSnapshot), null);
  const fresh = new EditSession(changedSnapshot);
  fresh.recordEdit('places.geojson', '0', renamed(placeFeature(), 'New work'));
  saveDraft(storage, fresh.exportDraft());
  fresh.discardAll();
  saveDraft(storage, fresh.exportDraft());

  const [setAside] = readSetAsideDrafts(storage);
  assert.match(setAside.reason, /different version of places.geojson/);
  assert.match(setAside.text, /Old work/);
  clearSetAsideDrafts(storage);
  assert.deepEqual(readSetAsideDrafts(storage), []);
});

test('an unreadable draft is set aside with its raw text, instead of being overwritten', () => {
  const storage = memoryStorage();
  const sources = sourcesWith({'places.geojson': [placeFeature()]});
  for (const [text, expected] of [
    ['{broken', /not readable/],
    ['{"version":2}', /unsupported format/]
  ]) {
    storage.setItem('kompas-editor-draft-v1', text);
    assert.equal(openSavedDraft(storage, sources), null);
    const setAside = readSetAsideDrafts(storage).at(-1);
    assert.equal(setAside.text, text);
    assert.match(setAside.reason, expected);
  }
  assert.equal(readSetAsideDrafts(storage).length, 2, 'a second one does not replace the first');
});

test('a draft that cannot be set aside stays in place, and set-aside drafts stay readable', () => {
  const storage = memoryStorage();
  const sources = sourcesWith({'places.geojson': [placeFeature()]});
  storage.setItem('kompas-editor-draft-v1', '{broken');
  const realSetItem = storage.setItem;
  storage.setItem = () => {
    throw new Error('quota exceeded');
  };
  assert.throws(() => openSavedDraft(storage, sources), /quota exceeded/);
  storage.setItem = realSetItem;
  assert.equal(readSavedDraftText(storage), '{broken');
  assert.deepEqual(readSetAsideDrafts(storage), []);
  removeSavedDraft(storage);
  assert.equal(readSavedDraftText(storage), null);
});

test('commands reach only the files of the active layer, and nothing at all without one', () => {
  const session = new EditSession(sourcesWith({'places.geojson': [placeFeature()], 'roads.geojson': []}));
  let activeLayer = null;
  const commands = createActiveLayerCommands(session, () => activeLayer);
  const rename = {filename: 'places.geojson', key: '0', after: renamed(placeFeature(), 'Renamed')};
  assert.throws(() => commands.recordEdits([rename]), /No layer is active/);
  assert.throws(() => commands.undo(), /No layer is active/);
  const [places, roads] = ['places', 'roads'].map(id => editorLayers.find(layer => layer.id === id));
  activeLayer = places;
  commands.recordEdits([rename]);
  activeLayer = roads;
  assert.throws(() => commands.recordEdits([rename]), /Roads cannot change places.geojson/);
  assert.equal(commands.undo(), null, 'another layer has its own history');
  assert.deepEqual(session.changedFiles(), ['places.geojson']);
});


test('a draft from before layers had histories keeps its edits and its history', () => {
  const sources = sourcesWith({'places.geojson': [placeFeature()]});
  const change = {
    operation: 'modify',
    reference: {featureIndex: 0},
    before: placeFeature(),
    after: renamed(placeFeature(), 'Renamed')
  };
  const history = {undo: [{key: '0', previous: null, next: change}], redo: []};
  const files = {'places.geojson': {base: 'a'.repeat(64), changes: [['0', change]], history}};
  const session = new EditSession(sources);
  session.restoreDraft({version: 1, files});
  assert.equal(session.workingFeature('places.geojson', '0').properties.name, 'Renamed');
  assert.equal(session.undo('places.geojson')[0].key, '0');
  assert.equal(session.changeCount(), 0);
});

test('field items stay in drafts and review, but are absent from exported changesets', async () => {
  const sources = sourcesWith({'places.geojson': [placeFeature()]});
  const session = new EditSession(sources);
  const mark = newDeletionMark({filename: 'places.geojson', key: '0', feature: placeFeature()}, 'Cafe', 'places');
  session.saveFieldItem(mark);
  session.recordEdit('places.geojson', '0', renamed(placeFeature(), 'Renamed'));
  const changeset = await buildChangeset(session, sources, envelope);
  assert.equal(changeset.operations.length, 1);
  assert.equal('fieldItems' in changeset, false);

  const desk = new EditSession(sources);
  const importedFieldItems = {...changeset, operations: [], bases: {}, fieldItems: [mark]};
  await importChangeset(importedFieldItems, desk, sources, rules, levels);
  assert.deepEqual(desk.fieldItems(), [mark]);

  const resumed = new EditSession(sources);
  resumed.restoreDraft(session.exportDraft());
  assert.deepEqual(resumed.fieldItems(), [mark]);

  const shapeless = {...changeset, fieldItems: [{...mark, type: 'sketch', what: 'Park', geometry: null}]};
  await assert.rejects(
    importChangeset(shapeless, new EditSession(sources), sources, rules, levels),
    /needs what it is and a shape/
  );
  const tampered = {...changeset, fieldItems: [{...mark, type: 'shopping'}]};
  await assert.rejects(
    importChangeset(tampered, new EditSession(sources), sources, rules, levels),
    /unsupported field item/
  );
});

const propertyCases = readContract('fixtures/editor-property-cases.json').cases;
for (const {name, filename, properties, previous, isValid} of propertyCases) {
  test(`shared property case: ${name}`, () => {
    const {properties: propertyRules} = rules.layers[filename];
    assert.equal(propertyProblem(properties, propertyRules, levels, previous) === null, isValid);
  });
}
for (const {name, rings, isValid} of geometryCases.polygons) {
  test(`shared polygon case: ${name}`, () => assert.equal(polygonProblem(rings) === null, isValid));
}

test('source geometry left as it was is not judged again, so a flawed footprint can still be repaired', () => {
  const repeatedCorner = [square[0], square[1], square[1], square[2], square[3], square[0]];
  const flawed = {...footprintFeature(), geometry: {type: 'Polygon', coordinates: [repeatedCorner]}};
  const rule = rules.layers['buildings.geojson'];
  assert.equal(featureProblem(flawed, rule, levels, flawed), null);
  assert.match(featureProblem(flawed, rule, levels, footprintFeature()), /repeats a corner/);
  assert.equal(featureProblem(footprintFeature(), rule, levels, flawed), null);
});

test('identifier lists honor canonical IDs from their pinned property pattern', () => {
  const viaNodes = canonicalRules.layers['roads.geojson'].properties.viaNodes;
  assert.equal(propertyProblem({kind: 'restriction', viaNodes: ['node/301']}, {viaNodes}, levels), null);
  assert.match(propertyProblem({kind: 'restriction', viaNodes: ['unknown']}, {viaNodes}, levels), /viaNodes must be a list/);
});

test('an operation that breaks identity or the rules is refused like the importer refuses it', () => {
  const modify = after => ({
    filename: 'places.geojson',
    operation: 'modify',
    reference: {featureIndex: 0},
    before: placeFeature(),
    after
  });
  const withProperties = properties => ({...placeFeature(), properties: {...placeFeature().properties, ...properties}});
  assert.equal(operationProblem(modify(renamed(placeFeature(), 'Fine')), rules, levels), null);
  assert.match(operationProblem(modify(withProperties({invented: 'x'})), rules, levels), /invented is not editable/);
  assert.match(operationProblem(modify(withProperties({id: 'way/9'})), rules, levels), /id is not editable/);
  assert.match(operationProblem(modify({...placeFeature(), id: 'way/9'}), rules, levels), /feature id is not editable/);
  assert.match(operationProblem(modify({...placeFeature(), foo: 1}), rules, levels), /feature foo is not editable/);
  const deletion = {...modify(placeFeature()), operation: 'delete'};
  assert.match(operationProblem(deletion, rules, levels), /a deletion has no after state/);
  const unlisted = {
    type: 'Feature',
    properties: {kind: 'not-a-kind'},
    geometry: {type: 'Polygon', coordinates: [square]}
  };
  const inspectOnly = {
    filename: 'land.geojson',
    operation: 'modify',
    reference: {featureIndex: 0},
    before: unlisted,
    after: {...unlisted, properties: {kind: 'not-a-kind', name: 'Renamed'}}
  };
  assert.match(operationProblem(inspectOnly, rules, levels), /inspect-only/);
  const added = {
    filename: 'places.geojson',
    operation: 'add',
    reference: {localId: 'way/9'},
    before: null,
    after: placeFeature()
  };
  assert.match(operationProblem(added, rules, levels), /needs a local ID/);
  const fabricated = {...added, reference: {localId: 'local:1'}};
  assert.match(operationProblem(fabricated, rules, levels), /must not claim entityId/);
  const localPlace = placeFeature();
  delete localPlace.properties.entityId;
  delete localPlace.properties.entityVersion;
  delete localPlace.properties.sourceMemberships;
  localPlace.properties.id = 'local:1';
  const ownId = {...fabricated, after: localPlace};
  assert.match(operationProblem(ownId, rules, levels), /must have source "Local correction"/);
  const localSource = {...ownId, after: {...localPlace, properties: {...localPlace.properties, source: rules.localPlaceSource}}};
  assert.equal(operationProblem(localSource, rules, levels), null, 'listed place facts stay editable');
});

test('import refuses duplicate references', async () => {
  const sources = sourcesWith({'places.geojson': [placeFeature()]});
  const session = new EditSession(sources);
  session.recordEdit('places.geojson', '0', renamed(placeFeature(), 'Renamed'));
  const changeset = await buildChangeset(session, sources, envelope);
  changeset.operations.push(structuredClone(changeset.operations[0]));
  await assert.rejects(
    importChangeset(changeset, new EditSession(sources), sources, rules, levels),
    /two operations target the same feature/
  );
});

test('removing every corner of a ring is reported, not thrown', () => {
  let polygon = {type: 'Polygon', coordinates: [square]};
  const firstCorner = {ringIndex: 0, vertexIndex: 0};
  for (let removed = 0; removed < 4; removed += 1) polygon = removeVertex(polygon, firstCorner);
  assert.deepEqual(polygon.coordinates[0], []);
  assert.match(ringProblem(polygon.coordinates[0]), /three corners/);
});

test('a footprint or label edit that breaks their join is reported, without rewriting either file', () => {
  const sources = sourcesWith({'buildings.geojson': [footprintFeature()], 'building-labels.geojson': [labelFeature()]});
  const session = new EditSession(sources);
  assert.deepEqual(labelJoinProblems(session), []);
  const moved = {...footprintFeature(), geometry: translateGeometry(footprintFeature().geometry, 0.01, 0)};
  session.recordEdit('buildings.geojson', '0', moved);
  const [problem] = labelJoinProblems(session);
  assert.equal(problem.filename, 'building-labels.geojson');
  assert.match(problem.message, /outside its building 0/);
  assert.deepEqual(session.changedFiles(), ['buildings.geojson']);
  const followingLabel = {...labelFeature(), geometry: translateGeometry(labelFeature().geometry, 0.01, 0)};
  session.recordEdit('building-labels.geojson', '0', followingLabel);
  assert.deepEqual(labelJoinProblems(session), []);
  session.recordEdit('building-labels.geojson', 'local:second', followingLabel);
  assert.match(labelJoinProblems(session)[0].message, /has two addresses/);
});

test('a label keeps its building when another building is deleted, and is reported when its own is', () => {
  const other = {...footprintFeature(), properties: {kind: 'building', entityId: 'way/2'}};
  const label = {...labelFeature(), properties: {...labelFeature().properties, footprintIndex: 1}};
  const sources = sourcesWith({
    'buildings.geojson': [other, footprintFeature()],
    'building-labels.geojson': [label]
  });
  const session = new EditSession(sources);
  session.recordEdits('buildings', [{filename: 'buildings.geojson', key: '0', after: null}]);
  assert.deepEqual(labelJoinProblems(session), []);
  session.recordEdits('buildings', [{filename: 'buildings.geojson', key: '1', after: null}]);
  assert.match(labelJoinProblems(session)[0].message, /has no building/);
});

test('a label inside a hole is outside its footprint', () => {
  const hole = [
    [19.2502, 42.4402],
    [19.2508, 42.4402],
    [19.2508, 42.4408],
    [19.2502, 42.4408],
    [19.2502, 42.4402]
  ];
  assert.equal(pointInsidePolygon([19.2505, 42.4405], [square]), true);
  assert.equal(pointInsidePolygon([19.2505, 42.4405], [square, hole]), false);
  assert.equal(pointInsidePolygon([19.3, 42.4405], [square]), false);
});
