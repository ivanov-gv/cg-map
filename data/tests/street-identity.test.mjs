import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  pendingModel,
  validateCanonicalDocuments
} from '../tools/validate-pending-data.mjs';
import {readContract} from '../tools/contracts.mjs';
import {canonicalDocuments} from './fixtures/canonical-documents.mjs';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
const contractsDirectory = process.env.MAP_CONTRACTS_DIRECTORY ?? path.join(repositoryRoot, 'packages/contracts');
const fixtureDirectory = path.join(repositoryRoot, 'data/tests/fixtures/pending-v6');

// Load the fixture cases from contracts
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
  const existingEntityIds = new Set(canonicalSettlementFeatures.map(({properties}) => properties.entityId));
  const settlementFeatures = [...canonicalSettlementFeatures];
  for (const feature of features) {
    if (existingEntityIds.has(feature.properties.entityId)) continue;
    settlementFeatures.push(feature);
    existingEntityIds.add(feature.properties.entityId);
  }
  return {...canonicalSettlements, features: settlementFeatures};
}

function loadBaseDocuments() {
  const model = pendingModel(contractsDirectory);
  const documents = new Map();
  for (const filename of model.canonicalFilenames) {
    const file = path.join(fixtureDirectory, filename);
    const contents = fs.readFileSync(file, 'utf8');
    documents.set(filename, JSON.parse(contents));
  }
  return documents;
}

test('street identity: valid scoped street passes', () => {
  const docs = loadBaseDocuments();
  const roads = makeRoadsDocument(streetIdentityCases.roadsSchemaCases.validScopedStreet.features);
  const settlements = makeSettlementsDocument([
    {
      type: 'Feature',
      geometry: {type: 'Point', coordinates: [19.25, 42.43]},
      properties: {
        entityId: 'node/123',
        entityVersion: 1,
        sourceMemberships: [{sourceEntityId: 'node/123', sourceEntityVersion: 1}],
        kind: 'settlement',
        name: 'Settlement One',
        place: 'village'
      }
    }
  ]);
  docs.set('roads.geojson', roads);
  docs.set('settlements.geojson', settlements);
  assert.doesNotThrow(() => validateCanonicalDocuments(docs, {contractsDirectory}));
});

test('street identity: valid unscoped street passes', () => {
  const docs = loadBaseDocuments();
  const roads = makeRoadsDocument(streetIdentityCases.roadsSchemaCases.validUnscopedStreet.features);
  const settlements = makeSettlementsDocument([]);
  docs.set('roads.geojson', roads);
  docs.set('settlements.geojson', settlements);
  assert.doesNotThrow(() => validateCanonicalDocuments(docs, {contractsDirectory}));
});

test('street identity: valid address-only street passes', () => {
  const docs = loadBaseDocuments();
  const roads = makeRoadsDocument(streetIdentityCases.roadsSchemaCases.validAddressOnlyStreet.features);
  const settlements = makeSettlementsDocument([]);
  docs.set('roads.geojson', roads);
  docs.set('settlements.geojson', settlements);
  assert.doesNotThrow(() => validateCanonicalDocuments(docs, {contractsDirectory}));
});

test('street identity: invalid duplicate scoped name fails with expectedProducerError', () => {
  const docs = loadBaseDocuments();
  const caseData = structuredClone(streetIdentityCases.roadsSchemaCases.invalidDuplicateScopedName);
  caseData.features[1].properties.name = '  main\t street  ';
  const roads = makeRoadsDocument(caseData.features);
  const settlements = makeSettlementsDocument([
    {
      type: 'Feature',
      geometry: {type: 'Point', coordinates: [19.25, 42.43]},
      properties: {
        entityId: 'node/123',
        entityVersion: 1,
        sourceMemberships: [{sourceEntityId: 'node/123', sourceEntityVersion: 1}],
        kind: 'settlement',
        name: 'Settlement One',
        place: 'village'
      }
    }
  ]);
  docs.set('roads.geojson', roads);
  docs.set('settlements.geojson', settlements);
  assert.throws(
    () => validateCanonicalDocuments(docs, {contractsDirectory}),
    error => {
      const firstStreet = caseData.features[0].properties;
      const secondStreet = caseData.features[1].properties;
      assert.ok(error.message.includes(caseData.expectedProducerError));
      assert.ok(error.message.includes(`${firstStreet.entityId} and ${secondStreet.entityId}`));
      assert.ok(error.message.includes('"main street"'));
      assert.ok(error.message.includes(`settlement ${firstStreet.settlementEntityId}`));
      return true;
    },
    `Expected error ${caseData.expectedProducerError} for duplicate scoped street name`
  );
});

