import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {main, seedRoads, seededRoadsBytes, validateSeededRoads} from '../tools/seed-v5/roads.mjs';
import {buildStreets} from '../tools/seed-v5/roads-streets.mjs';
import {localStreetEntityId} from '../tools/seed-v5/street-identity.mjs';

const contractsDirectory = path.join(import.meta.dirname, '../../packages/contracts');
const sourceDirectory = path.join(import.meta.dirname, 'fixtures/seed-v5-roads');
const fixtureStreetId = localStreetEntityId('node/90000001', 'main street');
const {collection, report} = seedRoads({sourceDirectory, contractsDirectory});
const featuresOf = kind => collection.features.filter(feature => feature.properties.kind === kind);
const featureOf = entityId => collection.features.find(feature => feature.properties.entityId === entityId);
const propertiesOf = entityId => featureOf(entityId)?.properties;
const roadPartsOf = entityId => collection.features.filter(feature =>
  feature.properties.entityId === entityId && feature.geometry.type === 'LineString'
);
const restrictionOf = (entityId, source = collection) => source.features.find(feature =>
  feature.properties.entityId === entityId
);

function polygonFeature(entityId, kind, bounds, settlementEntityId) {
  const [west, south, east, north] = bounds;
  const feature = {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]]
    },
    properties: {entityId, kind}
  };
  if (settlementEntityId !== undefined) feature.properties.settlementEntityId = settlementEntityId;
  return feature;
}

function namedRoad(entityId, name, coordinates) {
  return {
    type: 'Feature',
    geometry: {type: 'LineString', coordinates},
    properties: {entityId, entityVersion: 1, kind: 'residential', name}
  };
}

function scopedRoadSource(roads, settlementAreas = [], municipalities = []) {
  return {
    roads,
    settlementAreas: {type: 'FeatureCollection', features: settlementAreas},
    municipalities: {type: 'FeatureCollection', features: municipalities},
    endsByRoadIndex: new Map()
  };
}

test('disconnected same-named ways in one settlement form one street', () => {
  const settlementArea = polygonFeature('way/area-1', 'settlement-area', [-1, -1, 1, 1], 'node/settlement-1');
  const municipality = polygonFeature('relation/municipality-1', 'municipality', [-2, -2, 2, 2]);
  const source = scopedRoadSource([
    namedRoad('way/1', 'Main Street', [[0, 0], [0.2, 0]]),
    namedRoad('way/2', ' main   street ', [[0.5, 0], [0.7, 0]])
  ], [settlementArea], [municipality]);

  const streets = buildStreets(source);
  const expectedId = localStreetEntityId('node/settlement-1', 'main street');

  assert.equal(streets.features.length, 1);
  assert.equal(streets.streetOfRoad.get(0), expectedId);
  assert.equal(streets.streetOfRoad.get(1), expectedId);
});

test('street names are not transliterated when grouping within a settlement', () => {
  const settlementArea = polygonFeature('way/area-1', 'settlement-area', [-1, -1, 1, 1], 'node/settlement-1');
  const source = scopedRoadSource([
    namedRoad('way/1', 'Čaršija Street', [[0, 0], [0.2, 0]]),
    namedRoad('way/2', 'Carsija Street', [[0.5, 0], [0.7, 0]])
  ], [settlementArea]);

  const streets = buildStreets(source);

  assert.equal(streets.features.length, 2);
  assert.notEqual(streets.streetOfRoad.get(0), streets.streetOfRoad.get(1));
});

test('same-named ways in different settlements form separate streets', () => {
  const settlementAreas = [
    polygonFeature('way/area-1', 'settlement-area', [-1, -1, 1, 1], 'node/settlement-1'),
    polygonFeature('way/area-2', 'settlement-area', [2, -1, 4, 1], 'node/settlement-2')
  ];
  const municipality = polygonFeature('relation/municipality-1', 'municipality', [-2, -2, 5, 2]);
  const source = scopedRoadSource([
    namedRoad('way/1', 'Main Street', [[0, 0], [0.2, 0]]),
    namedRoad('way/2', 'main street', [[3, 0], [3.2, 0]])
  ], settlementAreas, [municipality]);

  const streets = buildStreets(source);

  assert.equal(streets.features.length, 2);
  assert.equal(streets.streetOfRoad.get(0), localStreetEntityId('node/settlement-1', 'main street'));
  assert.equal(streets.streetOfRoad.get(1), localStreetEntityId('node/settlement-2', 'main street'));
});

