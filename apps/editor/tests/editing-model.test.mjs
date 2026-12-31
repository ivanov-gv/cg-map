import test from 'node:test';
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import {buildChangeset, importChangeset, materializedLayer} from '../src/editing/changeset.js';
import {crossFileProblems} from '../src/editing/cross-file-checks.js';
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
  objectRule,
  operationProblem,
  propertyProblem,
  validateLayerRules
} from '../src/layers/shared/layer-rules.js';
import {pinnedRules as rules} from './pinned-rules.mjs';
import {areaOf, lineOf, pointAt, sessionWith, sourceFeature} from './session-support.mjs';

const readContract = name =>
  JSON.parse(fileSystem.readFileSync(new URL(import.meta.resolve(`@ivanov-gv/map-contracts/${name}`))));
const geometryCases = readContract('fixtures/editor-geometry-cases.json');

const square = [
  [19.25, 42.44],
  [19.251, 42.44],
  [19.251, 42.441],
  [19.25, 42.441],
  [19.25, 42.44]
];
const placeFeature = (name = 'Cafe', entityId = 'node/1') =>
  sourceFeature(entityId, {kind: 'place', amenity: 'cafe', name, wikidata: 'Q1'}, pointAt([19.25, 42.44]));
const footprintFeature = (entityId = 'way/1', properties = {}) =>
  sourceFeature(entityId, {kind: 'building', building: 'yes', ...properties}, {type: 'Polygon', coordinates: [square]});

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
  assert.throws(() => validateLayerRules({...rules, version: 2}, []), /Unsupported editing rules/);
  assert.equal(validateLayerRules(rules, ['places.geojson']), rules);
});

test('invalid details are refused by the rules of their file', () => {
  const rule = rules.layers['places.geojson'];
  const problemWith = properties => {
    const place = placeFeature();
    return featureProblem({...place, properties: {...place.properties, ...properties}}, rule);
  };
  assert.equal(problemWith({}), null);
  assert.match(problemWith({name: '  '}), /name must be nonempty/);
  assert.match(problemWith({wheelchair: 'maybe'}), /wheelchair is not an allowed value/);
  assert.match(problemWith({kind: undefined}), /kind is required/);
  assert.match(problemWith({amenity: undefined}), /one of amenity, .* is required/);
  assert.match(problemWith({highway: 'crossing'}), /highway is not an allowed value/);
});

test('visibility overrides outside the contract range are refused', () => {
  const rule = rules.layers['buildings.geojson'];
  assert.match(featureProblem(footprintFeature('way/1', {visibilityOverride: 99}), rule), /visibilityOverride is above 5/);
  assert.equal(featureProblem(footprintFeature('way/1', {visibilityOverride: 2}), rule), null);
  const address = sourceFeature('node/2', {kind: 'address', 'addr:housenumber': '2', visibilityOverride: 2}, pointAt(square[0]));
  assert.match(featureProblem(address, rule), /visibilityOverride is not allowed for address/);
  assert.notEqual(featureProblem({...footprintFeature(), geometry: pointAt([19, 42])}, rule), null);
});

test('files and kinds outside the rules stay inspect-only, with a reason', () => {
  assert.match(layerLockReason({operations: [], readOnlyReason: 'Change it through the transit import.'}), /transit import/);
  assert.equal(layerLockReason(rules.layers['places.geojson']), null);
  const outline = {type: 'Polygon', coordinates: [square]};
  const capabilitiesOf = (filename, kind) =>
    featureCapabilities(sourceFeature('way/1', {kind}, outline), rules.layers[filename]);

  const country = capabilitiesOf('administrative.geojson', 'country');
  assert.equal(country.canModify, true, 'the country can be renamed and its border moved');
  assert.equal(country.canReshape, true);
  assert.equal(country.canDelete, false);

  const unlisted = capabilitiesOf('green-areas.geojson', 'not-a-kind');
  assert.equal(unlisted.canModify, false);
  assert.match(unlisted.lockReason, /inspect-only/);

  const park = capabilitiesOf('green-areas.geojson', 'park');
  assert.equal(park.canModify, true);
  assert.equal(park.canDelete, true);
});