test('street identity: invalid duplicate unscoped name fails with expectedProducerError', () => {
  const docs = loadBaseDocuments();
  const caseData = streetIdentityCases.roadsSchemaCases.invalidDuplicateUnscopedName;
  const roads = makeRoadsDocument(caseData.features);
  const settlements = makeSettlementsDocument([]);
  docs.set('roads.geojson', roads);
  docs.set('settlements.geojson', settlements);
  assert.throws(
    () => validateCanonicalDocuments(docs, {contractsDirectory}),
    error => {
      assert.ok(error.message.includes(caseData.expectedProducerError));
      assert.ok(error.message.includes('no settlement'));
      return true;
    },
    `Expected error ${caseData.expectedProducerError} for duplicate unscoped street name`
  );
});

test('street identity: valid same name two settlements passes', () => {
  const docs = loadBaseDocuments();
  const caseData = streetIdentityCases.roadsSchemaCases.validSameNameTwoSettlements;
  const roads = makeRoadsDocument(caseData.features);
  const settlements = makeSettlementsDocument([
    {
      type: 'Feature',
      geometry: {type: 'Point', coordinates: [19.25, 42.43]},
      properties: {
        entityId: 'node/123',
        entityVersion: 1,
        sourceMemberships: [{sourceEntityId: 'node/123', sourceEntityVersion: 1}],
        kind: 'settlement',
        name: 'Settlement One',
        place: 'village'
      }
    },
    {
      type: 'Feature',
      geometry: {type: 'Point', coordinates: [19.35, 42.43]},
      properties: {
        entityId: 'node/456',
        entityVersion: 1,
        sourceMemberships: [{sourceEntityId: 'node/456', sourceEntityVersion: 1}],
        kind: 'settlement',
        name: 'Settlement Two',
        place: 'village'
      }
    }
  ]);
  docs.set('roads.geojson', roads);
  docs.set('settlements.geojson', settlements);
  assert.doesNotThrow(() => validateCanonicalDocuments(docs, {contractsDirectory}));
});

test('street identity: invalid settlementEntityId on road kind fails via schema', () => {
  const docs = loadBaseDocuments();
  const caseData = streetIdentityCases.roadsSchemaCases.invalidSettlementEntityIdOnRoad;
  const roads = makeRoadsDocument(caseData.features);
  const settlements = makeSettlementsDocument([
    {
      type: 'Feature',
      geometry: {type: 'Point', coordinates: [19.25, 42.43]},
      properties: {
        entityId: 'node/123',
        entityVersion: 1,
        sourceMemberships: [{sourceEntityId: 'node/123', sourceEntityVersion: 1}],
        kind: 'settlement',
        name: 'Settlement One',
        place: 'village'
      }
    }
  ]);
  docs.set('roads.geojson', roads);
  docs.set('settlements.geojson', settlements);
  // This should fail at schema level since settlementEntityId is only allowed on kind=street
  assert.throws(
    () => validateCanonicalDocuments(docs, {contractsDirectory}),
    /kind footway does not own this fact|must be equal to constant|allowed values|required/,
    'Expected schema error for settlementEntityId on non-street kind'
  );
});

