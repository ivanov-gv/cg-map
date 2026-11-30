import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {coordinateResolutionDegrees, translateGeometry} from '../../geometry/geometry-editing.js';
import {pinnedContractsRoot} from '../../../tests/pinned-contracts.mjs';
import {behaviorOf, createBehaviorContext} from '../shared/layer-behaviors.js';
import {rulesForBundleVersion} from '../shared/layer-rules.js';
import {registerVersion5Behaviors} from '../shared/version5-behaviors.js';
import {previewLayersFromStyle} from '../../map-tools/basemap-layers.js';

registerVersion5Behaviors();

const buildingsFile = 'buildings.geojson';
const roadsFile = 'roads.geojson';
const contracts = JSON.parse(readFileSync(path.join(pinnedContractsRoot, 'editor-layers.json'), 'utf8'));
const editingRules = rulesForBundleVersion(contracts, 5);
const at = (east, north) => [19.26 + east * 0.0001, 42.44 + north * 0.0001];
const rounded = coordinate => coordinate.map(value => Math.round(value * 1e7) / 1e7);
const twoCoordinateStepsDegrees = coordinateResolutionDegrees * 2;
const scaledCoordinate = coordinate => coordinate.map(value => BigInt(Math.round(value * 1e7)));
const isOnSegmentExactly = (point, start, end) => {
  const [pointX, pointY] = scaledCoordinate(point);
  const [startX, startY] = scaledCoordinate(start);
  const [endX, endY] = scaledCoordinate(end);
  const crossProduct = (pointX - startX) * (endY - startY) - (pointY - startY) * (endX - startX);
  const isWithinBounds =
    pointX >= (startX < endX ? startX : endX) &&
    pointX <= (startX > endX ? startX : endX) &&
    pointY >= (startY < endY ? startY : endY) &&
    pointY <= (startY > endY ? startY : endY);
  return crossProduct === 0n && isWithinBounds;
};
const isOnOutlineExactly = (point, rings) =>
  rings.some(ring => ring.slice(1).some((end, index) => isOnSegmentExactly(point, ring[index], end)));
const ringOf = (west, south, size) => [
  at(west, south),
  at(west + size, south),
  at(west + size, south + size),
  at(west, south + size),
  at(west, south)
];
const polygonOf = (west, south, size) => ({type: 'Polygon', coordinates: [ringOf(west, south, size)]});
const featureOf = (entityId, properties, geometry) => ({
  type: 'Feature',
  properties: {entityId, ...properties},
  geometry
});
const buildingOf = (properties = {}, geometry = polygonOf(-3, 1, 2)) =>
  featureOf('way/1', {kind: 'building', building: 'yes', ...properties}, geometry);
const entranceOf = (properties = {}, coordinate = at(-2, 1)) =>
  featureOf('node/10', {kind: 'entrance', entrance: 'main', buildingEntityId: 'way/1', ...properties}, {
    type: 'Point',
    coordinates: coordinate
  });
const roadOf = () => featureOf('way/900', {kind: 'street', name: 'Main street'}, null);

function contextOf({buildings = [], roads = []} = {}, session = null) {
  const byFile = new Map([[buildingsFile, buildings], [roadsFile, roads]]);
  return createBehaviorContext({
    session,
    rules: editingRules,
    bundleVersion: 5,
    levels: new Set([0, 1, 2, 3, 4, 5]),
    map: null,
    layer: null,
    isPhone: () => false,
    isMagnetOn: () => false,
    entriesOf: filename => byFile.get(filename) ?? [],
    hasFile: filename => byFile.has(filename),
    shownLevel: () => null,
    select: () => {},
    startNew: () => {},
    pick: async () => null,
    pickPoint: async () => null,
    saveSketch: () => {},
    showPath: () => {},
    showNextGap: () => {}
  });
}

function sessionOf({buildings = [], roads = []} = {}) {
  const byFile = new Map([[buildingsFile, buildings], [roadsFile, roads]]);
  return {
    baseEntries: filename => byFile.get(filename) ?? [],
    workingEntries: filename => byFile.get(filename) ?? [],
    baseFeature: (filename, key) => (byFile.get(filename) ?? []).find(entry => entry.key === key)?.feature ?? null
  };
}

const behavior = () => behaviorOf(buildingsFile, null, 5);

