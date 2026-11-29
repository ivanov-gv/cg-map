import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {checkVersion5Files, validateShadeFeatures} from '../tools/v5/checks.mjs';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const contractsDirectory = path.join(repositoryRoot, 'packages/contracts');
const fixturesDirectory = path.join(repositoryRoot, 'data/tests/fixtures/v5-checks');
const greenKinds = JSON.parse(fs.readFileSync(
  path.join(repositoryRoot, 'data/tests/fixtures/seed-v5/provenance.json'),
  'utf8'
)).relief.buildParameters.greenKinds;
const filenames = [
  'surface.geojson', 'roads.geojson', 'bridges.geojson', 'railways.geojson', 'buildings.geojson',
  'places.geojson', 'settlements.geojson', 'relief.geojson', 'canyon-rims.geojson',
  'transport-stops.geojson', 'transit-network.json', 'transit-routes.json'
];
const python = process.env.PYTHON || 'python3';

function loadFiles() {
  return Object.fromEntries(filenames.map(filename => [
    filename,
    structuredClone(JSON.parse(fs.readFileSync(path.join(fixturesDirectory, filename), 'utf8')))
  ]));
}

function findFeature(files, filename, entityId, entityPart) {
  const feature = files[filename].features.find(candidate =>
    candidate.properties.entityId === entityId &&
    (entityPart === undefined || candidate.properties.entityPart === entityPart));
  assert.ok(feature, `${filename} fixture has no ${entityId} part ${entityPart ?? ''}`);
  return feature;
}

function checkFiles(files) {
  return checkVersion5Files(files, {contractsDirectory, python, requireAllFiles: true});
}