test('a kind with limits allows only what they list', () => {
  const fileRule = {
    ...rules.layers['administrative.geojson'],
    limitedKinds: {country: {operations: ['modify'], geometry: false, properties: ['name']}}
  };
  const country = sourceFeature('relation/1', {kind: 'country', name: 'Old', population: 5}, areaOf(...square.slice(0, 3)));
  const modify = after =>
    operationProblem(
      {filename: 'administrative.geojson', operation: 'modify', reference: {entityId: 'relation/1'}, before: country, after},
      {...rules, layers: {'administrative.geojson': fileRule}}
    );
  assert.equal(modify(renamed(country, 'New')), null);
  assert.match(modify({...country, geometry: translateGeometry(country.geometry, 0.1, 0)}), /geometry is not editable/);
  assert.match(modify({...country, properties: {...country.properties, population: 6}}), /population is not editable/);
  assert.equal(featureCapabilities(country, fileRule).canReshape, false);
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
  const changeset = await buildChangeset(session, sources, envelope, rules);
  assert.equal(changeset.version, 3);
  assert.deepEqual(changeset.bases, {'places.geojson': 'a'.repeat(64)});
  assert.deepEqual(changeset.operations[0].reference, {entityId: 'node/1'});
  assert.equal('fieldItems' in changeset, false);
  assert.match(changeset.operations[0].beforeFingerprint, /^[a-f0-9]{64}$/);
  assert.equal(changeset.operations[0].before.properties.name, 'Cafe');
  const resumed = new EditSession(sources);
  await importChangeset(changeset, resumed, sources, rules);
  assert.equal(resumed.workingEntries('places.geojson')[0].feature.properties.name, 'Renamed');
  assert.deepEqual(materializedLayer(resumed, 'places.geojson').features[0].properties.name, 'Renamed');
  resumed.undo('places');
  assert.equal(resumed.hasChanges(), false, 'an import can be taken back on its layer');
});

test('a changeset of an older version is refused, because it names objects by their place in retired files', async () => {
  const sources = sourcesWith({'places.geojson': [placeFeature()]});
  const session = new EditSession(sources);
  session.recordEdit('places.geojson', '0', renamed(placeFeature(), 'Renamed'));
  const changeset = await buildChangeset(session, sources, envelope, rules);
  for (const version of [1, 2, 4]) {
    const desk = new EditSession(sources);
    await assert.rejects(importChangeset({...changeset, version}, desk, sources, rules), /unsupported changeset version/);
    assert.equal(desk.hasChanges(), false);
  }
});

test('an import over several layers is taken back and made again as a whole', async () => {
  const road = (entityId, kind) =>
    sourceFeature(entityId, {kind, startNode: 'node/7', endNode: 'node/8'}, lineOf(...square.slice(0, 2)));
  const sources = sourcesWith({
    'buildings.geojson': [footprintFeature()],
    'roads.geojson': [road('way/2', 'residential'), road('way/3', 'path')]
  });
  const session = new EditSession(sources);
  const move = feature => ({...feature, geometry: translateGeometry(feature.geometry, 0.0001, 0)});
  session.recordEdit('buildings.geojson', '0', move(footprintFeature()));
  session.recordEdit('roads.geojson', '0', move(sources.get('roads.geojson').collection.features[0]));
  const changeset = await buildChangeset(session, sources, envelope, rules);
  const desk = new EditSession(sources);
  await importChangeset(changeset, desk, sources, rules);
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
  const changeset = await buildChangeset(session, sources, envelope, rules);
  const fresh = () => new EditSession(sources);
  const refuses = async (tampered, pattern) => {
    const target = fresh();
    await assert.rejects(importChangeset(tampered, target, sources, rules), pattern);
    assert.deepEqual(target.changedFiles(), []);
  };
  const changedBase = sourcesWith({'places.geojson': [placeFeature()]});
  changedBase.get('places.geojson').metadata.sha256 = 'b'.repeat(64);
  const rebased = new EditSession(changedBase);
  await importChangeset(changeset, rebased, changedBase, rules);
  assert.equal(rebased.workingEntries('places.geojson')[0].feature.properties.name, 'Renamed');
  const positional = structuredClone(changeset);
  positional.operations[0].reference = {featureIndex: 0};
  await refuses(positional, /must name its object by a stable ID/);
  const unknown = structuredClone(changeset);
  unknown.operations[0].reference = {entityId: 'node/404'};
  await refuses(unknown, /node\/404 does not exist in this snapshot/);
  const mismatched = structuredClone(changeset);
  mismatched.operations[0].beforeFingerprint = 'c'.repeat(64);
  await refuses(mismatched, /has changed/);
  const invalid = structuredClone(changeset);
  invalid.operations[0].after.properties.name = ' ';
  await refuses(invalid, /nonempty/);
  await assert.rejects(importChangeset(changeset, session, sources, rules), /export or discard/);
});