test('version 5 building fields are stored facts, not released copies', () => {
  const fields = behavior().sections(buildingOf()).flatMap(({fields: names}) => names);
  assert.ok(fields.includes('labelBearing'));
  for (const name of ['addr:street', 'osm_id', 'footprintIndex', 'category', 'visibilityLevel', 'id']) {
    assert.ok(!fields.includes(name), `${name} must not be a version 5 field`);
  }
});

test('the active contract rules refuse a placeholder house number', () => {
  const problem = behavior().problem({feature: buildingOf({'addr:housenumber': ' bb '})}, contextOf());
  assert.match(problem, /placeholder/);
});

test('the active contract rules accept grandstand buildings', () => {
  const problem = behavior().problem({feature: buildingOf({building: 'grandstand'})}, contextOf());
  assert.equal(problem, null);
});

test('the active contract rules refuse a bearing outside the stored range', () => {
  const allowed = behavior().problem({feature: buildingOf({labelBearing: 359.9})}, contextOf());
  assert.equal(allowed, null);
  const problem = behavior().problem({feature: buildingOf({labelBearing: 360})}, contextOf());
  assert.match(problem, /below 360/);
});

test('the active contract rules refuse a visibility override outside one to five', () => {
  const allowed = behavior().problem({feature: buildingOf({visibilityOverride: 1})}, contextOf());
  assert.equal(allowed, null);
  assert.match(behavior().problem({feature: buildingOf({visibilityOverride: 0})}, contextOf()), /below 1/);
  assert.match(behavior().problem({feature: buildingOf({visibilityOverride: 6})}, contextOf()), /above 5/);
});

test('label and icon points must lie inside the building', () => {
  const outside = at(0, 0);
  const label = behavior().problem({feature: buildingOf({labelPoint: outside})}, contextOf());
  assert.match(label, /labelPoint.*inside/);
  const icon = behavior().problem({feature: buildingOf({poiKind: 'cafe', iconPoint: outside})}, contextOf());
  assert.match(icon, /iconPoint.*inside/);
});

test('the active contract rules require poiKind with business tags and iconPoint with poiKind', () => {
  const untagged = behavior().problem({feature: buildingOf({phone: '+381 20 123 456'})}, contextOf());
  assert.match(untagged, /poiKind is required with phone/);
  const noIcon = behavior().problem({feature: buildingOf({poiKind: 'cafe'})}, contextOf());
  assert.match(noIcon, /iconPoint is required with poiKind/);
});

test('the active contract rules refuse poiKind on an entrance', () => {
  const problem = behavior().problem({feature: entranceOf({poiKind: 'cafe'})}, contextOf());
  assert.match(problem, /poiKind is not allowed for entrance/);
});

test('an entrance names a building and stays on its outline', () => {
  const orphan = behavior().problem(
    {feature: featureOf('node/11', {kind: 'entrance', entrance: 'main'}, {type: 'Point', coordinates: at(-2, 1)})},
    contextOf()
  );
  assert.match(orphan, /buildingEntityId/);
  const offWall = behavior().problem(
    {feature: entranceOf({}, at(-2, 2))},
    contextOf({buildings: [{key: 'way/1', feature: buildingOf()}]})
  );
  assert.match(offWall, /outline/);
});

test('a building address names a street object that still exists', () => {
  const wrong = behavior().problem(
    {feature: buildingOf({'addr:streetEntityId': 'way/999'})},
    contextOf({roads: [featureOf('way/900', {kind: 'street', name: 'Main street'}, null)]})
  );
  assert.match(wrong, /street object/);

  const session = sessionOf({
    buildings: [{key: 'way/1', feature: buildingOf({'addr:streetEntityId': 'way/900'})}],
    roads: [{key: 'way/900', feature: roadOf()}]
  });
  const afterDelete = behavior().resultProblem(
    [{filename: roadsFile, key: 'way/900', after: {operation: 'delete', before: roadOf(), after: null}}],
    contextOf({}, session)
  );
  assert.match(afterDelete, /street object/);
});