// One named mutation per rule. Every case starts from the reviewed fixture shape, so a case cannot inherit another
// case's damage.
const cases = [
  ['an identity copy is refused', files => {
    findFeature(files, 'places.geojson', 'node/40').properties.id = 'node/40';
  }, /id is not a version-5 places\.geojson field/u],
  ['a Feature.id is refused', files => {
    findFeature(files, 'places.geojson', 'node/40').id = 'node/40';
  }, /Feature\.id copies entityId/u],
  ['a duplicate identity is refused', files => {
    const features = files['places.geojson'].features;
    features.push(structuredClone(features[0]));
  }, /duplicate entityId or entityPart: node\/40/u],
  ['a repeated split part is refused', files => {
    files['roads.geojson'].features.push(structuredClone(findFeature(files, 'roads.geojson', 'way/1', 0)));
  }, /duplicate entityId or entityPart: way\/1/u],
  ['an upstream identity needs a valid version', files => {
    findFeature(files, 'places.geojson', 'node/40').properties.entityVersion = 'not-a-version';
  }, /invalid entityVersion for this source/u],
  ['the entity schema version is fixed', files => {
    files['places.geojson'].entitySchemaVersion = 2;
  }, /entitySchemaVersion/u],
  ['a kind needs its contract geometry', files => {
    const rail = findFeature(files, 'railways.geojson', 'way/21');
    rail.geometry = {type: 'Point', coordinates: [19.2, 42.4]};
  }, /rail has the wrong geometry/u],
  ['coordinates are WGS84 positions', files => {
    findFeature(files, 'places.geojson', 'node/40').geometry.coordinates = [200, 42];
  }, /invalid geometry: not a WGS84 position/u],
  ['polygon rings close', files => {
    const ring = findFeature(files, 'buildings.geojson', 'way/30').geometry.coordinates[0];
    ring.pop();
  }, /unclosed polygon ring/u],
  ['polygon edges do not cross', files => {
    findFeature(files, 'buildings.geojson', 'way/30').geometry.coordinates = [[
      [19.2, 42.402], [19.202, 42.404], [19.202, 42.402], [19.2, 42.404], [19.2, 42.402]
    ]];
  }, /invalid geometry: ring edges cross or touch/u],
  ['released-only fields are refused', files => {
    findFeature(files, 'settlements.geojson', 'node/50').properties.rank = 1;
  }, /rank is not a version-5 settlements\.geojson field/u],
  ['enumerations are closed', files => {
    findFeature(files, 'places.geojson', 'node/40').properties.kind = 'unknown';
  }, /invalid kind: unsupported value/u],
  ['text fields respect their length', files => {
    findFeature(files, 'places.geojson', 'node/40').properties.name = 'x'.repeat(121);
  }, /invalid name: wrong length or type/u],
  ['identity patterns are checked', files => {
    findFeature(files, 'surface.geojson', 'ne:ME-CITY').properties['ISO3166-2'] = 'XX';
  }, /invalid ISO3166-2/u],
  ['placeholder house numbers are refused', files => {
    findFeature(files, 'buildings.geojson', 'way/30').properties['addr:housenumber'] = 'bezbroja';
  }, /invalid addr:housenumber: forbidden value/u],
  ['ignored separators do not hide a placeholder', files => {
    findFeature(files, 'buildings.geojson', 'way/30').properties['addr:housenumber'] = 'b.b';
  }, /invalid addr:housenumber: forbidden value/u],
  ['integer fields reject fractions', files => {
    findFeature(files, 'relief.geojson', 'derived:contour-100').properties.elevation = 100.5;
  }, /invalid elevation: not an integer/u],
  ['contour elevations use the stored step', files => {
    findFeature(files, 'relief.geojson', 'derived:contour-100').properties.elevation = 101;
  }, /invalid elevation: not a multiple/u],
  ['numeric maxima are checked', files => {
    findFeature(files, 'canyon-rims.geojson', 'derived:canyon-rim-1').properties.height = 2601;
  }, /invalid height: above maximum/u],
  ['exclusive maxima are checked', files => {
    findFeature(files, 'buildings.geojson', 'way/30').properties.labelBearing = 360;
  }, /invalid labelBearing: at or above maximum/u],
  ['required fields stay present', files => {
    delete findFeature(files, 'places.geojson', 'node/40').properties.name;
  }, /missing name/u],
  ['per-kind required fields stay present', files => {
    delete findFeature(files, 'settlements.geojson', 'node/50').properties.place;
  }, /missing place/u],
  ['fields belong to the stated kind', files => {
    findFeature(files, 'surface.geojson', 'way/100').properties.destination = true;
    findFeature(files, 'surface.geojson', 'ne:ME-CITY').properties.destination = true;
  }, /destination belongs to another kind/u],
  ['a stated POI kind needs its icon point', files => {
    delete findFeature(files, 'surface.geojson', 'way/11').properties.iconPoint;
  }, /iconPoint is required with a stated poiKind/u],
  ['a cross-file link resolves in the named file', files => {
    findFeature(files, 'places.geojson', 'node/40').properties.buildingEntityId = 'way/999';
  }, /unresolved buildingEntityId way\/999 in buildings\.geojson/u],
  ['a cross-file link names the right kind', files => {
    findFeature(files, 'roads.geojson', 'way/1', 0).properties.streetEntityId = 'node/1';
  }, /streetEntityId is not a street/u],
  ['a within-file link resolves', files => {
    findFeature(files, 'buildings.geojson', 'node/30').properties.buildingEntityId = 'way/999';
  }, /unresolved buildingEntityId way\/999 in buildings\.geojson/u],
  ['a road end names a junction', files => {
    findFeature(files, 'roads.geojson', 'way/1', 0).properties.startNode = 'way/2';
  }, /startNode is not a junction/u],
  ['a turn names roads', files => {
    findFeature(files, 'roads.geojson', 'relation/1').properties.from = 'node/1';
  }, /from is not a road/u],
  ['a via node names a junction', files => {
    findFeature(files, 'roads.geojson', 'relation/1').properties.viaNodes =
      ['local:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'];
  }, /viaNodes does not name a junction/u],
  ['the frame has no gap', files => {
    findFeature(files, 'surface.geojson', 'derived:ocean').geometry.coordinates = [[
      [19.22, 42.4], [19.23, 42.4], [19.23, 42.41], [19.22, 42.41], [19.22, 42.4]
    ], [
      [19.222, 42.402], [19.224, 42.402], [19.224, 42.404], [19.222, 42.404], [19.222, 42.402]
    ]];
  }, /frame polygons leave a gap/u],
  ['shared frame borders are equal', files => {
    findFeature(files, 'surface.geojson', 'ne:ME-NORTH').geometry.coordinates[0][2][1] = 42.4101;
  }, /shared borders differ from/u],
  ['frame polygons do not overlap', files => {
    findFeature(files, 'surface.geojson', 'ne:ME-NORTH').geometry = structuredClone(
      findFeature(files, 'surface.geojson', 'ne:ME-CITY').geometry
    );
  }, /shared borders overlap/u],
  ['a shade is stored as a MultiPolygon', files => {
    const shade = findFeature(files, 'surface.geojson', 'derived:shade-park');
    shade.geometry = {type: 'Polygon', coordinates: shade.geometry.coordinates[0]};
  }, /a shade needs a MultiPolygon/u],
  ['one shade belongs to one green area', files => {
    const shade = structuredClone(findFeature(files, 'surface.geojson', 'derived:shade-park'));
    shade.properties.entityId = 'derived:shade-park-2';
    files['surface.geojson'].features.push(shade);
  }, /at most one shade per green area: way\/100/u],
  ['a shade stays inside its green area', files => {
    findFeature(files, 'surface.geojson', 'derived:shade-park').geometry.coordinates = [[[
      [19.201, 42.401], [19.202, 42.401], [19.202, 42.402], [19.201, 42.402], [19.201, 42.401]
    ]]];
  }, /shade is outside greenAreaEntityId way\/100/u],
  ['a water area names a waterway line', files => {
    const area = findFeature(files, 'surface.geojson', 'way/11');
    const target = findFeature(files, 'surface.geojson', 'way/13');
    area.properties.kind = 'river';
    delete area.properties.iconPoint;
    delete area.properties.poiKind;
    target.properties.kind = 'ditch';
    area.properties.riverEntityId = 'way/13';
  }, /riverEntityId way\/13 is not a river, stream or canal line/u],
  ['a waterway area is valid', files => {
    findFeature(files, 'surface.geojson', 'way/13').geometry = structuredClone(
      findFeature(files, 'surface.geojson', 'way/11').geometry
    );
  }, null],
  ['a water area does not name a river area', files => {
    const area = findFeature(files, 'surface.geojson', 'way/11');
    const target = findFeature(files, 'surface.geojson', 'way/13');
    area.properties.kind = 'river';
    delete area.properties.iconPoint;
    delete area.properties.poiKind;
    target.properties.kind = 'river';
    target.geometry = structuredClone(area.geometry);
    area.properties.riverEntityId = 'way/13';
  }, /riverEntityId way\/13 is not a river, stream or canal line/u],
  ['a lake icon lies inside the lake', files => {
    findFeature(files, 'surface.geojson', 'way/11').properties.iconPoint = [19.2, 42.4];
  }, /iconPoint is outside the lake/u],
  ['a municipality label lies inside it', files => {
    findFeature(files, 'surface.geojson', 'ne:ME-CITY').properties.labelPoint = [19.23, 42.41];
  }, /labelPoint is outside the municipality/u],
  ['a green label line lies inside its area', files => {
    findFeature(files, 'surface.geojson', 'way/100').properties.labelLine = [[19.23, 42.41], [19.232, 42.412]];
  }, /labelLine is outside park/u],
  ['waterway flags are typed', files => {
    findFeature(files, 'surface.geojson', 'way/13').properties.intermittent = 'maybe';
  }, /invalid intermittent/u],
  ['an entrance lies on its building outline', files => {
    findFeature(files, 'buildings.geojson', 'node/30').geometry.coordinates = [19.201, 42.403];
  }, /an entrance must lie on its building outline/u],
  ['a building label lies inside it', files => {
    findFeature(files, 'buildings.geojson', 'way/30').properties.labelPoint = [19.203, 42.405];
  }, /labelPoint is outside the building/u],
  ['a building icon lies inside it', files => {
    findFeature(files, 'buildings.geojson', 'way/30').properties.iconPoint = [19.203, 42.405];
  }, /iconPoint is outside the building/u],
  ['bridge decks do not overlap', files => {
    const features = files['bridges.geojson'].features;
    const deck = structuredClone(features[0]);
    deck.properties.entityId = 'way/22';
    features.push(deck);
  }, /bridge decks overlap/u],
  ['a settlement owns at most one area', files => {
    const features = files['settlements.geojson'].features;
    const area = structuredClone(features[1]);
    area.properties.entityId = 'way/51';
    features.push(area);
  }, /a settlement has more than one area/u],
  ['a summit is above its enclosing contours', files => {
    findFeature(files, 'relief.geojson', 'node/60').properties.ele = 50;
  }, /summit Peak \(50 m\) is below enclosing contour 100 m/u],
  ['contours do not cross', files => {
    const features = files['relief.geojson'].features;
    const contour = structuredClone(features[0]);
    contour.properties.entityId = 'derived:contour-120';
    contour.properties.elevation = 120;
    contour.geometry.coordinates = [
      [19.202, 42.401], [19.206, 42.401], [19.206, 42.407], [19.202, 42.407], [19.202, 42.401]
    ];
    features.push(contour);
  }, /contours .* and .* cross/u],
  ['stop IDs are unique', files => {
    files['transport-stops.geojson'].features[1].properties.stopId = '1';
  }, /duplicate stopId 1/u],
  ['a route stop exists in the stop file', files => {
    files['transit-routes.json'].routes[0].directions[0].stops[0] = '9';
  }, /unresolved stopId 9/u],
  ['network offsets start at zero and do not decrease', files => {
    files['transit-network.json'].patterns[0].offsets = [120, 0];
  }, /Invalid trip offsets/u],
  ['a junction states a fact', files => {
    delete findFeature(files, 'roads.geojson', 'node/1').properties.junctionKind;
  }, /a junction must state a fact/u],
  ['a junction lies where its roads end', files => {
    findFeature(files, 'roads.geojson', 'node/1').geometry.coordinates = [19.201, 42.403];
  }, /a junction must stay where its roads end/u],
  ['a road split copies only the identity', files => {
    findFeature(files, 'roads.geojson', 'way/1', 1).properties.name = 'Main Street';
  }, /only a street stores a name/u],
  ['a via node is shared by both roads', files => {
    const restriction = findFeature(files, 'roads.geojson', 'relation/1');
    restriction.properties.viaNodes = ['node/3'];
    restriction.geometry.coordinates = [19.208, 42.402];
  }, /both roads must end at its via junction/u],
  ['via ways form one chain', files => {
    findFeature(files, 'roads.geojson', 'relation/2').properties.viaWays = ['way/1'];
  }, /via ways must form one chain|the turn must run through its via ways/u],
  ['a via-way rule stands at a junction on its path', files => {
    const roads = files['roads.geojson'].features;
    for (const [entityId, coordinates, startNode] of [
      ['way/5', [[19.208, 42.402], [19.209, 42.402]], 'node/3'],
      ['way/6', [[19.209, 42.402], [19.212, 42.402]], undefined]
    ]) {
      roads.push({
        type: 'Feature',
        properties: {
          entityId,
          entityVersion: 2,
          kind: 'residential',
          pathClass: 'city',
          streetEntityId: 'local:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          ...(startNode ? {startNode} : {})
        },
        geometry: {type: 'LineString', coordinates}
      });
    }
    const restriction = findFeature(files, 'roads.geojson', 'relation/2');
    restriction.properties.to = 'way/6';
    restriction.properties.viaWays = ['way/5'];
    restriction.geometry.coordinates = [19.209, 42.402];
  }, /a turn rule must stand at a junction on its via path/u],
  ['a turn rule needs a via link', files => {
    delete findFeature(files, 'roads.geojson', 'relation/1').properties.viaNodes;
  }, /a turn rule needs a via link/u]
];