test('disconnected ways outside settlements group by municipality', () => {
  const municipality = polygonFeature('relation/municipality-1', 'municipality', [-1, -1, 2, 1]);
  const source = scopedRoadSource([
    namedRoad('way/1', 'Harbour Road', [[0, 0], [0.2, 0]]),
    namedRoad('way/2', 'Harbour Road', [[1, 0], [1.2, 0]])
  ], [], [municipality]);

  const streets = buildStreets(source);
  const expectedId = localStreetEntityId('relation/municipality-1', 'harbour road');

  assert.equal(streets.features.length, 1);
  assert.equal(streets.streetOfRoad.get(0), expectedId);
  assert.equal(streets.streetOfRoad.get(1), expectedId);
});

test('a way crossing a settlement boundary belongs to the settlement holding most of its length', () => {
  const settlementArea = polygonFeature('way/area-1', 'settlement-area', [-1, -1, 1.5, 1], 'node/settlement-1');
  const municipality = polygonFeature('relation/municipality-1', 'municipality', [-2, -2, 3, 2]);
  const firstPart = namedRoad('way/1', 'Boundary Road', [[0, 0], [1.5, 0]]);
  const secondPart = namedRoad('way/1', 'Boundary Road', [[1.5, 0], [2, 0]]);
  secondPart.properties.entityPart = 1;
  const source = scopedRoadSource([
    firstPart,
    secondPart
  ], [settlementArea], [municipality]);

  const streets = buildStreets(source);

  assert.equal(streets.features.length, 1);
  assert.equal(streets.streetOfRoad.get(0), localStreetEntityId('node/settlement-1', 'boundary road'));
  assert.equal(streets.streetOfRoad.get(1), localStreetEntityId('node/settlement-1', 'boundary road'));
});

test('a way crossing settlements belongs to the settlement with the greatest length', () => {
  const firstSettlement = polygonFeature('way/area-1', 'settlement-area', [-1, -1, 0.5, 1], 'node/settlement-1');
  const secondSettlement = polygonFeature('way/area-2', 'settlement-area', [0.5, -1, 3, 1], 'node/settlement-2');
  const source = scopedRoadSource([
    namedRoad('way/1', 'Cross-Town Road', [[0, 0], [2, 0]])
  ], [firstSettlement, secondSettlement]);

  const streets = buildStreets(source);

  assert.equal(streets.streetOfRoad.get(0), localStreetEntityId('node/settlement-2', 'cross-town road'));
});

test('a crossing way uses its greatest settlement even when more length is outside settlements', () => {
  const settlementArea = polygonFeature('way/area-1', 'settlement-area', [-1, -1, 1.5, 1], 'node/settlement-1');
  const municipality = polygonFeature('relation/municipality-1', 'municipality', [-2, -2, 4, 2]);
  const firstPart = namedRoad('way/1', 'Boundary Road', [[1, 0], [1.5, 0]]);
  const secondPart = namedRoad('way/1', 'Boundary Road', [[1.5, 0], [3, 0]]);
  secondPart.properties.entityPart = 1;
  const source = scopedRoadSource([firstPart, secondPart], [settlementArea], [municipality]);

  const streets = buildStreets(source);

  assert.equal(streets.features.length, 1);
  assert.equal(streets.streetOfRoad.get(0), localStreetEntityId('node/settlement-1', 'boundary road'));
  assert.equal(streets.streetOfRoad.get(1), localStreetEntityId('node/settlement-1', 'boundary road'));
});

test('a way outside settlements belongs to the municipality with the greatest length', () => {
  const firstMunicipality = polygonFeature('relation/municipality-1', 'municipality', [-1, -1, 0.5, 1]);
  const secondMunicipality = polygonFeature('relation/municipality-2', 'municipality', [0.5, -1, 3, 1]);
  const source = scopedRoadSource([
    namedRoad('way/1', 'Cross-Town Road', [[0, 0], [2, 0]])
  ], [], [firstMunicipality, secondMunicipality]);

  const streets = buildStreets(source);

  assert.equal(streets.streetOfRoad.get(0), localStreetEntityId('relation/municipality-2', 'cross-town road'));
});