test('an entrance address names a street object that still exists', () => {
  const wrong = behavior().problem(
    {feature: entranceOf({'addr:streetEntityId': 'way/999'})},
    contextOf({
      buildings: [{key: 'way/1', feature: buildingOf()}],
      roads: [featureOf('way/900', {kind: 'street', name: 'Main street'}, null)]
    })
  );
  assert.match(wrong, /street object/);

  const session = sessionOf({
    buildings: [
      {key: 'way/1', feature: buildingOf()},
      {key: 'node/10', feature: entranceOf({'addr:streetEntityId': 'way/900'})}
    ],
    roads: [{key: 'way/900', feature: roadOf()}]
  });
  const afterDelete = behavior().resultProblem(
    [{filename: roadsFile, key: 'way/900', after: {operation: 'delete', before: roadOf(), after: null}}],
    contextOf({}, session)
  );
  assert.match(afterDelete, /street object/);
});

test('live deletions break the same street and building links as imports', () => {
  const session = sessionOf({
    buildings: [
      {key: 'way/1', feature: buildingOf({'addr:streetEntityId': 'way/900'})},
      {key: 'node/10', feature: entranceOf({'addr:streetEntityId': 'way/900'})}
    ],
    roads: [{key: 'way/900', feature: roadOf()}]
  });
  const streetProblem = behavior().resultProblem(
    [{filename: roadsFile, key: 'way/900', after: null}],
    contextOf({}, session)
  );
  assert.match(streetProblem, /street object/);

  const buildingSession = sessionOf({
    buildings: [{key: 'way/1', feature: buildingOf()}, {key: 'node/10', feature: entranceOf()}]
  });
  const buildingProblem = behavior().resultProblem(
    [{filename: buildingsFile, key: 'way/1', after: null}],
    contextOf({}, buildingSession)
  );
  assert.match(buildingProblem, /not in buildings.geojson/);
});

test('deleting a building with entrances names them', () => {
  const context = contextOf({
    buildings: [{key: 'way/1', feature: buildingOf()}, {key: 'node/10', feature: entranceOf({ref: '1'})}]
  });
  const {problem} = behavior().deletion({key: 'way/1', feature: buildingOf()}, context);
  assert.match(problem, /entrance/);
  assert.match(problem, /1/);
});

test('moving a building carries its entrance to the new outline', () => {
  const context = contextOf({buildings: [{key: 'node/10', feature: entranceOf()}]});
  const edits = behavior().companionEdits(
    {
      key: 'way/1',
      before: buildingOf(),
      feature: buildingOf({}, polygonOf(-1, 1, 2))
    },
    context
  );
  assert.equal(edits.length, 1);
  assert.deepEqual(rounded(edits[0].after.geometry.coordinates), rounded(at(0, 1)));
});

test('moving one corner by two coordinate steps re-projects its entrance', () => {
  const before = buildingOf();
  const beforeRing = before.geometry.coordinates[0];
  const afterRing = beforeRing.map((corner, index) => {
    const isStartingOrClosingCorner = index === 0 || index === beforeRing.length - 1;
    return isStartingOrClosingCorner
      ? [corner[0], corner[1] + twoCoordinateStepsDegrees]
      : corner;
  });
  const after = {...before, geometry: {...before.geometry, coordinates: [afterRing]}};
  const entrance = entranceOf();
  const context = contextOf({buildings: [{key: 'way/1', feature: before}, {key: 'node/10', feature: entrance}]});
  const edits = behavior().companionEdits({key: 'way/1', before, feature: after}, context);
  const movedEntrance = edits.find(edit => edit.key === 'node/10').after.geometry.coordinates;

  assert.ok(
    isOnOutlineExactly(movedEntrance, after.geometry.coordinates),
    'a reshaped outline must re-project the entrance onto an exact edge'
  );
});

test('moving a building keeps an entrance exactly on its slanted outline', () => {
  const outline = [
    [19.25, 42.44],
    [19.25001, 42.4400255],
    [19.25026, 42.4401755],
    [19.25025, 42.44015],
    [19.25, 42.44]
  ];
  const before = buildingOf({}, {type: 'Polygon', coordinates: [outline]});
  const entrance = entranceOf({}, [19.250004, 42.4400102]);
  const context = contextOf({buildings: [{key: 'way/1', feature: before}, {key: 'node/10', feature: entrance}]});
  const after = {...before, geometry: translateGeometry(before.geometry, 0.00005, 0)};
  const edits = behavior().companionEdits({key: 'way/1', before, feature: after}, context);
  const movedEntrance = edits.find(edit => edit.key === 'node/10').after.geometry.coordinates;

  assert.deepEqual(movedEntrance, translateGeometry(entrance.geometry, 0.00005, 0).coordinates);
  assert.ok(
    isOnOutlineExactly(movedEntrance, after.geometry.coordinates),
    'the translated entrance must lie exactly on one edge at seven decimal places'
  );
});