test('the version-5 fixtures pass every file and cross-file rule', () => {
  assert.deepEqual(checkFiles(loadFiles()), []);
});

test('each version-5 rule names the bad file and the problem', () => {
  const failures = [];
  for (const [name, mutate, expected] of cases) {
    const files = loadFiles();
    mutate(files);
    const problems = checkFiles(files);
    if (expected && !problems.some(problem => expected.test(problem))) {
      failures.push(`${name}: expected ${expected} in ${JSON.stringify(problems)}`);
    }
    if (!expected && problems.length > 0) {
      failures.push(`${name}: expected no problems, got ${JSON.stringify(problems)}`);
    }
  }
  assert.deepEqual(failures, []);
});

test('a stored but optional labelLine stays inside its area', () => {
  const files = loadFiles();
  delete findFeature(files, 'surface.geojson', 'way/100').properties.labelLine;
  assert.deepEqual(checkFiles(files), []);
});

test('a water area may link any waterway line kind', () => {
  for (const target of ['river', 'canal', 'stream']) {
    const files = loadFiles();
    const area = findFeature(files, 'surface.geojson', 'way/11');
    const line = findFeature(files, 'surface.geojson', 'way/14');
    area.properties.kind = 'river';
    delete area.properties.iconPoint;
    delete area.properties.poiKind;
    line.properties.kind = target;
    area.properties.riverEntityId = 'way/14';
    assert.deepEqual(checkVersion5Files(files, {contractsDirectory, python}), []);
  }
});

