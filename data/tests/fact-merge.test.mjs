import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeOperation, sameValue} from '../tools/fact-merge.mjs';

const feature = (properties, geometry = null) => ({type: 'Feature', geometry, properties});
const clone = value => structuredClone(value);

function modify(before, after, current, options = {}) {
  return mergeOperation({operation: 'modify', before, after, current, ...options});
}

test('independent facts of one object combine across two reviewed changes', () => {
  const before = feature({name: 'Old name', height: 10, kind: 'building'});
  const firstAfter = feature({name: 'New name', height: 10, kind: 'building'});
  const secondAfter = feature({name: 'Old name', height: 20, kind: 'building'});
  const first = modify(before, firstAfter, before);
  const second = modify(before, secondAfter, first.feature);
  assert.deepEqual(second.conflicts, []);
  assert.deepEqual(second.feature.properties, {name: 'New name', height: 20, kind: 'building'});
});

test('independent source POI role facts remain separately mergeable', () => {
  const before = feature({kind: 'place', name: 'Old name', amenity: 'cafe', tourism: 'museum'});
  const amenityAfter = feature({...before.properties, amenity: 'restaurant'});
  const tourismAfter = feature({...before.properties, tourism: 'artwork'});

  const amenityMerge = modify(before, amenityAfter, before);
  const tourismMerge = modify(before, tourismAfter, amenityMerge.feature);

  assert.deepEqual(tourismMerge.conflicts, []);
  assert.deepEqual(tourismMerge.feature.properties, {
    kind: 'place',
    name: 'Old name',
    amenity: 'restaurant',
    tourism: 'artwork'
  });
});

test('the same fact changed by two local edits is a conflict and keeps the current value', () => {
  const before = feature({name: 'Old name', height: 10});
  const firstAfter = feature({name: 'First name', height: 10});
  const secondAfter = feature({name: 'Second name', height: 10});
  const first = modify(before, firstAfter, before);
  const second = modify(before, secondAfter, first.feature);
  assert.deepEqual(second.conflicts, [{code: 'competing-local-change', path: 'name'}]);
  assert.equal(second.feature.properties.name, 'First name');
});

test('a nested object property is one fact and competing changes keep the current object', () => {
  const before = feature({address: {street: 'First Street', houseNumber: '10'}});
  const after = feature({address: {street: 'First Street', houseNumber: '12'}});
  const current = feature({address: {street: 'Second Street', houseNumber: '10'}});
  const merged = modify(before, after, current);
  assert.deepEqual(merged.conflicts, [{code: 'competing-local-change', path: 'address'}]);
  assert.deepEqual(merged.feature.properties.address, current.properties.address);
  assert.equal(merged.applied, false);
});

test('geometry type and coordinates are one fact and a local conflict keeps current geometry', () => {
  const before = feature({}, {type: 'Point', coordinates: [19.25, 42.43]});
  const after = feature({}, {
    type: 'Polygon',
    coordinates: [[[19.25, 42.43], [19.26, 42.43], [19.26, 42.44], [19.25, 42.43]]]
  });
  const current = feature({}, {type: 'Point', coordinates: [19.27, 42.43]});
  const merged = modify(before, after, current);
  assert.deepEqual(merged.conflicts, [{code: 'competing-local-change', path: 'geometry'}]);
  assert.deepEqual(merged.feature.geometry, current.geometry);
  assert.equal(merged.applied, false);
});

test('a current object already equal to the reviewed value is a no-op', () => {
  const before = feature({address: {street: 'First Street'}}, {type: 'Point', coordinates: [19.25, 42.43]});
  const after = feature(
    {address: {street: 'Second Street'}},
    {type: 'LineString', coordinates: [[19.25, 42.43], [19.26, 42.43]]}
  );
  const merged = modify(before, after, clone(after));
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.warnings, []);
  assert.equal(merged.applied, false);
});

test('object key order is serialization, so an unchanged fact is not a competing change', () => {
  const before = feature({name: 'Old', height: 10});
  const after = feature({height: 10, name: 'New'});
  const current = feature({height: 10, name: 'Old'});
  assert.equal(sameValue(before, current), true);
  const merged = modify(before, after, current);
  assert.deepEqual(merged.conflicts, []);
  assert.equal(merged.feature.properties.name, 'New');
});

test('facts the reviewed change did not touch keep their refreshed upstream value', () => {
  const before = feature({name: 'Old', population: 100, kind: 'settlement'});
  const after = feature({name: 'Reviewed', population: 100, kind: 'settlement'});
  const current = feature({name: 'Old', population: 250, kind: 'settlement'});
  const merged = modify(before, after, current);
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.feature.properties, {name: 'Reviewed', population: 250, kind: 'settlement'});
});