test('prepared buildings drop derived copies and snap a new entrance', () => {
  const derived = buildingOf({osm_id: 'way/1', footprintIndex: 0, 'addr:street': 'Main street'});
  const prepared = behavior().prepared(derived, contextOf());
  for (const name of ['osm_id', 'footprintIndex', 'addr:street']) {
    assert.equal(prepared.properties[name], undefined, `${name} must not be written`);
  }

  const context = contextOf({buildings: [{key: 'way/1', feature: buildingOf()}]});
  const entrance = behavior().prepared(entranceOf({}, at(-2, 2)), context);
  assert.notDeepEqual(entrance.geometry.coordinates, at(-2, 2));
  assert.equal(behavior().problem({feature: entrance}, context), null);
});

test('the result check refuses an entrance whose building is deleted', () => {
  const session = sessionOf({
    buildings: [{key: 'way/1', feature: buildingOf()}, {key: 'node/10', feature: entranceOf()}]
  });
  const problem = behavior().resultProblem(
    [{filename: buildingsFile, key: 'way/1', after: {operation: 'delete', before: buildingOf(), after: null}}],
    contextOf({}, session)
  );
  assert.match(problem, /not in buildings.geojson/);
});

test('preview draws building polygons and stored number points', () => {
  const features = [
    buildingOf({'addr:housenumber': '14', labelPoint: at(-2, 2)}),
    entranceOf()
  ];
  const polygons = behavior().previewFeatures({id: 'buildings'}, features);
  assert.deepEqual(polygons.map(({geometry}) => geometry.type), ['Polygon']);
  const numbers = behavior().previewFeatures({id: 'building-numbers'}, features);
  assert.equal(numbers.length, 1);
  assert.equal(numbers[0].geometry.type, 'Point');
  assert.deepEqual(numbers[0].geometry.coordinates, at(-2, 2));
  assert.equal(numbers[0].properties['addr:housenumber'], '14');
});

test('version 5 preview sources include the published number layer', () => {
  const sources = previewLayersFromStyle(
    [
      {id: 'buildings', source: 'basemap', 'source-layer': 'buildings'},
      {id: 'building-numbers', source: 'basemap'}
    ],
    5
  );
  assert.deepEqual(sources[buildingsFile], ['buildings', 'building-numbers']);
});

test('stored building positions are shown as guides', () => {
  const guides = behavior().storedPositions([
    {filename: buildingsFile, key: 'way/1', feature: buildingOf({labelPoint: at(-2, 2)})}
  ]);
  assert.deepEqual(guides.map(({properties}) => properties.field), ['labelPoint']);
  assert.deepEqual(guides[0].geometry.coordinates, at(-2, 2));
});

test('an entrance accepts a building split into parts', () => {
  const firstPart = {
    key: 'way/1-1',
    feature: {
      type: 'Feature',
      properties: {entityId: 'way/1', entityPart: 1, kind: 'building', building: 'yes'},
      geometry: polygonOf(-3, 1, 2)
    }
  };
  const secondPart = {
    key: 'way/1-2',
    feature: {
      type: 'Feature',
      properties: {entityId: 'way/1', entityPart: 2, kind: 'building', building: 'yes'},
      geometry: polygonOf(0, 1, 2)
    }
  };
  const entrance = entranceOf({buildingEntityId: 'way/1'}, at(1, 1));
  const entranceEntry = {key: 'node/10', feature: entrance};
  const context = contextOf({buildings: [firstPart, secondPart]});

  assert.equal(behavior().problem({feature: entrance}, context), null);

  const prepared = behavior().prepared(entranceOf({buildingEntityId: 'way/1'}, at(1, 0.5)), context);
  assert.deepEqual(prepared.geometry.coordinates, rounded(at(1, 1)));

  const deleteFirst = behavior().deletion(firstPart, context);
  assert.equal(deleteFirst.problem ?? null, null);

  const linkedContext = contextOf({buildings: [secondPart]});
  linkedContext.entriesOf = filename => (filename === buildingsFile ? [secondPart, entranceEntry] : []);
  const deleteLastWithEntrance = behavior().deletion(secondPart, linkedContext);
  assert.match(deleteLastWithEntrance.problem ?? '', /entrance/);
});