test('a version-5 Feature.id copy is refused even without an identity property copy', () => {
  const files = loadFiles();
  const feature = findFeature(files, 'places.geojson', 'node/40');
  assert.equal(Object.hasOwn(feature.properties, 'id'), false);
  feature.id = 'node/40';
  const problems = checkFiles(files);
  assert.ok(problems.some(problem => /Feature\.id copies entityId/u.test(problem)), JSON.stringify(problems));
});

test('contract geometry and link keys take over when the pinned rule states them', () => {
  const scratch = path.join(repositoryRoot, '.build/scratch/v5-contract-rules');
  fs.mkdirSync(scratch, {recursive: true});
  try {
    const contract = JSON.parse(fs.readFileSync(path.join(contractsDirectory, 'editor-layers.json'), 'utf8'));
    const surface = contract.bundleRules['5'].layers['surface.geojson'];
    surface.geometriesForKinds = {
      river: {area: ['Polygon', 'MultiPolygon'], line: ['LineString']},
      canal: {area: ['Polygon', 'MultiPolygon'], line: ['LineString']},
      stream: {area: ['Polygon', 'MultiPolygon'], line: ['LineString']}
    };
    surface.properties.riverEntityId = {
      pattern: surface.properties.riverEntityId.pattern,
      reference: 'surface.geojson',
      allowedForKinds: ['river', 'canal', 'stream'],
      allowedGeometryRole: 'area',
      referenceKinds: {line: ['river', 'stream', 'canal']}
    };
    for (const name of fs.readdirSync(contractsDirectory)) {
      const source = path.join(contractsDirectory, name);
      if (fs.statSync(source).isFile()) fs.copyFileSync(source, path.join(scratch, name));
    }
    fs.writeFileSync(path.join(scratch, 'editor-layers.json'), `${JSON.stringify(contract, null, 2)}\n`);
    const files = loadFiles();
    const area = findFeature(files, 'surface.geojson', 'way/11');
    area.properties.kind = 'river';
    delete area.properties.iconPoint;
    delete area.properties.poiKind;
    area.properties.riverEntityId = 'way/14';
    assert.deepEqual(checkVersion5Files(files, {
      contractsDirectory: scratch,
      python,
      requireAllFiles: true
    }), []);

    const lake = loadFiles();
    const lakeArea = findFeature(lake, 'surface.geojson', 'way/11');
    lakeArea.properties.kind = 'reservoir';
    delete lakeArea.properties.iconPoint;
    delete lakeArea.properties.poiKind;
    lakeArea.properties.labelLine = [[19.207, 42.407], [19.208, 42.408]];
    const problems = checkVersion5Files(lake, {contractsDirectory: scratch, python, requireAllFiles: true});
    assert.ok(problems.some(problem =>
      /riverEntityId belongs to another kind|riverEntityId belongs on a area/u.test(problem)), JSON.stringify(problems));
  } finally {
    fs.rmSync(scratch, {recursive: true, force: true});
  }
});

test('the shade seeder and the file check share the green-area rules', () => {
  const files = loadFiles();
  const shade = structuredClone(findFeature(files, 'surface.geojson', 'derived:shade-park'));
  shade.properties.greenAreaEntityId = 'way/999';
  assert.throws(
    () => validateShadeFeatures([shade], files['surface.geojson'], {contractsDirectory, greenKinds}),
    /greenAreaEntityId way\/999 has no green area in surface\.geojson/u
  );
});
