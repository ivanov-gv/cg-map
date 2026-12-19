import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';

const contractsDirectory = new URL('../', import.meta.url);
const readJSON = relativePath => JSON.parse(readFileSync(new URL(relativePath, contractsDirectory)));
const ajv = new Ajv2020({strict: false});
const editorLayers = readJSON('editor-layers.json');
const version6Layers = editorLayers.bundleRules['6'].layers;
const roleSchema = readJSON('poi-roles.schema.json');
ajv.addSchema(readJSON('entity-lineage.schema.json'));
ajv.addSchema(roleSchema);

const polygonGeometry = {
  type: 'Polygon',
  coordinates: [[[19.2, 42.4], [19.3, 42.4], [19.3, 42.5], [19.2, 42.4]]]
};
const pointGeometry = {type: 'Point', coordinates: [19.25, 42.44]};
const lineGeometry = {type: 'LineString', coordinates: [[19.2, 42.4], [19.3, 42.5]]};
const multiPolygonGeometry = {type: 'MultiPolygon', coordinates: [polygonGeometry.coordinates]};

const sourceFeature = (entityId, geometry, properties) => ({
  type: 'Feature',
  geometry,
  properties: {
    entityId,
    entityVersion: 1,
    sourceMemberships: [{sourceEntityId: entityId, sourceEntityVersion: 1}],
    ...properties
  }
});

const validateCollection = (schemaFilename, features, collectionProperties = {}) => {
  const schema = readJSON(schemaFilename);
  const validator = ajv.getSchema(schema.$id) ?? ajv.compile(schema);
  const collection = {
    type: 'FeatureCollection',
    entitySchemaVersion: 2,
    ...collectionProperties,
    features
  };
  const isValid = validator(collection);
  validateCollection.errors = validator.errors;
  return isValid;
};

test('version 6 keeps each reviewed building/leisure overlap on one footprint', () => {
  const buildingCases = [
    {entityId: 'way/28139599', name: 'Arena', leisure: 'stadium'},
    {entityId: 'way/28160061', name: 'Morača', leisure: 'sports_centre'},
    {entityId: 'way/28666010', leisure: 'sports_centre'},
    {
      entityId: 'way/383768698',
      name: 'Petrol',
      leisure: 'playground',
      amenity: 'fuel',
      shop: 'convenience'
    },
    {entityId: 'way/570769018', leisure: 'pitch'},
    {entityId: 'way/727888224', name: 'Wellness&Spa', leisure: 'sports_centre'}
  ];

  for (const buildingCase of buildingCases) {
    const {entityId, ...sourceFacts} = buildingCase;
    const feature = sourceFeature(entityId, polygonGeometry, {
      kind: 'building',
      building: 'yes',
      ...sourceFacts
    });
    const collection = [feature];

    assert.equal(collection.length, 1, `${entityId} has one canonical owner feature`);
    assert.ok(
      validateCollection('buildings-v2.schema.json', collection),
      `${entityId}: ${JSON.stringify(validateCollection.errors)}`
    );
    assert.deepEqual(feature.geometry, polygonGeometry, `${entityId} retains its footprint`);
    assert.equal(feature.properties.building, 'yes', `${entityId} retains building=yes`);
    assert.equal(feature.properties.leisure, buildingCase.leisure, `${entityId} retains leisure`);
    assert.equal(Object.hasOwn(feature.properties, 'iconPoint'), false, `${entityId} needs no icon point`);
  }
});

test('leisure is a shared role and permits an independent leisure-only place', () => {
  const sharedRoleNames = Object.keys(roleSchema.$defs.roleFacts.properties);
  const rolePresenceNames = roleSchema.$defs.rolePresence.anyOf.map(({required}) => required[0]);
  const placeRolePresence = readJSON('places-v2.schema.json').$defs.feature.properties.properties.allOf
    .find(({$ref}) => $ref?.endsWith('/$defs/placeRolePresence'));
  const place = sourceFeature('node/1201', pointGeometry, {
    kind: 'place',
    name: 'Water park',
    leisure: 'water_park',
    phone: '+382 20 000 000'
  });

  assert.deepEqual(sharedRoleNames, [
    'amenity', 'shop', 'tourism', 'historic', 'craft', 'office', 'healthcare', 'man_made', 'leisure'
  ]);
  assert.deepEqual(rolePresenceNames, sharedRoleNames);
  assert.ok(placeRolePresence, 'places use their place role-presence definition');
  assert.deepEqual(version6Layers['places.geojson'].requiredAny, [...sharedRoleNames, 'highway']);
  assert.ok(validateCollection('places-v2.schema.json', [place]), JSON.stringify(validateCollection.errors));
  assert.equal(Object.hasOwn(place.properties, 'iconPoint'), false);
  assert.equal(place.properties.phone, '+382 20 000 000', 'contact facts remain independent');

  const placeWithUnexpectedRole = structuredClone(place);
  placeWithUnexpectedRole.properties.unexpected_role = 'raw-tag';
  assert.equal(
    validateCollection('places-v2.schema.json', [placeWithUnexpectedRole]),
    false,
    'arbitrary unknown role fields are rejected'
  );

  for (const field of ['poiKind', 'category', 'visibilityLevel']) {
    const placeWithCachedField = structuredClone(place);
    placeWithCachedField.properties[field] = 'water_park';
    assert.equal(validateCollection('places-v2.schema.json', [placeWithCachedField]), false, field);
  }
});

