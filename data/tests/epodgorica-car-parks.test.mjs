import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {compileCanonicalAppData} from '../tools/canonical-app-data.mjs';
import {canonicalDocuments} from './fixtures/canonical-documents.mjs';

const dataDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceDirectory = path.join(dataDirectory, 'sources');
const placesDocument = JSON.parse(fs.readFileSync(path.join(sourceDirectory, 'places.geojson'), 'utf8'));
const carParkProvenance = JSON.parse(fs.readFileSync(
  path.join(sourceDirectory, 'car-parks.provenance.json'),
  'utf8'
));
const placeVisibilityPolicy = JSON.parse(fs.readFileSync(
  path.join(sourceDirectory, 'place-visibility-policy.json'),
  'utf8'
));
const referredPlaces = placesDocument.features.filter(({properties}) =>
  Object.hasOwn(properties, 'ref:epodgorica')
);
const referredPlacesByReference = new Map(referredPlaces.map(feature => [
  feature.properties['ref:epodgorica'],
  feature
]));
const carParksByReference = new Map(carParkProvenance.carParks.map(carPark => [carPark.id, carPark]));

test('real ePodgorica references identify unique parking places', () => {
  assert.equal(referredPlaces.length, 9, 'all nine ePodgorica car parks must be linked');

  const references = referredPlaces.map(({properties}) => properties['ref:epodgorica']);
  for (const {properties} of referredPlaces) {
    assert.equal(
      properties.amenity,
      'parking',
      `place ${properties.entityId} with ref:epodgorica must be a parking place`
    );
  }
  assert.equal(new Set(references).size, references.length, 'ref:epodgorica values must be unique');
  assert.deepEqual([...references].sort(), ['1', '2', '3', '4', '5', '6', '7', '8', '9']);
});

test('car park provenance records how imported places were chosen', () => {
  assert.deepEqual(carParkProvenance.method, {
    osmCarParks: {
      selection: 'amenity=parking inside relation/2319360 (Podgorica)',
      exclusions: ['access=private|no', 'parking=street_side|lane'],
      droppedTags: ['capacity', 'fee', 'operator']
    },
    areaIconPoint: {
      whenMissing: 'the area has no icon point',
      algorithm: 'polylabel (pole of inaccessibility)',
      decimalPlaces: 6,
      choice: 'chosen once and stored'
    },
    ePodgorica: {
      link: 'OSM car-park area containing the ePodgorica position',
      storedPosition: "that area's icon point",
      withoutContainingArea: 'local: Point place'
    }
  });
});

test('place icon points are coordinate pairs', () => {
  for (const {properties} of placesDocument.features) {
    if (!Object.hasOwn(properties, 'iconPoint')) {
      continue;
    }

    const iconPoint = properties.iconPoint;
    assert.ok(Array.isArray(iconPoint), `iconPoint for ${properties.entityId} must be an array`);
    assert.equal(iconPoint.length, 2, `iconPoint for ${properties.entityId} must have two coordinates`);
    for (const coordinate of iconPoint) {
      assert.equal(typeof coordinate, 'number', `iconPoint for ${properties.entityId} must contain numbers`);
    }
  }
});

test('ePodgorica positions inside parking areas are stored as icon points', () => {
  for (const reference of ['2', '3', '4', '9']) {
    const feature = referredPlacesByReference.get(reference);
    const carPark = carParksByReference.get(reference);
    assert.ok(feature, `ePodgorica parking reference ${reference} must be linked`);
    assert.ok(carPark, `ePodgorica snapshot must include parking reference ${reference}`);
    const coordinates = [carPark.position.longitude, carPark.position.latitude].map(
      coordinate => Number(coordinate.toFixed(7))
    );

    assert.deepEqual(
      feature.properties.iconPoint,
      coordinates,
      `inside ePodgorica position ${reference} must be the stored icon point`
    );
  }
});

test("the parking kind's visibility policy is zoom 4", () => {
  assert.equal(placeVisibilityPolicy.kinds.parking, 4);
});

test('real ePodgorica references reach app catalog facts', () => {
  assert.equal(referredPlaces.length, 9, 'catalog input must contain all nine linked car parks');

  const documents = canonicalDocuments();
  documents.set('places.geojson', {...placesDocument, features: referredPlaces});
  const catalog = compileCanonicalAppData(documents);
  const catalogByEntityId = new Map(catalog.entities.map(entity => [entity.entityId, entity]));

  for (const {properties} of referredPlaces) {
    const catalogEntity = catalogByEntityId.get(properties.entityId);
    assert.equal(
      catalogEntity?.facts['ref:epodgorica'],
      properties['ref:epodgorica'],
      `catalog must retain ref:epodgorica for ${properties.entityId}`
    );
  }
});