function cloneCollection() {
  return structuredClone(collection);
}

function withDecisions(decisions) {
  return withFixtureFixture(directory => {
    fs.writeFileSync(path.join(directory, 'road-node-decisions.json'), JSON.stringify({
      decisions,
      version: 1
    }));
  });
}

function withFixtureFixture(change) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-v5-fixture-'));
  try {
    for (const name of fs.readdirSync(sourceDirectory)) {
      fs.copyFileSync(path.join(sourceDirectory, name), path.join(directory, name));
    }
    change(directory);
    return directory;
  } catch (error) {
    fs.rmSync(directory, {recursive: true, force: true});
    throw error;
  }
}

test('a computed street takes a local identity and a content version', () => {
  assert.equal(featuresOf('street').length, 1);
  assert.equal(report.streets, 1);
  assert.equal(report.streetGroups, 1);
  const [street] = featuresOf('street');
  assert.equal(street.properties.entityId, fixtureStreetId);
  assert.equal(street.properties.kind, 'street');
  assert.equal(street.properties.name, 'Main Street');
  assert.equal(street.properties['name:en'], 'Main Street');
  assert.match(street.properties.entityVersion, /^sha256:[a-f0-9]{64}$/u);
  assert.equal(street.geometry, null);
  for (const roadId of ['way/1', 'way/2']) {
    assert.equal(propertiesOf(roadId).streetEntityId, fixtureStreetId);
  }
  assert.deepEqual(collection.features.filter(feature =>
    feature.properties.entityId.startsWith('local:')
  ).map(feature => feature.properties.entityId), [fixtureStreetId]);
});

test('main paths take their class from land cover and trails keep theirs', () => {
  assert.equal(propertiesOf('way/3').pathClass, 'park');
  assert.equal(propertiesOf('way/4').pathClass, 'city');
  assert.equal(propertiesOf('way/5').pathClass, 'trail');
  assert.equal(propertiesOf('way/5').surface, undefined, 'an unnamed contract value is not guessed at');
  assert.deepEqual(report.droppedFields, [
    {entityId: 'way/5', field: 'surface', value: 'asfaltww'}
  ]);
  assert.equal(propertiesOf('way/6').pathClass, undefined);
  for (const feature of collection.features) {
    for (const field of ['inGreenArea', 'startLevel', 'endLevel']) {
      assert.equal(feature.properties[field], undefined, `${feature.properties.entityId} still has ${field}`);
    }
  }
});

test('every road node with a stated fact splits its road, including roads in turn rules', () => {
  const firstParts = roadPartsOf('way/6');
  assert.equal(firstParts.length, 2);
  assert.deepEqual(firstParts.map(part => part.properties.entityPart), [0, 1]);
  assert.equal(firstParts[0].properties.endNode, 'node/203');
  assert.equal(firstParts[1].properties.startNode, 'node/203');
  assert.equal(firstParts[1].properties.endNode, 'node/300');
  assert.equal(propertiesOf('node/203').junctionKind, 'crossing');

  const giveWayParts = roadPartsOf('way/4');
  assert.equal(giveWayParts.length, 2);
  assert.equal(propertiesOf('node/305').junctionKind, 'give_way');

  const viaWayParts = roadPartsOf('way/8');
  assert.equal(viaWayParts.length, 2);
  assert.equal(propertiesOf('node/308').junctionKind, 'crossing');
  assert.equal(restrictionOf('relation/2').properties.viaWays[0], 'way/8');

  const bothEndParts = roadPartsOf('way/10');
  assert.equal(bothEndParts.length, 2);
  assert.equal(bothEndParts[0].properties.startNode, 'node/400');
  assert.equal(bothEndParts[1].properties.endNode, 'node/401');
  assert.equal(propertiesOf('node/306').junctionKind, 'stop');
  assert.equal(restrictionOf('relation/3').properties.from, 'way/10');
  assert.equal(restrictionOf('relation/4').properties.to, 'way/10');
  assert.equal(validateSeededRoads(collection, contractsDirectory).features, collection.features.length);
});