test('the work of two devices comes together unless both changed one object', async () => {
  const sources = sourcesWith({'places.geojson': [placeFeature(), placeFeature('Library', 'node/2')]});
  const exportOf = async key => {
    const device = new EditSession(sources);
    device.recordEdit('places.geojson', key, renamed(device.baseFeature('places.geojson', key), `From ${key}`));
    return buildChangeset(device, sources, envelope, rules);
  };
  const desk = new EditSession(sources);
  await importChangeset(await exportOf('0'), desk, sources, rules);
  await importChangeset(await exportOf('1'), desk, sources, rules);
  assert.equal(desk.changeCount(), 2);
  await assert.rejects(importChangeset(await exportOf('1'), desk, sources, rules), /changed here too/);
});

test('a v3 reference still finds its entity after another entity is removed', async () => {
  const identified = number => placeFeature('Cafe', `node/${number}`);
  const sources = sourcesWith({'places.geojson': [identified(1), identified(2)]});
  const session = new EditSession(sources);
  session.recordEdit('places.geojson', '1', renamed(identified(2), 'Renamed'));
  const changeset = await buildChangeset(session, sources, envelope, rules);
  assert.deepEqual(changeset.operations[0].reference, {entityId: 'node/2'});
  const refreshed = sourcesWith({'places.geojson': [identified(2)]});
  refreshed.get('places.geojson').metadata.sha256 = 'b'.repeat(64);
  const resumed = new EditSession(refreshed);
  await importChangeset(changeset, resumed, refreshed, rules);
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
    ['{"version":1,"files":{}}', /unsupported format/]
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
  assert.throws(() => commands.recordEdits([rename]), /Roads & paths cannot change Place objects/);
  assert.equal(commands.undo(), null, 'another layer has its own history');
  assert.deepEqual(session.changedFiles(), ['places.geojson']);
});

test('field items travel with the changeset, and a broken one is refused before anything is recorded', async () => {
  const sources = sourcesWith({'places.geojson': [placeFeature()]});
  const session = new EditSession(sources);
  const mark = newDeletionMark({filename: 'places.geojson', key: '0', feature: placeFeature()}, 'Cafe', 'places');
  session.saveFieldItem(mark);
  session.recordEdit('places.geojson', '0', renamed(placeFeature(), 'Renamed'));
  const changeset = await buildChangeset(session, sources, envelope, rules);
  assert.equal(changeset.operations.length, 1);
  assert.deepEqual(changeset.fieldItems, [mark]);

  const desk = new EditSession(sources);
  await importChangeset({...changeset, operations: [], bases: {}}, desk, sources, rules);
  assert.deepEqual(desk.fieldItems(), [mark]);

  const resumed = new EditSession(sources);
  resumed.restoreDraft(session.exportDraft());
  assert.deepEqual(resumed.fieldItems(), [mark]);

  const refuses = async (item, pattern) => {
    const target = new EditSession(sources);
    await assert.rejects(importChangeset({...changeset, fieldItems: [item]}, target, sources, rules), pattern);
    assert.equal(target.hasChanges(), false);
  };
  await refuses({...mark, type: 'sketch', what: 'Park', geometry: null}, /needs what it is and a shape/);
  await refuses({...mark, type: 'shopping'}, /unsupported field item/);
});