test('highway=bus_stop is a place-only role', () => {
  const busStop = sourceFeature('node/1204', pointGeometry, {
    kind: 'place',
    highway: 'bus_stop'
  });
  const greenAreaWithBusStop = sourceFeature('way/1205', polygonGeometry, {
    kind: 'grass',
    amenity: 'cafe',
    highway: 'bus_stop'
  });
  const placeWithOtherHighway = sourceFeature('node/1206', pointGeometry, {
    kind: 'place',
    highway: 'residential'
  });

  assert.ok(validateCollection('places-v2.schema.json', [busStop]), JSON.stringify(validateCollection.errors));
  assert.equal(
    validateCollection('green-areas.schema.json', [greenAreaWithBusStop]),
    false,
    'green areas cannot own the bus-stop role'
  );
  assert.equal(
    validateCollection('places-v2.schema.json', [placeWithOtherHighway]),
    false,
    'places accept only highway=bus_stop'
  );
});

test('leisure source text is nonblank and no longer than the shared role limit', () => {
  const blankPlace = sourceFeature('node/1202', pointGeometry, {
    kind: 'place',
    name: 'Blank role',
    leisure: ' \t '
  });
  const longPlace = sourceFeature('node/1203', pointGeometry, {
    kind: 'place',
    name: 'Long role',
    leisure: 'x'.repeat(65)
  });

  assert.equal(validateCollection('places-v2.schema.json', [blankPlace]), false, 'blank role text is rejected');
  assert.equal(validateCollection('places-v2.schema.json', [longPlace]), false, 'overlong role text is rejected');
});

test('version 6 exposes leisure only on the shared-role owners with matching source rules', () => {
  const owners = [
    {
      filename: 'surface.geojson',
      schemaFilename: 'surface.schema.json',
      allowedKinds: ['lake', 'pond', 'basin', 'reservoir', 'water']
    },
    {
      filename: 'green-areas.geojson',
      schemaFilename: 'green-areas.schema.json',
      allowedKinds: ['park', 'garden', 'woods', 'meadow', 'grass', 'scrub', 'sports', 'cemetery', 'playground', 'protected-area']
    },
    {filename: 'buildings.geojson', schemaFilename: 'buildings-v2.schema.json', allowedKinds: ['building']},
    {filename: 'relief.geojson', schemaFilename: 'relief-v2.schema.json', allowedKinds: ['summit']},
    {filename: 'places.geojson', schemaFilename: 'places-v2.schema.json', allowedKinds: ['place']}
  ];

  for (const {filename, schemaFilename, allowedKinds} of owners) {
    const properties = readJSON(schemaFilename).$defs.feature.properties.properties;
    const sharedRoles = properties.allOf.find(({$ref}) => $ref?.endsWith('/$defs/roleFacts'));
    const leisureRule = version6Layers[filename].properties.leisure;

    assert.ok(sharedRoles, `${filename} uses shared role facts`);
    assert.equal(Object.hasOwn(properties.properties, 'leisure'), false, `${filename} does not duplicate its schema field`);
    assert.equal(leisureRule.maxLength, 64, `${filename} keeps the shared scalar limit`);
    assert.equal(leisureRule.type, undefined, `${filename} uses the existing text editor property`);
    assert.deepEqual(leisureRule.allowedForKinds, allowedKinds, `${filename} restricts leisure to its owner kinds`);
  }

  for (const layers of [editorLayers.layers, editorLayers.bundleRules['5'].layers]) {
    for (const {filename} of owners) {
      const olderLayerProperties = layers[filename]?.properties ?? {};
      assert.equal(Object.hasOwn(olderLayerProperties, 'leisure'), false, `${filename} stays frozen before v6`);
    }
  }
});

test('leisure cannot move to entrances, contours, shades or unsupported surface kinds', () => {
  const invalidOwners = [
    {
      schema: 'buildings-v2.schema.json',
      feature: sourceFeature('node/1210', pointGeometry, {
        kind: 'entrance',
        entrance: 'main',
        buildingEntityId: 'way/28139599',
        leisure: 'stadium'
      })
    },
    {
      schema: 'relief-v2.schema.json',
      feature: sourceFeature('way/1211', lineGeometry, {kind: 'contour', elevation: 120, leisure: 'pitch'})
    },
    {
      schema: 'green-areas.schema.json',
      feature: sourceFeature('way/1212', multiPolygonGeometry, {
        kind: 'shade',
        greenAreaEntityId: 'way/1213',
        leisure: 'park'
      })
    },
    {
      schema: 'surface.schema.json',
      feature: sourceFeature('way/1214', polygonGeometry, {kind: 'land', leisure: 'park'}),
      collectionProperties: {coverageExtent: [17.8, 41.3, 21, 44.1]}
    },
    {
      schema: 'surface.schema.json',
      feature: sourceFeature('way/1215', lineGeometry, {kind: 'river', leisure: 'park'}),
      collectionProperties: {coverageExtent: [17.8, 41.3, 21, 44.1]}
    }
  ];

  for (const {schema, feature, collectionProperties = {}} of invalidOwners) {
    assert.equal(
      validateCollection(schema, [feature], collectionProperties),
      false,
      `${schema} rejects leisure on ${feature.properties.kind}`
    );
  }
});

test('green structural kinds reject a duplicated leisure classification but keep distinct roles', () => {
  const duplicatedClassifications = [
    {kind: 'park', leisure: 'park'},
    {kind: 'garden', leisure: 'garden'},
    {kind: 'playground', leisure: 'playground'}
  ];

  for (const [index, properties] of duplicatedClassifications.entries()) {
    const feature = sourceFeature(`way/${1220 + index}`, polygonGeometry, properties);
    assert.equal(validateCollection('green-areas.schema.json', [feature]), false, properties.kind);
  }

  const parkWithDistinctRole = sourceFeature('way/1230', polygonGeometry, {
    kind: 'park',
    leisure: 'dog_park'
  });
  assert.ok(
    validateCollection('green-areas.schema.json', [parkWithDistinctRole]),
    JSON.stringify(validateCollection.errors)
  );
});