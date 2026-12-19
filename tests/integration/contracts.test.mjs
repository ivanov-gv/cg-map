import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {dataRoot, dataToolURL} from '../data-root.mjs';
import {contractsDirectory, publishedContractsRoot, readContractJSON} from '../contracts-root.mjs';
import {categories} from '../../apps/web/src/shared/core.js';
import {pinnedContractsRoot} from '../../apps/web/tests/pinned-contracts.mjs';
import {parseVisibilityConfig} from '../../dist/web/map-core/place-visibility.js';

test('web categories agree with the published place contract', () => {
  const contract = readContractJSON('places.schema.json');
  assert.deepEqual(Object.keys(categories).filter(key => key !== 'all').sort(), contract.properties.properties.properties.category.enum.slice().sort());
});

test('data producer validates canonical owner positions against the selected contract', async () => {
  const {validateCanonicalMapCatalog} = await import(dataToolURL('validate-pending-data.mjs'));
  const {validCatalog} = readContractJSON('fixtures/map-catalog-cases.json');
  const storedPositionWithoutRole = validCatalog.entities.find(entity => entity.entityId === 'way/102');
  const pointOwner = validCatalog.entities.find(entity => entity.entityId === 'node/11445836869');
  const road = validCatalog.entities.find(entity => entity.owner === 'roads.geojson' && entity.kind !== 'street');

  assert.deepEqual(storedPositionWithoutRole.iconPoint, [19.25, 42.43]);
  assert.deepEqual(pointOwner.iconPoint, [19.26, 42.44]);
  assert.ok(road);
  road.links.bridgeEntityId = 'relation/3085030';
  assert.doesNotThrow(() => validateCanonicalMapCatalog(validCatalog, {contractsDirectory}));

  const roadWithIconPoint = structuredClone(validCatalog);
  roadWithIconPoint.entities.find(entity => entity.owner === 'roads.geojson').iconPoint = [19.27, 42.45];
  assert.throws(
    () => validateCanonicalMapCatalog(roadWithIconPoint, {contractsDirectory}),
    /map-catalog\.json/
  );
});

test('canonical HEAD contracts validate places and transit routes and app data retains new fields', async () => {
  const {readCanonicalBundle} = await import(dataToolURL('editor-bundle.mjs'));
  const {compileCanonicalAppData} = await import(dataToolURL('canonical-app-data.mjs'));
  const sourceDirectory = path.join(dataRoot, 'sources');
  const {documents} = readCanonicalBundle(sourceDirectory, contractsDirectory, {allowAdditionalFiles: true});
  const place = documents.get('places.geojson').features.find(({properties}) =>
    Object.hasOwn(properties, 'ref:epodgorica')
  );
  const transitVariant = documents.get('transit-routes.json').variants.find(variant => Array.isArray(variant.path));

  assert.ok(place, 'canonical places must include a ref:epodgorica place');
  assert.ok(transitVariant, 'canonical transit routes must include a variant with a path');

  const appData = compileCanonicalAppData(documents);
  const appPlace = appData.entities.find(({entityId}) => entityId === place.properties.entityId);
  const appTransitVariant = appData.transitRoutes.variants.find(({entityId}) => entityId === transitVariant.entityId);

  assert.equal(
    appPlace?.facts['ref:epodgorica'],
    place.properties['ref:epodgorica'],
    `app data must retain ref:epodgorica for ${place.properties.entityId}`
  );
  assert.deepEqual(
    appTransitVariant?.path,
    transitVariant.path,
    `app data must retain the path for transit variant ${transitVariant.entityId}`
  );
});

test('the backend keeps a byte-identical copy of the pinned direction fixture', () => {
  const pinnedFixture = path.join(publishedContractsRoot(), 'fixtures/vehicle-direction-cases.json');
  const backendCopy = new URL(
    '../../services/backend/internal/service/vehicles/testdata/vehicle-direction-cases.json',
    import.meta.url
  );
  assert.deepEqual(fs.readFileSync(backendCopy), fs.readFileSync(pinnedFixture));
});

test('web artifact includes the visibility configuration from Web’s pinned contracts package', () => {
  const raw = fs.readFileSync(path.join(pinnedContractsRoot, 'place-visibility.json'));
  const config = parseVisibilityConfig(JSON.parse(raw));
  const levelSchema = JSON.parse(
    fs.readFileSync(path.join(pinnedContractsRoot, 'places.schema.json'))
  ).properties.properties.properties.visibilityLevel;
  assert.deepEqual([levelSchema.minimum, levelSchema.maximum], [config.levels[0], config.levels.at(-1)]);
  assert.deepEqual(fs.readFileSync('dist/web/data/place-visibility.json'), raw);
  assert.ok(JSON.parse(fs.readFileSync('dist/web/data/manifest.json')).shell.includes('data/place-visibility.json'));
});

test('the contracts helper uses the repository pin by default and the candidate in a published run', t => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-map-contracts-root-'));
  t.after(() => fs.rmSync(temporaryRoot, {recursive: true, force: true}));
  const helper = path.join(temporaryRoot, 'tests/contracts-root.mjs');
  fs.mkdirSync(path.dirname(helper), {recursive: true});
  fs.copyFileSync(new URL('../contracts-root.mjs', import.meta.url), helper);
  fs.writeFileSync(path.join(temporaryRoot, 'package.json'), JSON.stringify({name: 'repository-manifest'}));

  const writePackage = (parent, version) => {
    const packageRoot = path.join(parent, 'node_modules/@ivanov-gv/map-contracts');
    fs.mkdirSync(packageRoot, {recursive: true});
    fs.writeFileSync(
      path.join(packageRoot, 'package.json'),
      JSON.stringify({name: '@ivanov-gv/map-contracts', version})
    );
  };
  writePackage(temporaryRoot, '0.1.0');
  writePackage(path.join(temporaryRoot, 'tests'), '0.2.0');

  const runHelper = (args, version) => {
    const environment = {...process.env, MAP_CONTRACTS_ROOT: path.join(temporaryRoot, 'contracts')};
    if (version) environment.MAP_CONTRACTS_VERSION = version;
    else delete environment.MAP_CONTRACTS_VERSION;
    return execFileSync(process.execPath, [helper, ...args], {
      cwd: temporaryRoot,
      encoding: 'utf8',
      env: environment
    }).trim();
  };
  const resolvePublishedRoot = version => {
    const script = `import {publishedContractsRoot} from ${JSON.stringify(pathToFileURL(helper).href)}; console.log(publishedContractsRoot());`;
    const environment = {...process.env};
    if (version) environment.MAP_CONTRACTS_VERSION = version;
    else delete environment.MAP_CONTRACTS_VERSION;
    return execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: temporaryRoot,
      encoding: 'utf8',
      env: environment
    }).trim();
  };

  assert.equal(
    resolvePublishedRoot(),
    path.join(temporaryRoot, 'node_modules/@ivanov-gv/map-contracts'),
    'a HEAD run must ignore a leftover tests candidate'
  );
  assert.equal(
    resolvePublishedRoot('0.2.0'),
    path.join(temporaryRoot, 'tests/node_modules/@ivanov-gv/map-contracts'),
    'a published run must test the candidate it installed'
  );
  assert.equal(
    runHelper(['--published'], undefined),
    path.join(temporaryRoot, 'tests/node_modules/@ivanov-gv/map-contracts'),
    'the --published flag must select the candidate'
  );
});
