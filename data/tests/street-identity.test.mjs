import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {pendingModel, validateCanonicalDocuments} from '../tools/validate-pending-data.mjs';
import {readContract} from '../tools/contracts.mjs';
import {canonicalDocuments} from './fixtures/canonical-documents.mjs';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
const dataRoot = path.join(repositoryRoot, 'data');
const contractsDirectory = path.join(dataRoot, 'node_modules/@ivanov-gv/map-contracts');
const fixtureDirectory = path.join(dataRoot, 'tests/fixtures/pending-v6');
const streetIdentityCases = readContract(contractsDirectory, 'fixtures/street-identity-cases.json');

function makeRoadsDocument(features) {
  const canonicalRoads = canonicalDocuments().get('roads.geojson');
  const canonicalStreetFeatures = canonicalRoads.features.filter(
    ({properties}) => properties.kind === 'street'
  );
  return {...canonicalRoads, features: [...canonicalStreetFeatures, ...features]};
}

function makeSettlementsDocument(features) {
  const canonicalSettlements = canonicalDocuments().get('settlements.geojson');
  const canonicalSettlementFeatures = canonicalSettlements.features.filter(
    ({properties}) => ['node/4001', 'way/4003'].includes(properties.entityId)
  );
  const settlementFeatures = [...canonicalSettlementFeatures];
  const existingEntityIds = new Set(settlementFeatures.map(({properties}) => properties.entityId));
  for (const feature of features) {
    const entityId = feature.properties.entityId;
    if (existingEntityIds.has(entityId)) throw new Error(`Duplicate settlement entity ID ${entityId}`);
    settlementFeatures.push(feature);
    existingEntityIds.add(entityId);
  }
  return {...canonicalSettlements, features: settlementFeatures};
}

function settlementPoint(entityId, name, place) {
  return {
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.25, 42.43]},
    properties: {
      entityId,
      entityVersion: 1,
      sourceMemberships: [{sourceEntityId: entityId, sourceEntityVersion: 1}],
      kind: 'settlement',
      name,
      place
    }
  };
}

function loadBaseDocuments() {
  const model = pendingModel(contractsDirectory);
  const documents = new Map();
  for (const filename of model.canonicalFilenames) {
    const contents = fs.readFileSync(path.join(fixtureDirectory, filename), 'utf8');
    documents.set(filename, JSON.parse(contents));
  }
  return documents;
}

test('valid street identity fixture cases pass', async t => {
  const validCases = [
    ['validScopedStreet', [settlementPoint('node/123', 'Settlement One', 'village')]],
    ['validUnscopedStreet', []],
    ['validAddressOnlyStreet', []],
    ['validSameNameTwoSettlements', [
      settlementPoint('node/123', 'Settlement One', 'village'),
      settlementPoint('node/456', 'Settlement Two', 'village')
    ]]
  ];

  for (const [caseName, settlementFeatures] of validCases) {
    await t.test(caseName, () => {
      const documents = loadBaseDocuments();
      const caseData = streetIdentityCases.roadsSchemaCases[caseName];
      documents.set('roads.geojson', makeRoadsDocument(caseData.features));
      documents.set('settlements.geojson', makeSettlementsDocument(settlementFeatures));
      assert.doesNotThrow(() => validateCanonicalDocuments(documents, {contractsDirectory}));
    });
  }
});

test('duplicate folded names within a settlement fail with their IDs', () => {
  const documents = loadBaseDocuments();
  const caseData = structuredClone(streetIdentityCases.roadsSchemaCases.invalidDuplicateScopedName);
  caseData.features[1].properties.name = '  main\t street  ';
  documents.set('roads.geojson', makeRoadsDocument(caseData.features));
  documents.set('settlements.geojson', makeSettlementsDocument([
    settlementPoint('node/123', 'Settlement One', 'village')
  ]));

  assert.throws(
    () => validateCanonicalDocuments(documents, {contractsDirectory}),
    error => {
      const firstStreet = caseData.features[0].properties;
      const secondStreet = caseData.features[1].properties;
      assert.ok(error.message.includes(caseData.expectedProducerError));
      assert.ok(error.message.includes(`${firstStreet.entityId} and ${secondStreet.entityId}`));
      assert.ok(error.message.includes('"main street"'));
      assert.ok(error.message.includes(`settlement ${firstStreet.settlementEntityId}`));
      return true;
    }
  );
});

test('duplicate unscoped names fail in their own namespace', () => {
  const documents = loadBaseDocuments();
  const caseData = streetIdentityCases.roadsSchemaCases.invalidDuplicateUnscopedName;
  documents.set('roads.geojson', makeRoadsDocument(caseData.features));
  documents.set('settlements.geojson', makeSettlementsDocument([]));

  assert.throws(
    () => validateCanonicalDocuments(documents, {contractsDirectory}),
    error => error.message.includes(caseData.expectedProducerError)
      && error.message.includes('outside every settlement')
  );
});

test('whitespace-only street names fail with their street ID', () => {
  const documents = loadBaseDocuments();
  const blankStreet = structuredClone(streetIdentityCases.roadsSchemaCases.validUnscopedStreet.features[0]);
  blankStreet.properties.entityId = 'local:550e8400-e29b-41d4-a716-446655440030';
  blankStreet.properties.name = '   ';
  const secondBlankStreet = structuredClone(blankStreet);
  secondBlankStreet.properties.entityId = 'local:550e8400-e29b-41d4-a716-446655440031';
  secondBlankStreet.properties.name = '\t';
  documents.set('roads.geojson', makeRoadsDocument([blankStreet, secondBlankStreet]));
  documents.set('settlements.geojson', makeSettlementsDocument([]));

  assert.throws(
    () => validateCanonicalDocuments(documents, {contractsDirectory}),
    new RegExp(`blank-street-name: street ${blankStreet.properties.entityId} has no name`)
  );
});

test('invalid settlement references fail schema and cross-file validation', () => {
  const docs = loadBaseDocuments();
  const invalidSettlementEntityId = streetIdentityCases.roadsSchemaCases.invalidSettlementEntityIdOnRoad;
  docs.set('roads.geojson', makeRoadsDocument(invalidSettlementEntityId.features));
  docs.set('settlements.geojson', makeSettlementsDocument([]));
  assert.throws(
    () => validateCanonicalDocuments(docs, {contractsDirectory}),
    /properties\/kind must be equal to constant/
  );

  const missingSettlementRoad = {
    type: 'Feature',
    geometry: null,
    properties: {
      entityId: 'local:550e8400-e29b-41d4-a716-446655440020',
      entityVersion: `sha256:${'f'.repeat(64)}`,
      sourceMemberships: [],
      kind: 'street',
      name: 'Missing Settlement Street',
      settlementEntityId: 'node/999999'
    }
  };
  docs.set('roads.geojson', makeRoadsDocument([missingSettlementRoad]));
  docs.set('settlements.geojson', makeSettlementsDocument([
    settlementPoint('node/123', 'Settlement One', 'village')
  ]));
  assert.throws(
    () => validateCanonicalDocuments(docs, {contractsDirectory}),
    /does not exist in settlements\.geojson/
  );
});