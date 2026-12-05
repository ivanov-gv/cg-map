import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import {dataToolURL} from '../data-root.mjs';
import {readContractJSON} from '../contracts-root.mjs';

test('canonical area POI output preserves the reviewed point under the shared contract', () => {
  const schema = readContractJSON('places-v2.schema.json');
  const fixture = readContractJSON('fixtures/places-area-poi-cases.json');
  const sourcePlace = structuredClone(fixture.features[0]);
  const areaGeometry = structuredClone(sourcePlace.geometry);
  const reviewedCoordinates = [19.255123456, 42.445123456];
  sourcePlace.geometry = {type: 'Point', coordinates: reviewedCoordinates};
  delete sourcePlace.properties.iconPoint;

  const entityId = sourcePlace.properties.entityId;
  const rawEntity = {
    entityId,
    entityVersion: sourcePlace.properties.entityVersion,
    tags: {
      name: sourcePlace.properties.name,
      tourism: sourcePlace.properties.tourism,
      historic: sourcePlace.properties.historic
    },
    geometry: areaGeometry
  };
  const canonicalEntitiesPath = fileURLToPath(
    dataToolURL('osm_extract/canonical_entities.py')
  );
  const toolsDirectory = path.resolve(
    path.dirname(canonicalEntitiesPath),
    '..'
  );
  const producerScript = `
import json
import sys

sys.path.insert(0, sys.argv[1])
from osm_extract.canonical_entities import normalize_places

input_value = json.load(sys.stdin)
normalized, _, _ = normalize_places(
    {'type': 'FeatureCollection', 'features': [input_value['place']]},
    {input_value['entityId']: input_value['rawEntity']},
    {},
)
json.dump(normalized, sys.stdout)
`;
  const normalizedText = execFileSync(
    'python3',
    ['-c', producerScript, toolsDirectory],
    {
      input: JSON.stringify({entityId, place: sourcePlace, rawEntity}),
      encoding: 'utf8'
    }
  );
  const normalizedPlaces = JSON.parse(normalizedText);
  const ajv = new Ajv2020({strict: false});
  ajv.addSchema(readContractJSON('entity-lineage.schema.json'));
  ajv.addSchema(readContractJSON('poi-roles.schema.json'));
  const validatePlaceCollection = ajv.compile(schema);

  assert.equal(
    validatePlaceCollection(normalizedPlaces),
    true,
    JSON.stringify(validatePlaceCollection.errors)
  );
  assert.deepEqual(
    normalizedPlaces.features[0].properties.iconPoint,
    [19.255123, 42.445123]
  );
  assert.deepEqual(normalizedPlaces.features[0].geometry, areaGeometry);
});