test('an upstream change to the same fact is a warning, and the reviewed value wins', () => {
  const before = feature({name: 'Old'});
  const after = feature({name: 'Reviewed'});
  const current = feature({name: 'Upstream'});
  const merged = modify(before, after, current, {mode: 'upstream'});
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.warnings, [{code: 'editor-wins-over-upstream-change', path: 'name'}]);
  assert.equal(merged.feature.properties.name, 'Reviewed');
});

test('an object deleted upstream is kept with the reviewed facts and a warning', () => {
  const before = feature({name: 'Old'});
  const after = feature({name: 'Reviewed'});
  const merged = modify(before, after, null, {mode: 'upstream'});
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.warnings, [{code: 'editor-wins-over-upstream-deletion', path: 'name'}]);
  assert.deepEqual(merged.feature, after);
});

test('a no-op modification does not resurrect an object deleted upstream', () => {
  const unchanged = feature({name: 'Same'});
  const merged = modify(unchanged, clone(unchanged), null, {mode: 'upstream'});
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.warnings, []);
  assert.equal(merged.feature, null);
  assert.equal(merged.applied, false);
});

test('metadata-only drift is not a competing deletion edit', () => {
  const before = feature({entityId: 'way/10', entityVersion: 1, name: 'Old'});
  const current = feature({
    entityId: 'way/10',
    entityVersion: 2,
    sourceMemberships: [{sourceEntityId: 'way/10', sourceEntityVersion: 2}],
    name: 'Old'
  });
  const merged = mergeOperation({operation: 'delete', before, current, mode: 'upstream'});
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.warnings, []);
  assert.equal(merged.feature, null);
  assert.equal(merged.applied, true);
});

test('a replayed add keeps current lineage while the reviewed domain fact wins', () => {
  const current = feature({
    entityId: 'local:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    entityVersion: 'sha256:current',
    sourceMemberships: [{sourceEntityId: 'epodgorica:23', sourceEntityVersion: 'sha256:source'}],
    name: 'Upstream'
  });
  const after = feature({
    entityId: current.properties.entityId,
    entityVersion: 'sha256:reviewed',
    sourceMemberships: [],
    name: 'Reviewed'
  });
  const merged = mergeOperation({operation: 'add', after, current, mode: 'upstream'});
  assert.deepEqual(merged.conflicts, []);
  assert.equal(merged.applied, true);
  assert.equal(merged.feature.properties.entityId, current.properties.entityId);
  assert.deepEqual(merged.feature.properties.sourceMemberships, current.properties.sourceMemberships);
  assert.equal(merged.feature.properties.name, 'Reviewed');
});

test('a replayed add reports the changed domain facts when an upstream object collides', () => {
  const current = feature({name: 'Upstream', kind: 'cafe'});
  const after = feature({name: 'Reviewed', kind: 'cafe'});

  const merged = mergeOperation({operation: 'add', after, current, mode: 'upstream'});

  assert.deepEqual(merged.warnings, [{
    code: 'editor-object-wins-over-upstream-object',
    path: 'name'
  }]);
});

test('a locally missing target conflicts without applying the reviewed modification', () => {
  const before = feature({name: 'Old'});
  const after = feature({name: 'Reviewed'});
  const merged = modify(before, after, null);
  assert.deepEqual(merged.conflicts, [{code: 'object-missing', path: 'object'}]);
  assert.equal(merged.feature, null);
  assert.equal(merged.applied, false);
});

test('a local deletion stays deleted when upstream changed the object, with a warning', () => {
  const before = feature({name: 'Old'});
  const current = feature({name: 'Upstream'});
  const merged = mergeOperation({operation: 'delete', before, current, mode: 'upstream'});
  assert.equal(merged.feature, null);
  assert.deepEqual(merged.warnings, [{code: 'editor-deletion-wins-over-upstream-change', path: 'object'}]);
});

test('a local deletion competing with another local change is a conflict', () => {
  const before = feature({name: 'Old'});
  const current = feature({name: 'First reviewed'});
  const merged = mergeOperation({operation: 'delete', before, current});
  assert.equal(merged.feature, current);
  assert.deepEqual(merged.conflicts, [{code: 'competing-local-change', path: 'object'}]);
});

test('a route rename preserves the entire untouched directions property after a refresh', () => {
  const directions = [
    {entityId: 'direction:1', headsign: 'Centre', stops: ['stop:a', 'stop:b']},
    {entityId: 'direction:2', headsign: 'Station', stops: ['stop:b', 'stop:a']}
  ];
  const before = feature({entityId: 'route:20', name: 'Old route', directions});
  const after = feature({entityId: 'route:20', name: 'Reviewed route', directions});
  const reordered = [clone(directions[1]), clone(directions[0])];
  const current = feature({entityId: 'route:20', name: 'Old route', directions: reordered});
  const merged = modify(before, after, current);
  assert.deepEqual(merged.conflicts, []);
  assert.equal(merged.feature.properties.name, 'Reviewed route');
  assert.deepEqual(merged.feature.properties.directions, reordered);
});