// The shared cases are older than the canonical files. Those about facts that these files still have must hold here too;
// the house numbers are now facts of an address.
const canonicalFacts = {
  'building-labels.geojson': {filename: 'buildings.geojson', properties: {kind: 'address', buildingEntityId: 'way/1'}},
  'canyon-rims.geojson': {filename: 'canyon-rims.geojson', properties: {kind: 'canyon-rim', method: 'editor-drawn'}},
  'roads.geojson': {filename: 'roads.geojson', properties: {startNode: 'node/1', endNode: 'node/2'}}
};
const isAboutCanonicalFacts = ({filename, properties}) => {
  const canonical = canonicalFacts[filename];
  return canonical && Object.keys(properties).every(name => rules.layers[canonical.filename].properties[name]);
};
const roadLine = lineOf(square[0], square[1]);
const geometryOfFile = {'buildings.geojson': pointAt(square[0]), 'canyon-rims.geojson': roadLine, 'roads.geojson': roadLine};
const propertyCases = readContract('fixtures/editor-property-cases.json').cases.filter(isAboutCanonicalFacts);
for (const {name, filename, properties, previous, isValid} of propertyCases) {
  test(`shared property case: ${name}`, () => {
    const canonical = canonicalFacts[filename];
    const featureWith = facts => sourceFeature('way/9', {...canonical.properties, ...facts}, geometryOfFile[canonical.filename]);
    const feature = featureWith({...previous, ...properties});
    const rule = objectRule(rules.layers[canonical.filename], feature);
    assert.equal(propertyProblem(feature, rule, previous ? featureWith(previous) : null) === null, isValid);
  });
}

const roleCases = readContract('fixtures/v6-role-geometry-cases.json');
const shapes = {Point: pointAt(square[0]), LineString: roadLine, Polygon: {type: 'Polygon', coordinates: [square]}};
const localId = 'local:11111111-2222-4333-8444-555555555555';
// Whether the editor would let someone add such an object.
function additionProblem({schema, properties, geometry}) {
  const filename = schema.replace(/(-v2)?\.schema\.json$/, '.geojson');
  const after = {type: 'Feature', properties: {...properties, entityId: localId}, geometry: shapes[geometry]};
  return operationProblem({filename, operation: 'add', reference: {localId}, before: null, after}, rules);
}
for (const [isValid, cases] of [[true, roleCases.valid], [false, roleCases.invalid]]) {
  for (const roleCase of cases) {
    test(`shared role case: ${roleCase.name}`, () => assert.equal(additionProblem(roleCase) === null, isValid));
  }
}

for (const {name, rings, isValid} of geometryCases.polygons) {
  test(`shared polygon case: ${name}`, () => assert.equal(polygonProblem(rings) === null, isValid));
}

test('source geometry left as it was is not judged again, so a flawed footprint can still be repaired', () => {
  const repeatedCorner = [square[0], square[1], square[1], square[2], square[3], square[0]];
  const flawed = {...footprintFeature(), geometry: {type: 'Polygon', coordinates: [repeatedCorner]}};
  const rule = rules.layers['buildings.geojson'];
  assert.equal(featureProblem(flawed, rule, flawed), null);
  assert.match(featureProblem(flawed, rule, footprintFeature()), /repeats a corner/);
  assert.equal(featureProblem(footprintFeature(), rule, flawed), null);
});

test('identifier lists take the IDs that their pinned pattern allows', () => {
  const problemOf = viaNodes => {
    const facts = {kind: 'restriction', restriction: 'no_left_turn', from: 'way/1', to: 'way/2', viaNodes};
    const restriction = sourceFeature('relation/5', facts);
    return featureProblem(restriction, rules.layers['roads.geojson']);
  };
  assert.equal(problemOf(['node/301', localId]), null);
  assert.match(problemOf(['unknown']), /viaNodes must be a list/);
});

