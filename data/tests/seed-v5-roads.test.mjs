import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {main, seedRoads, seededRoadsBytes, validateSeededRoads} from '../tools/seed-v5/roads.mjs';

const contractsDirectory = path.join(import.meta.dirname, '../../packages/contracts');
const sourceDirectory = path.join(import.meta.dirname, 'fixtures/seed-v5-roads');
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

function cloneCollection() {
  return structuredClone(collection);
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

test('street identity collisions are reported instead of local UUIDs', () => {
  assert.equal(featuresOf('street').length, 0);
  assert.equal(report.streetGroups, 1);
  assert.equal(report.streetIdentityCollisions.length, 1);
  const [collision] = report.streetIdentityCollisions;
  assert.equal(collision.entityId, 'way/1');
  assert.equal(collision.kind, 'street');
  assert.equal(collision.position, null);
  assert.match(collision.reason, /lowest way ID/);
  assert.deepEqual(collision.contractLines, [
    'packages/contracts/README.md:83-85: addr:streetEntityId ... It names the group\'s lowest way ID, and addr:streetEntityIds lists every way in that group;',
    'packages/contracts/README.md:223: A new structure is seeded once and keeps the identity of the object it came from.',
    'packages/contracts/README.md:227-229: Multipart features are the only case where one entityId appears more than once in a file ... Two objects never share an identity, and a separate object never uses entityPart;',
    'packages/contracts/README.md:195: A road\'s streetEntityId names a street in this file; a road split copies it to both parts and never stores a street name itself.'
  ]);
  assert.equal(collision['facts lost'].name, 'Main Street');
  assert.deepEqual(collision['facts lost'].members.map(member => member.entityId), ['way/1', 'way/2']);
  for (const roadId of ['way/1', 'way/2']) {
    assert.equal(propertiesOf(roadId).streetEntityId, undefined);
  }
  for (const feature of collection.features) {
    assert.doesNotMatch(feature.properties.entityId, /^local:/u);
  }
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

test('interior nodes split roads and the part reaching a turn is numbered last', () => {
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
  assert.equal(roadPartsOf('way/10').length, 1, 'a road needed at both ends is not split');
  assert.equal(roadPartsOf('way/8').length, 1, 'a via way is not split');
});

test('conflicting road levels are reported with every stated fact', () => {
  const item = report.unconvertedNodes.find(node => node.entityId === 'node/307');
  assert.equal(item.kind, 'crossing');
  assert.deepEqual(item.position, [4.5, 0]);
  assert.match(item.reason, /^conflicting road levels \(roads at the node differ \(way\/4=0, way\/13=-1\)/u);
  assert.deepEqual(item['facts lost'], {entityVersion: 2, kind: 'crossing', crossing: 'uncontrolled'});
  assert.equal(featureOf('node/307'), undefined);
});

test('every unconverted node names its entity, kind, position, reason and facts', () => {
  assert.equal(report.unconvertedNodes.length, 3);
  for (const node of report.unconvertedNodes) {
    assert.ok(node.entityId);
    assert.ok(node.kind);
    assert.ok(Array.isArray(node.position));
    assert.ok(node.reason.length > 0);
    assert.ok(Object.keys(node['facts lost']).length > 0);
  }
  const turnNode = report.unconvertedNodes.find(node => node.entityId === 'node/306');
  assert.match(turnNode.reason, /from\/to name entityId only and cannot select an entityPart/u);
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
  assert.deepEqual(featureOf('node/301').geometry.coordinates, viaWay.geometry.coordinates);
  for (const entityId of ['relation/3', 'relation/4']) {
    assert.equal(byId.get(entityId).geometry.type, 'Point');
  }
});

test('broken via chains, mismatched ends and off-path points are rejected', () => {
  const brokenChain = cloneCollection();
  const chainRule = restrictionOf('relation/2', brokenChain);
  chainRule.properties.viaWays = ['way/8', 'way/12'];
  assert.throws(
    () => validateSeededRoads(brokenChain, contractsDirectory),
    /via ways must form one chain/u
  );

  const wrongEnds = cloneCollection();
  const endRule = restrictionOf('relation/2', wrongEnds);
  endRule.properties.from = 'way/6';
  assert.throws(
    () => validateSeededRoads(wrongEnds, contractsDirectory),
    /the turn must run through its via ways/u
  );

  const offPath = cloneCollection();
  const offPathRule = restrictionOf('relation/2', offPath);
  offPathRule.geometry.coordinates = [3, 1];
  assert.throws(
    () => validateSeededRoads(offPath, contractsDirectory),
    /a turn rule must stand at a junction on its via path/u
  );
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
  assert.equal(validateSeededRoads(collection, contractsDirectory).features, collection.features.length);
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
    assert.match(output, /Unconverted road node node\/306 kind stop at \[5\.5,1\]/u);
    assert.match(output, /Unconverted road node node\/307 kind crossing at \[4\.5,0\]/u);
    assert.match(output, /Unconverted road node node\/999 kind crossing at \[9,9\]/u);
    assert.match(output, /Omitted value way\/5 surface asfaltww/u);
    assert.match(output, /Street identity collision way\/1/u);
    assert.match(output, /packages\/contracts\/README\.md:227-229/u);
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