test('conflicting road levels are reported with every stated fact', () => {
  const item = report.unconvertedNodes.find(node => node.entityId === 'node/307');
  assert.equal(item.kind, 'crossing');
  assert.deepEqual(item.position, [4.5, 0]);
  assert.match(item.reason, /^conflicting road levels \(roads at the node differ \(way\/4=0, way\/13=-1\)/u);
  assert.deepEqual(item['facts lost'], {entityVersion: 2, kind: 'crossing', crossing: 'uncontrolled'});
  assert.equal(featureOf('node/307'), undefined);
});

test('a reviewed decision sets the junction level and records the road level that differs', () => {
  const directory = withDecisions([{
    author: '@ivanov-gv (owner)',
    decidedAt: '2026-11-29',
    entityId: 'node/307',
    level: 0,
    outcome: 'set-junction-level',
    reason: 'The crossing is at level 0.',
    sourceIssue: '#515'
  }]);
  try {
    const seeded = seedRoads({sourceDirectory: directory, contractsDirectory});
    const junction = seeded.collection.features.find(feature =>
      feature.properties.entityId === 'node/307' && feature.properties.kind === 'junction'
    );
    assert.ok(junction, 'the decided node is now a junction');
    assert.equal(junction.properties.level, 0);
    assert.equal(junction.properties.crossing, 'uncontrolled');
    assert.equal(seeded.report.unconvertedNodes.some(node => node.entityId === 'node/307'), false);

    const decision = seeded.report.appliedOwnerDecisions.find(item => item.entityId === 'node/307');
    assert.equal(decision.level, 0);
    assert.equal(decision.sourceIssue, '#515');
    assert.deepEqual(decision.roadEndLevelsAtJunction, [
      {entityId: 'way/4', endLevel: 0},
      {entityId: 'way/13', endLevel: -1}
    ]);
    assert.deepEqual(decision.roadsAtDifferentLevel, ['way/13']);

    const lowerRoadParts = seeded.collection.features.filter(feature =>
      feature.properties.entityId === 'way/13'
    );
    assert.ok(lowerRoadParts.length > 0);
    for (const part of lowerRoadParts) {
      assert.equal(part.properties.layer, '-1', 'the lower road keeps its own stored level');
      assert.equal(part.properties.level, undefined);
    }
    assert.equal(
      validateSeededRoads(seeded.collection, contractsDirectory).features,
      seeded.collection.features.length
    );
  } finally {
    fs.rmSync(directory, {recursive: true, force: true});
  }
});

test('a reviewed omission stays in the report with the owner decision as its reason', () => {
  const directory = withDecisions([{
    author: '@ivanov-gv (owner)',
    decidedAt: '2026-11-29',
    entityId: 'node/999',
    outcome: 'omit-from-published-map',
    reason: 'It lies on no published road; it leaves the published map and stays in OSM.',
    sourceIssue: '#515'
  }]);
  try {
    const {collection: seededCollection, report: seededReport} =
      seedRoads({sourceDirectory: directory, contractsDirectory});
    const item = seededReport.unconvertedNodes.find(node => node.entityId === 'node/999');
    assert.ok(item, 'a decided omission is still listed');
    assert.match(item.reason, /^owner decision on #515 \(2026-11-29\): /u);
    assert.match(item.reason, /leaves the published map and stays in OSM\.$/u);
    assert.deepEqual(item.decision, {
      author: '@ivanov-gv (owner)',
      decidedAt: '2026-11-29',
      entityId: 'node/999',
      outcome: 'omit-from-published-map',
      reason: 'It lies on no published road; it leaves the published map and stays in OSM.',
      sourceIssue: '#515'
    });
    assert.equal(seededCollection.features.some(feature =>
      feature.properties.entityId === 'node/999'
    ), false);
    assert.equal(seededReport.appliedOwnerDecisions.length, 1);
  } finally {
    fs.rmSync(directory, {recursive: true, force: true});
  }
});

test('a decision naming a node outside road-nodes.geojson fails loudly', () => {
  const directory = withDecisions([{
    author: '@ivanov-gv (owner)',
    decidedAt: '2026-11-29',
    entityId: 'node/123456',
    outcome: 'omit-from-published-map',
    reason: 'A stale or mistyped decision.',
    sourceIssue: '#515'
  }]);
  try {
    assert.throws(
      () => seedRoads({sourceDirectory: directory, contractsDirectory}),
      /decision names node\/123456, which is not in road-nodes\.geojson/u
    );
  } finally {
    fs.rmSync(directory, {recursive: true, force: true});
  }
});

test('every unconverted node names its entity, kind, position, reason and facts', () => {
  assert.equal(report.unconvertedNodes.length, 2);
  for (const node of report.unconvertedNodes) {
    assert.ok(node.entityId);
    assert.ok(node.kind);
    assert.ok(Array.isArray(node.position));
    assert.ok(node.reason.length > 0);
    assert.ok(Object.keys(node['facts lost']).length > 0);
  }
  const levelNode = report.unconvertedNodes.find(node => node.entityId === 'node/307');
  assert.match(levelNode.reason, /^conflicting road levels/u);
  const offRoadNode = report.unconvertedNodes.find(node => node.entityId === 'node/999');
  assert.match(offRoadNode.reason, /no road vertex/u);
});

test('junctions store stated level and crossing facts, and roads at one junction share its level', () => {
  assert.equal(propertiesOf('node/104').level, 1);
  assert.equal(propertiesOf('node/101').crossing, 'zebra');
  assert.equal(propertiesOf('node/202').crossing, 'marked');
  assert.equal(propertiesOf('node/300').traffic_signals, 'signal');
  assert.equal(propertiesOf('node/101').entityVersion, 4, 'a published node keeps its version');
  assert.match(propertiesOf('node/301').entityVersion, /^sha256:[a-f0-9]{64}$/, 'a derived node has a content version');
  for (const junction of featuresOf('junction')) {
    assert.equal(junction.geometry.type, 'Point');
    assert.ok(['level', 'crossing', 'traffic_signals', 'junctionKind'].some(field =>
      junction.properties[field] !== undefined));
  }

  const fixtureDirectory = withFixtureFixture(directory => {
    const roadsPath = path.join(directory, 'roads.geojson');
    const roads = JSON.parse(fs.readFileSync(roadsPath, 'utf8'));
    const wayFour = roads.features.find(feature => feature.properties.entityId === 'way/4');
    wayFour.properties.startNode = 104;
    wayFour.properties.startLevel = 0;
    fs.writeFileSync(roadsPath, JSON.stringify(roads));
  });
  try {
    assert.throws(
      () => seedRoads({sourceDirectory: fixtureDirectory, contractsDirectory}),
      /conflicting levels at node 104/u
    );
  } finally {
    fs.rmSync(fixtureDirectory, {recursive: true, force: true});
  }
});

test('turn rules stand at their junctions and keep the restriction entity version', () => {
  const restrictions = featuresOf('restriction');
  assert.equal(restrictions.length, 4);
  const byId = new Map(restrictions.map(feature => [feature.properties.entityId, feature]));
  const first = byId.get('relation/1');
  assert.deepEqual(first.geometry.coordinates, [2, 0]);
  assert.deepEqual(first.properties.viaNodes, ['node/300']);
  assert.equal(first.properties.from, 'way/6');
  assert.equal(first.properties.to, 'way/7');
  assert.equal(first.properties.entityVersion, 2);
  const viaWay = byId.get('relation/2');
  assert.deepEqual(viaWay.geometry.coordinates, [2, 1]);
  assert.deepEqual(viaWay.properties.viaWays, ['way/8']);
  assert.equal(viaWay.properties.viaNodes, undefined);
  assert.equal(viaWay.properties.entityVersion, 1);
  assert.deepEqual(featureOf('node/301').geometry.coordinates, viaWay.geometry.coordinates);
  for (const entityId of ['relation/3', 'relation/4']) {
    assert.equal(byId.get(entityId).geometry.type, 'Point');
  }
});

test('broken via chains, mismatched ends and off-path points are rejected', () => {
  const brokenChain = cloneCollection();
  restrictionOf('relation/2', brokenChain).properties.viaWays = ['way/8', 'way/12'];
  assert.throws(
    () => validateSeededRoads(brokenChain, contractsDirectory),
    /via ways must form one chain/u
  );

  const wrongEnds = cloneCollection();
  restrictionOf('relation/2', wrongEnds).properties.from = 'way/6';
  assert.throws(
    () => validateSeededRoads(wrongEnds, contractsDirectory),
    /the turn must run through its via ways/u
  );

  const offPath = cloneCollection();
  restrictionOf('relation/2', offPath).geometry.coordinates = [3, 1];
  assert.throws(
    () => validateSeededRoads(offPath, contractsDirectory),
    /a turn rule must stand at a junction on its via path/u
  );

  const midSegment = cloneCollection();
  restrictionOf('relation/2', midSegment).geometry.coordinates = [2.25, 1];
  assert.throws(
    () => validateSeededRoads(midSegment, contractsDirectory),
    /turn is not at a via link/u
  );
});

test('shuffling the output does not change what a link resolves to', () => {
  const shuffled = cloneCollection();
  shuffled.features = shuffled.features.filter((feature, index) => index % 2 === 0)
    .concat(shuffled.features.filter((feature, index) => index % 2 === 1));
  assert.equal(validateSeededRoads(shuffled, contractsDirectory).features, collection.features.length);
  assert.notDeepEqual(shuffled.features.map(feature => feature.properties.entityId),
    collection.features.map(feature => feature.properties.entityId));
});

test('an off-junction road node fails with a clear diagnostic', () => {
  const fixtureDirectory = withFixtureFixture(directory => {
    const nodesPath = path.join(directory, 'road-nodes.geojson');
    const nodes = JSON.parse(fs.readFileSync(nodesPath, 'utf8'));
    const node = nodes.features.find(feature => feature.properties.entityId === 'node/300');
    node.geometry.coordinates = [2, 1];
    fs.writeFileSync(nodesPath, JSON.stringify(nodes));
  });
  try {
    assert.throws(
      () => seedRoads({sourceDirectory: fixtureDirectory, contractsDirectory}),
      /node\/300 is stated at \[2,1\] but roads end at \[2,0\]/u
    );
  } finally {
    fs.rmSync(fixtureDirectory, {recursive: true, force: true});
  }
});

test('the CLI writes and prints every unconverted node and omitted value', () => {
  const bytes = seededRoadsBytes(collection);
  const written = JSON.parse(bytes);
  const keyOf = feature => `${feature.properties.entityId}/${feature.properties.entityPart ?? ''}`;
  assert.equal(written.features.length, collection.features.length);
  assert.deepEqual(
    new Map(written.features.map(feature => [keyOf(feature), feature.properties])),
    new Map(collection.features.map(feature => [keyOf(feature), feature.properties]))
  );
  assert.ok(!bytes.includes('startLevel'));

  const outputDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-v5-roads-'));
  const originalLog = console.log;
  const lines = [];
  try {
    console.log = (...parts) => lines.push(parts.join(' '));
    main([
      outputDirectory,
      '--sources-directory', sourceDirectory,
      '--contracts-directory', contractsDirectory
    ]);
  } finally {
    console.log = originalLog;
  }
  try {
    assert.equal(fs.readFileSync(path.join(outputDirectory, 'roads.geojson'), 'utf8'), bytes);
    const reportFile = path.join(outputDirectory, 'roads-seed-report.json');
    assert.deepEqual(JSON.parse(fs.readFileSync(reportFile, 'utf8')), report);
    const output = lines.join('\n');
    assert.match(output, /Unconverted road node node\/307 kind crossing at \[4\.5,0\]/u);
    assert.match(output, /Unconverted road node node\/999 kind crossing at \[9,9\]/u);
    assert.match(output, /Omitted value way\/5 surface asfaltww/u);
    assert.doesNotMatch(output, /\.\. Facts lost/u);
    assert.doesNotMatch(output, /Street identity collision/u);
  } finally {
    fs.rmSync(outputDirectory, {recursive: true, force: true});
  }

  assert.throws(
    () => main([
      path.join(import.meta.dirname, '../sources'),
      '--sources-directory', sourceDirectory,
      '--contracts-directory', contractsDirectory
    ]),
    /refuses to write into data\/sources/u
  );
});