// Bug: a fact of the old kind was taken out with it, and the importer refused the file because the source still states it.
test('a kind that may not have what the source says is refused, even with that fact taken out', () => {
  const outline = {type: 'Polygon', coordinates: [square]};
  const wideRiver = sourceFeature('way/7', {kind: 'river', riverEntityId: 'way/8'}, outline);
  const change = {filename: 'surface.geojson', operation: 'modify', reference: {entityId: 'way/7'}, before: wideRiver};
  const problemOf = properties => operationProblem({...change, after: sourceFeature('way/7', properties, outline)}, rules);
  assert.equal(problemOf({kind: 'canal', riverEntityId: 'way/8'}), null);
  assert.equal(problemOf({kind: 'river'}), null);
  assert.match(problemOf({kind: 'lake'}), /the source has riverEntityId, which is not allowed for lake/);
});

test('an operation that breaks identity or the rules is refused like the importer refuses it', () => {
  const modify = after => ({
    filename: 'places.geojson',
    operation: 'modify',
    reference: {entityId: 'node/1'},
    before: placeFeature(),
    after
  });
  const withProperties = properties => ({...placeFeature(), properties: {...placeFeature().properties, ...properties}});
  assert.equal(operationProblem(modify(renamed(placeFeature(), 'Fine')), rules), null);
  assert.match(operationProblem(modify(withProperties({invented: 'x'})), rules), /invented is not editable/);
  assert.match(operationProblem(modify(withProperties({entityId: 'way/9'})), rules), /entityId is not editable/);
  assert.match(operationProblem(modify(withProperties({entityVersion: 2})), rules), /entityVersion is not editable/);
  assert.match(operationProblem(modify({...placeFeature(), id: 'way/9'}), rules), /feature id is not editable/);
  assert.match(operationProblem(modify({...placeFeature(), foo: 1}), rules), /feature foo is not editable/);
  const ditchArea = sourceFeature('way/7', {kind: 'lake', name: 'Lake'}, {type: 'Polygon', coordinates: [square]});
  const asDitch = {...ditchArea, properties: {...ditchArea.properties, kind: 'ditch'}};
  const kindChange = {...modify(placeFeature()), filename: 'surface.geojson', before: ditchArea, after: asDitch};
  assert.match(operationProblem(kindChange, rules), /Polygon geometry is not editable/);
  const deletion = {...modify(placeFeature()), operation: 'delete'};
  assert.match(operationProblem(deletion, rules), /a deletion has no after state/);
  const unlisted = sourceFeature('way/8', {kind: 'not-a-kind'}, {type: 'Polygon', coordinates: [square]});
  const inspectOnly = {
    filename: 'green-areas.geojson',
    operation: 'modify',
    reference: {entityId: 'way/8'},
    before: unlisted,
    after: renamed(unlisted, 'Renamed')
  };
  assert.match(operationProblem(inspectOnly, rules), /inspect-only/);
  const added = {
    filename: 'places.geojson',
    operation: 'add',
    reference: {localId: 'way/9'},
    before: null,
    after: placeFeature()
  };
  assert.match(operationProblem(added, rules), /needs a local ID/);
  const addedAs = (properties, fields = {}) =>
    operationProblem({...added, reference: {localId}, after: {...placeFeature(), ...fields, properties}}, rules);
  const ownFacts = {entityId: localId, kind: 'place', amenity: 'cafe', name: 'Cafe'};
  assert.match(addedAs({...ownFacts, entityId: 'node/1'}), /must use its local ID/);
  assert.match(addedAs({...ownFacts, entityVersion: 1}), /must not claim entityVersion/);
  assert.match(addedAs(ownFacts, {id: 'way/9'}), /must not claim a feature id/);
  const reserve = {entityId: localId, kind: 'protected-area', name: 'Reserve', osmTag: 'boundary=protected_area'};
  const addedReserve = {...added, filename: 'green-areas.geojson', reference: {localId}, after: {...placeFeature(), properties: reserve}};
  assert.match(operationProblem(addedReserve, rules), /must not claim osmTag/);
  assert.equal(addedAs(ownFacts), null);
});