test('street identity: street with missing settlementEntityId fails cross-file reference', () => {
  const docs = loadBaseDocuments();
  const roads = makeRoadsDocument([
    {
      type: 'Feature',
      geometry: null,
      properties: {
        entityId: 'local:550e8400-e29b-41d4-a716-446655440020',
        entityVersion: 'sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
        sourceMemberships: [],
        kind: 'street',
        name: 'Missing Settlement Street',
        settlementEntityId: 'node/999999'
      }
    }
  ]);
  const settlements = makeSettlementsDocument([
    {
      type: 'Feature',
      geometry: {type: 'Point', coordinates: [19.25, 42.43]},
      properties: {
        entityId: 'node/123',
        entityVersion: 1,
        sourceMemberships: [{sourceEntityId: 'node/123', sourceEntityVersion: 1}],
        kind: 'settlement',
        name: 'Settlement One',
        place: 'village'
      }
    }
  ]);
  docs.set('roads.geojson', roads);
  docs.set('settlements.geojson', settlements);
  assert.throws(
    () => validateCanonicalDocuments(docs, {contractsDirectory}),
    /does not exist in settlements\.geojson/,
    'Expected cross-file reference error for missing settlement'
  );
});

test('street identity: street with settlementEntityId pointing to settlement-area fails with unsupported-kind error', () => {
  const docs = loadBaseDocuments();
  const roads = makeRoadsDocument([
    {
      type: 'Feature',
      geometry: null,
      properties: {
        entityId: 'local:550e8400-e29b-41d4-a716-446655440021',
        entityVersion: 'sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
        sourceMemberships: [],
        kind: 'street',
        name: 'Settlement Area Street',
        settlementEntityId: 'way/4003'
      }
    }
  ]);
  const settlements = makeSettlementsDocument([
    {
      type: 'Feature',
      geometry: {type: 'Point', coordinates: [19.27, 42.27]},
      properties: {
        entityId: 'node/4001',
        entityVersion: 1,
        sourceMemberships: [{sourceEntityId: 'node/4001', sourceEntityVersion: 1}],
        kind: 'settlement',
        name: 'Town',
        place: 'town'
      }
    },
    {
      type: 'Feature',
      geometry: {type: 'Polygon', coordinates: [[[19.25, 42.25], [19.3, 42.25], [19.3, 42.3], [19.25, 42.3], [19.25, 42.25]]]},
      properties: {
        entityId: 'way/4003',
        entityVersion: 1,
        sourceMemberships: [{sourceEntityId: 'way/4003', sourceEntityVersion: 1}],
        kind: 'settlement-area',
        settlementEntityId: 'node/4001'
      }
    }
  ]);
  docs.set('roads.geojson', roads);
  docs.set('settlements.geojson', settlements);
  assert.throws(
    () => validateCanonicalDocuments(docs, {contractsDirectory}),
    /has an unsupported kind/,
    'Expected unsupported-kind error for settlement-area target'
  );
});

test('street identity: street with valid settlementEntityId passes cross-file reference', () => {
  const docs = loadBaseDocuments();
  const roads = makeRoadsDocument([
    {
      type: 'Feature',
      geometry: null,
      properties: {
        entityId: 'local:550e8400-e29b-41d4-a716-446655440022',
        entityVersion: 'sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
        sourceMemberships: [],
        kind: 'street',
        name: 'Valid Settlement Street',
        settlementEntityId: 'node/4001'
      }
    }
  ]);
  const settlements = makeSettlementsDocument([
    {
      type: 'Feature',
      geometry: {type: 'Point', coordinates: [19.25, 42.43]},
      properties: {
        entityId: 'node/4001',
        entityVersion: 1,
        sourceMemberships: [{sourceEntityId: 'node/4001', sourceEntityVersion: 1}],
        kind: 'settlement',
        name: 'Town',
        place: 'town'
      }
    }
  ]);
  docs.set('roads.geojson', roads);
  docs.set('settlements.geojson', settlements);
  assert.doesNotThrow(() => validateCanonicalDocuments(docs, {contractsDirectory}));
});