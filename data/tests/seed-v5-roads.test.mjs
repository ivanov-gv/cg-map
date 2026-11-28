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
const featuresOfRoad = entityId => collection.features.filter(feature => feature.properties.entityId === entityId);
const roadPartsOf = entityId => featuresOfRoad(entityId).filter(feature => feature.geometry.type === 'LineString');

test('one street object stores a folded name and its roads link to it', () => {
  const streets = featuresOf('street');
  assert.equal(streets.length, 1);
  const [street] = streets;
  assert.match(street.properties.entityId, /^local:[0-9a-f-]{36}$/);
  assert.match(street.properties.entityVersion, /^sha256:[a-f0-9]{64}$/);
  assert.equal(street.properties.name, 'Main Street');
  assert.equal(street.properties['name:en'], 'Main Street');
  assert.equal(street.geometry, null);
  for (const roadId of ['way/1', 'way/2']) {
    assert.equal(propertiesOf(roadId).streetEntityId, street.properties.entityId);
  }
  assert.equal(propertiesOf('way/1').entityVersion, 2);
  assert.equal(propertiesOf('way/3').streetEntityId, undefined);
});

test('main paths take their class from land cover and trails keep theirs', () => {
  assert.equal(propertiesOf('way/3').pathClass, 'park');
  assert.equal(propertiesOf('way/4').pathClass, 'city');
  assert.equal(propertiesOf('way/5').pathClass, 'trail');
  assert.equal(propertiesOf('way/5').surface, undefined, 'an unnamed contract value is not guessed at');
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
  assert.equal(propertiesOf('node/203').crossing, 'uncontrolled');

  const viaParts = roadPartsOf('way/9');
  assert.equal(viaParts.length, 2);
  assert.equal(propertiesOf('node/305').junctionKind, 'give_way');

  assert.equal(roadPartsOf('way/10').length, 1, 'a road with conflicting turn ends stays whole');
  assert.deepEqual(report.unconvertedNodes, [
    {nodeId: 'node/306', reason: 'road kept whole for turn rules'},
    {nodeId: 'node/999', reason: 'no road vertex'}
  ]);
  assert.equal(featureOf('node/306'), undefined);
  assert.equal(featureOf('node/999'), undefined);
});

test('junctions store stated level and crossing facts', () => {
  assert.equal(propertiesOf('node/104').level, 1);
  assert.equal(propertiesOf('node/101').crossing, 'zebra');
  assert.equal(propertiesOf('node/300').traffic_signals, 'signal');
  assert.equal(propertiesOf('node/101').entityVersion, 4, 'a published node keeps its version');
  assert.match(propertiesOf('node/301').entityVersion, /^sha256:[a-f0-9]{64}$/, 'a derived node has a content version');
  for (const junction of featuresOf('junction')) {
    assert.equal(junction.geometry.type, 'Point');
    assert.ok(['level', 'crossing', 'traffic_signals', 'junctionKind'].some(field =>
      junction.properties[field] !== undefined));
  }
});

test('turn rules stand at their junctions and name roads and via links in the same file', () => {
  const restrictions = featuresOf('restriction');
  assert.equal(restrictions.length, 4);
  const byId = new Map(restrictions.map(feature => [feature.properties.entityId, feature]));
  const first = byId.get('relation/1');
  assert.deepEqual(first.geometry.coordinates, [2, 0]);
  assert.deepEqual(first.properties.viaNodes, ['node/300']);
  assert.equal(first.properties.from, 'way/6');
  assert.equal(first.properties.to, 'way/7');
  const viaWay = byId.get('relation/2');
  assert.deepEqual(viaWay.geometry.coordinates, [2, 1]);
  assert.deepEqual(viaWay.properties.viaWays, ['way/8']);
  assert.equal(viaWay.properties.viaNodes, undefined);
  assert.deepEqual(featureOf('node/301').geometry.coordinates, viaWay.geometry.coordinates);
  for (const entityId of ['relation/3', 'relation/4']) {
    assert.equal(byId.get(entityId).geometry.type, 'Point');
  }
});

test('the seeder validates its output and writes only to its output directory', () => {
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
  try {
    main([
      outputDirectory,
      '--sources-directory', sourceDirectory,
      '--contracts-directory', contractsDirectory
    ]);
    assert.equal(fs.readFileSync(path.join(outputDirectory, 'roads.geojson'), 'utf8'), bytes);
    assert.throws(
      () => main([
        path.join(import.meta.dirname, '../sources'),
        '--sources-directory', sourceDirectory,
        '--contracts-directory', contractsDirectory
      ]),
      /refuses to write into data\/sources/
    );
  } finally {
    fs.rmSync(outputDirectory, {recursive: true, force: true});
  }
});