test('a refreshed transit direction list conflicts as one ordered top-level fact', () => {
  // The contract treats this ordered array as one fact, not as records to merge by entity ID.
  const variants = [
    {entityId: 'variant:1', stops: ['stop:a', 'stop:b', 'stop:a']},
    {entityId: 'variant:2', stops: ['stop:a', 'stop:c']}
  ];
  const directions = [
    {entityId: 'direction:1', headsign: 'Centre', variants},
    {entityId: 'direction:2', headsign: 'Station', variants: [variants[0]]}
  ];
  const before = feature({entityId: 'route:20', name: 'Route', directions});
  const editedDirections = clone(directions);
  editedDirections[0].variants[1].stops = ['stop:a', 'stop:c', 'stop:a'];
  const after = feature({entityId: 'route:20', name: 'Route', directions: editedDirections});
  const refreshedDirections = [clone(directions[1]), clone(directions[0])];
  refreshedDirections[1].variants = [clone(variants[1]), clone(variants[0])];
  const current = feature({entityId: 'route:20', name: 'Route', directions: refreshedDirections});
  const merged = modify(before, after, current);
  assert.deepEqual(merged.conflicts, [{code: 'competing-local-change', path: 'directions'}]);
  assert.deepEqual(merged.feature.properties.directions, refreshedDirections);
  assert.equal(merged.applied, false);
});

test('a variant ordered stops array is one fact and competing edits keep the current list', () => {
  const before = feature({entityId: 'variant:1', stops: ['stop:a', 'stop:b', 'stop:a']});
  const after = feature({entityId: 'variant:1', stops: ['stop:a', 'stop:c', 'stop:a']});
  const current = feature({entityId: 'variant:1', stops: ['stop:a', 'stop:b', 'stop:c', 'stop:a']});
  const merged = modify(before, after, current);
  assert.deepEqual(merged.conflicts, [{code: 'competing-local-change', path: 'stops'}]);
  assert.deepEqual(merged.feature.properties.stops, current.properties.stops);
});

test('a domain edit preserves current identity and lineage metadata', () => {
  const before = feature({
    entityId: 'way/10',
    entityVersion: 'sha256:before',
    entityPart: 0,
    sourceMemberships: [{sourceEntityId: 'way/10', sourceEntityVersion: '1'}],
    stopId: 'stop:before',
    name: 'Old'
  });
  const after = feature({...before.properties, name: 'Reviewed'});
  const current = feature({
    ...before.properties,
    entityVersion: 'sha256:current',
    entityPart: 1,
    sourceMemberships: [{sourceEntityId: 'way/10', sourceEntityVersion: '2'}],
    stopId: 'stop:current'
  });
  const merged = modify(before, after, current, {mode: 'upstream'});
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.warnings, []);
  assert.deepEqual(merged.feature.properties, {...current.properties, name: 'Reviewed'});
});

test('a reviewed edit cannot change reserved metadata even in upstream mode', () => {
  const before = feature({
    entityId: 'way/10',
    entityVersion: 'sha256:before',
    entityPart: 0,
    sourceMemberships: [{sourceEntityId: 'way/10', sourceEntityVersion: '1'}],
    stopId: 'stop:before',
    name: 'Old'
  });
  const current = clone(before);
  const attempts = [
    ['entityId', 'way/11'],
    ['entityVersion', 'sha256:edited'],
    ['entityPart', 1],
    ['sourceMemberships', []],
    ['stopId', 'stop:edited']
  ];
  for (const [field, value] of attempts) {
    const after = feature({...before.properties, [field]: value, name: 'Reviewed'});
    assert.throws(
      () => modify(before, after, current, {mode: 'upstream'}),
      new RegExp(`${field} is reserved metadata`)
    );
  }
});

test('an add inserts a new object and an identical existing object is a no-op', () => {
  const after = feature({name: 'New'});
  const inserted = mergeOperation({operation: 'add', after});
  assert.equal(inserted.feature, after);
  assert.equal(inserted.applied, true);
  const unchanged = mergeOperation({operation: 'add', after, current: clone(after)});
  assert.deepEqual(unchanged.conflicts, []);
  assert.equal(unchanged.applied, false);
});

test('a competing local add keeps the current object and reports an object conflict', () => {
  const after = feature({name: 'Reviewed'});
  const current = feature({name: 'Current'});
  const merged = mergeOperation({operation: 'add', after, current});
  assert.deepEqual(merged.conflicts, [{code: 'competing-local-change', path: 'object'}]);
  assert.equal(merged.feature, current);
  assert.equal(merged.applied, false);
});