test('import refuses duplicate references', async () => {
  const sources = sourcesWith({'places.geojson': [placeFeature()]});
  const session = new EditSession(sources);
  session.recordEdit('places.geojson', '0', renamed(placeFeature(), 'Renamed'));
  const changeset = await buildChangeset(session, sources, envelope, rules);
  changeset.operations.push(structuredClone(changeset.operations[0]));
  await assert.rejects(
    importChangeset(changeset, new EditSession(sources), sources, rules),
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

const entranceFeature = (entityId, buildingEntityId) =>
  sourceFeature(entityId, {kind: 'entrance', entrance: 'main', buildingEntityId}, pointAt(square[0]));

test('a link that lost its end is reported with the object that has it, without rewriting either', () => {
  const session = sessionWith({
    'buildings.geojson': [footprintFeature('way/1'), footprintFeature('way/2'), entranceFeature('node/3', 'way/2')]
  });
  assert.deepEqual(crossFileProblems(session, rules), []);
  session.recordEdit('buildings.geojson', '0', null);
  assert.deepEqual(crossFileProblems(session, rules), [], 'the entrance belongs to the other building');
  session.recordEdit('buildings.geojson', '1', null);
  const [problem, ...others] = crossFileProblems(session, rules);
  assert.deepEqual(others, []);
  assert.equal(problem.filename, 'buildings.geojson');
  assert.match(problem.message, /Entrance .* still belongs to way\/2, which is not there/);
  assert.equal(session.changeCount(), 2);
});

test('a link that an edit made to nothing, or to an object of another kind, is reported', () => {
  const session = sessionWith({
    'buildings.geojson': [footprintFeature('way/1'), entranceFeature('node/3', 'way/1')],
    'places.geojson': [placeFeature()]
  });
  const linked = buildingEntityId => ({
    ...placeFeature(),
    properties: {...placeFeature().properties, buildingEntityId}
  });
  session.recordEdit('places.geojson', '0', linked('way/1'));
  assert.deepEqual(crossFileProblems(session, rules), []);
  for (const wrongTarget of ['way/404', 'node/3']) {
    session.recordEdit('places.geojson', '0', linked(wrongTarget));
    assert.match(crossFileProblems(session, rules)[0].message, new RegExp(`Place Cafe: buildingEntityId leads to ${wrongTarget}`));
  }
});

test('a route that still stops at a deleted place is reported', () => {
  const stops = ['epodgorica:1', 'epodgorica:2'].map(entityId =>
    sourceFeature(entityId, {kind: 'place', highway: 'bus_stop', name: entityId}, pointAt(square[0]))
  );
  const variant = {
    type: 'Feature',
    recordKind: 'variant',
    geometry: null,
    properties: {entityId: 'relation/603', directionEntityId: 'relation/601', stops: ['epodgorica:1', 'epodgorica:2']}
  };
  const session = sessionWith({'places.geojson': stops, 'transit-routes.json': [variant]});
  session.recordEdit('places.geojson', '1', null);
  assert.match(crossFileProblems(session, rules)[0].message, /still belongs to epodgorica:2/);
});

test('a label left outside its own building is reported', () => {
  const building = footprintFeature('way/1', {labelPoint: [19.2505, 42.4405]});
  const session = sessionWith({'buildings.geojson': [building]});
  const moved = {...building, geometry: translateGeometry(building.geometry, 0.01, 0)};
  session.recordEdit('buildings.geojson', '0', moved);
  assert.match(crossFileProblems(session, rules)[0].message, /its label is outside of it/);
  const following = {...moved, properties: {...moved.properties, labelPoint: [19.2605, 42.4405]}};
  session.recordEdit('buildings.geojson', '0', following);
  assert.deepEqual(crossFileProblems(session, rules), []);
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
