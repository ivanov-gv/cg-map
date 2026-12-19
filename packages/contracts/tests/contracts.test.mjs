import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';

const contractsDirectory = new URL('../', import.meta.url);
const readJSON = relativePath => JSON.parse(readFileSync(new URL(relativePath, contractsDirectory)));
const jsonFiles = readdirSync(contractsDirectory).filter(filename => filename.endsWith('.json'));
const entityIdPattern = '^((node|way|relation)/[1-9][0-9]*|local:[0-9a-f-]{36})$';
const poiBusinessTags = [
  'name:sr-Latn',
  'phone',
  'website',
  'email',
  'opening_hours',
  'wheelchair',
  'cuisine',
  'wikidata',
  'wikipedia',
  'level'
];
const ajv = new Ajv2020({strict: false, formats: {'date-time': /^\d{4}-\d{2}-\d{2}T/}});
ajv.addSchema(readJSON('entity-lineage.schema.json'));
ajv.addSchema(readJSON('poi-roles.schema.json'));
const validate = (schema, value) => {
  const registeredSchema = schema.$id ? ajv.getSchema(schema.$id) : undefined;
  const compiledSchema = registeredSchema ?? ajv.compile(schema);
  const isValid = compiledSchema(value);
  validate.errors = compiledSchema.errors;
  return isValid;
};
const manifestEntry = filename => ({filename, sha256: '0'.repeat(64), bytes: 1, featureCount: 0});
const entityIdSchemaReference = 'https://github.com/ivanov-gv/cg-map/contracts/entity-lineage/v2#/$defs/entityId';
const canonicalEntityIds = [
  'node/17',
  'way/42',
  'relation/86',
  'ne:AL',
  'epodgorica:stop_17',
  'derived:waterbody',
  'local:550e8400-e29b-41d4-a716-446655440000',
  'cg-map-id:550e8400-e29b-41d4-a716-446655440000'
];
const canonicalSchemasByFile = new Map([
  ['administrative.geojson', 'administrative.schema.json'],
  ['surface.geojson', 'surface.schema.json'],
  ['green-areas.geojson', 'green-areas.schema.json'],
  ['settlements.geojson', 'settlements.schema.json'],
  ['buildings.geojson', 'buildings-v2.schema.json'],
  ['roads.geojson', 'roads.schema.json'],
  ['relief.geojson', 'relief-v2.schema.json'],
  ['canyon-rims.geojson', 'canyon-rims.schema.json'],
  ['bridges.geojson', 'bridges.schema.json'],
  ['railways.geojson', 'railways.schema.json'],
  ['places.geojson', 'places-v2.schema.json'],
  ['transit-routes.json', 'transit-routes-v2.schema.json']
]);
for (const schemaFilename of new Set(canonicalSchemasByFile.values())) {
  ajv.addSchema(readJSON(schemaFilename));
}
ajv.addSchema(readJSON('transport-stops-v2.schema.json'));
const poiProperties = [
  'name:sr-Latn',
  'addr:streetEntityId',
  'addr:housenumber',
  'phone',
  'website',
  'email',
  'opening_hours',
  'wheelchair',
  'level',
  'cuisine',
  'wikidata',
  'wikipedia'
];
const readEditorLayers = () => readJSON('editor-layers.json');
const releasedLayerRules = () => readEditorLayers().layers;
const version5LayerRules = () => readEditorLayers().bundleRules['5'].layers;
const version6LayerRules = () => readEditorLayers().bundleRules['6'].layers;
const entityLineageProperties = entityId => {
  const isOSMEntity = /^(node|way|relation)\//.test(entityId);
  const entityVersion = isOSMEntity ? 1 : `sha256:${'a'.repeat(64)}`;
  const sourceMemberships = entityId.startsWith('local:')
    ? []
    : [{sourceEntityId: entityId, sourceEntityVersion: entityVersion}];
  return {entityId, entityVersion, sourceMemberships};
};
const sourceFeature = (entityId, geometry, properties = {}) => ({
  type: 'Feature',
  geometry,
  properties: {...entityLineageProperties(entityId), ...properties}
});
const sourceCollection = (features, collectionProperties = {}) => ({
  type: 'FeatureCollection',
  entitySchemaVersion: 2,
  ...collectionProperties,
  features
});
const canonicalBundleWithoutStops = () => Object.fromEntries(
  [...canonicalSchemasByFile.keys()].map(filename => {
    if (filename === 'transit-routes.json') {
      const routes = readJSON('fixtures/transit-route-cases.json').validDocuments[0].document;
      return [filename, routes];
    }

    const collectionProperties = filename === 'surface.geojson'
      ? {coverageExtent: [17.8, 41.3, 21, 44.1]}
      : {};
    return [filename, sourceCollection([], collectionProperties)];
  })
);
const pointGeometry = {type: 'Point', coordinates: [19.25, 42.44]};
const lineGeometry = {type: 'LineString', coordinates: [[19.2, 42.4], [19.3, 42.5]]};
const polygonGeometry = {
  type: 'Polygon',
  coordinates: [[[19.2, 42.4], [19.3, 42.4], [19.3, 42.5], [19.2, 42.4]]]
};
const multiPolygonGeometry = {type: 'MultiPolygon', coordinates: [polygonGeometry.coordinates]};
const landGeometry = {
  type: 'Polygon',
  coordinates: [[[18.1, 42.1], [18.2, 42.1], [18.2, 42.2], [18.1, 42.1]]]
};
const oceanGeometry = {
  type: 'Polygon',
  coordinates: [[[20.4, 42.3], [20.5, 42.3], [20.5, 42.4], [20.4, 42.3]]]
};

// Producers and consumers test their own use of these files; this project only guards the files themselves.
test('every published schema declares its dialect, title and shape', () => {
  const schemaFiles = jsonFiles.filter(filename => filename.endsWith('.schema.json'));
  assert.ok(schemaFiles.length > 0);
  for (const filename of schemaFiles) {
    const schema = readJSON(filename);
    assert.ok(schema.$schema, `${filename} needs $schema`);
    assert.ok(schema.title, `${filename} needs a title`);
    assert.ok(schema.type || schema.properties, `${filename} needs a shape`);
  }
});

test('the level table has consecutive levels with increasing zooms and an admitted fallback', () => {
  const {levels, legacyFallbackLevel} = readJSON('place-visibility.json');
  levels.forEach((entry, index) => {
    assert.equal(entry.level, index + 1);
    if (index > 0) assert.ok(entry.minZoom > levels[index - 1].minZoom);
  });
  assert.ok(levels.some(entry => entry.level === legacyFallbackLevel));
});

test('editor bundle versions freeze each version and add to the one before', () => {
  const schema = readJSON('editor-bundle.schema.json');
  assert.deepEqual(schema.properties.version.enum, [1, 2, 3, 4, 5, 6]);
  const branches = new Map(schema.oneOf.map(branch => [branch.properties.version.const, branch]));
  assert.deepEqual([...branches.keys()].sort(), [1, 2, 3, 4, 5, 6]);
  // The producer still emits version 3, so the declared versions must not move the branch it finds with at(-1).
  assert.equal(schema.oneOf.at(-1).properties.version.const, 3);
  const originalFiles = [
    'building-labels.geojson',
    'buildings.geojson',
    'context-countries.geojson',
    'land.geojson',
    'places.geojson',
    'roads.geojson',
    'transport-stops.geojson',
    'water.geojson'
  ];
  const additions = new Map([
    [1, originalFiles],
    [
      2,
      [
        'building-entrances.geojson',
        'road-nodes.geojson',
        'border-edges.geojson',
        'municipalities.geojson',
        'settlements.geojson'
      ]
    ],
    [
      3,
      [
        'canyon-rims.geojson',
        'contours.geojson',
        'protected-areas.geojson',
        'ridges.geojson',
        'settlement-areas.geojson',
        'slopes.geojson',
        'summits.geojson',
        'transit-routes.json',
        'turn-restrictions.json'
      ]
    ],
    [4, ['bridges.geojson', 'railways.geojson']],
    [5, ['relief.geojson', 'surface.geojson', 'transit-network.json']],
    [6, ['administrative.geojson', 'green-areas.geojson']]
  ]);
  const removals = new Map([
    [4, ['slopes.geojson']],
    [5, [
      'border-edges.geojson',
      'building-entrances.geojson',
      'building-labels.geojson',
      'context-countries.geojson',
      'contours.geojson',
      'land.geojson',
      'municipalities.geojson',
      'protected-areas.geojson',
      'ridges.geojson',
      'road-nodes.geojson',
      'settlement-areas.geojson',
      'summits.geojson',
      'turn-restrictions.json',
      'water.geojson'
    ]],
    [6, ['transit-network.json', 'transport-stops.geojson']]
  ]);
  let previousFiles = [];
  for (const version of [1, 2, 3, 4, 5, 6]) {
    const branch = branches.get(version);
    const files = branch.properties.layers.items.properties.filename.enum;
    const removedFiles = removals.get(version) ?? [];
    const retainedFiles = previousFiles.filter(filename => !removedFiles.includes(filename));
    assert.deepEqual(files, [...retainedFiles, ...additions.get(version)].sort());
    assert.equal(branch.properties.layers.minItems, files.length);
    assert.equal(branch.properties.layers.maxItems, files.length);
    assert.deepEqual([...new Set(files)].sort(), files);
    if (version >= 5) {
      const requiredOnce = branch.properties.layers.allOf.map(
        ({contains, minContains, maxContains}) => [contains.properties.filename.const, minContains, maxContains]
      );
      assert.deepEqual(requiredOnce.map(([filename]) => filename).sort(), files);
      for (const [, minContains, maxContains] of requiredOnce) assert.deepEqual([minContains, maxContains], [1, 1]);
    }
    previousFiles = files;
  }
  for (const version of [1, 2]) {
    const files = branches.get(version).properties.layers.items.properties.filename.enum;
    assert.equal(
      validate(schema, {version, layers: files.map(manifestEntry)}),
      true,
      `version-${version} manifests remain readable`
    );
  }
  // A bundled file without rules could be shown and never edited, and rules without a file could never be reached.
  // The top-level rules keep the released files; versions 5 and 6 select their own set when their bundle is loaded.
  const version5Files = [...branches.get(5).properties.layers.items.properties.filename.enum].sort();
  const isValidBundle = validate(schema, {version: 5, layers: version5Files.map(manifestEntry)});
  assert.equal(isValidBundle, true, 'a version-5 manifest with one entry per file must validate');
  const duplicateFilename = 'surface.geojson';
  const invalidLayers = version5Files.map(filename =>
    manifestEntry(filename === 'transit-network.json' ? duplicateFilename : filename)
  );
  assert.equal(validate(schema, {version: 5, layers: invalidLayers}), false, 'a repeated file must be rejected');
  const version6Files = [...branches.get(6).properties.layers.items.properties.filename.enum].sort();
  assert.equal(validate(schema, {version: 6, layers: version6Files.map(manifestEntry)}), true, 'version 6 must validate');
  const invalidVersion6Layers = version6Files.map(filename =>
    manifestEntry(filename === 'transit-routes.json' ? duplicateFilename : filename)
  );
  assert.equal(validate(schema, {version: 6, layers: invalidVersion6Layers}), false, 'version 6 also rejects a repeat');
  const releasedFiles = [
    ...new Set(
      [...branches.values()]
        .filter(branch => branch.properties.version.const <= 4)
        .flatMap(branch => branch.properties.layers.items.properties.filename.enum)
    )
  ].sort();
  const editorLayers = readEditorLayers();
  assert.deepEqual(Object.keys(editorLayers.layers).sort(), releasedFiles);
  assert.deepEqual(Object.keys(editorLayers.bundleRules).sort(), ['5', '6']);
  assert.deepEqual(Object.keys(editorLayers.bundleRules['5'].layers).sort(), version5Files);
  assert.deepEqual(Object.keys(editorLayers.bundleRules['6'].layers).sort(), version6Files);
});

test('editor bundle v6 rejects a separate stops file', () => {
  const schema = readJSON('editor-bundle.schema.json');
  const layers = [...canonicalSchemasByFile.keys(), 'transport-stops.geojson'].map(manifestEntry);

  assert.equal(
    validate(schema, {version: 6, layers}),
    false,
    'version 6 must reject transport-stops.geojson'
  );
});

test('editing rules are versioned by the bundle version the Editor loads', () => {
  const schema = readJSON('editor-layers.schema.json');
  const editorLayers = readEditorLayers();
  assert.deepEqual([...schema.required].sort(), ['layers', 'localPlaceSource', 'version']);
  assert.equal(schema.properties.layers.$ref, '#/$defs/layerRules');
  assert.deepEqual(Object.keys(schema.properties.bundleRules.properties).sort(), ['5', '6']);
  assert.deepEqual(schema.properties.bundleRules.required, ['5', '6']);
  for (const version of ['5', '6']) {
    const versionSchema = schema.properties.bundleRules.properties[version];
    assert.deepEqual([...versionSchema.required].sort(), ['layers', 'localPlaceSource', 'version']);
    assert.equal(versionSchema.properties.layers.$ref, '#/$defs/layerRules');
    assert.equal(editorLayers.bundleRules[version].version, editorLayers.version);
    assert.equal(editorLayers.bundleRules[version].localPlaceSource, editorLayers.localPlaceSource);
  }
  assert.equal(editorLayers.version, 2);
  assert.equal(validate(schema, editorLayers), true, 'the current rules document must validate');
  const releasedRules = structuredClone(editorLayers);
  delete releasedRules.bundleRules;
  assert.equal(validate(schema, releasedRules), true, 'a released rules document without bundleRules must validate');
  const propertySchema = schema.$defs.propertyRules.properties;
  for (const key of [
    'requiredForKinds',
    'allowedForKinds',
    'requiredWithAny',
    'requiredWithAnyForKinds',
    'exclusiveMaximum',
    'allowedGeometryRole',
    'referenceKinds'
  ]) {
    assert.ok(propertySchema[key], `${key} must be part of the rules schema`);
  }
  const layerSchema = schema.$defs.layerRules.additionalProperties.properties;
  assert.ok(layerSchema.geometriesForKinds, 'geometriesForKinds must be part of the rules schema');
  assert.equal(layerSchema.properties.additionalProperties.$ref, '#/$defs/propertyRules');
  assert.equal(layerSchema.records.additionalProperties.$ref, '#/$defs/recordRule');
  assert.equal(schema.$defs.recordRule.properties.properties.additionalProperties.$ref, '#/$defs/propertyRules');
  assert.ok(propertySchema.type.enum.includes('routeStops'), 'routeStops must be a property type');
  assert.match(
    propertySchema.pattern.description,
    /every item matches this pattern.*Version-5 and version-6 identifier patterns match entity IDs/
  );
  assert.match(
    propertySchema.type.description,
    /released versions.*OSM number.*versions 5 and 6.*entity ID/
  );
});

test('version 5 keeps the released rules for files the model does not change', () => {
  const version5 = version5LayerRules();
  const released = releasedLayerRules();
  for (const filename of ['bridges.geojson', 'railways.geojson']) {
    assert.deepEqual(version5[filename], released[filename], filename);
  }
});

test('bridges are an editable polygon layer with only reviewed property rules', () => {
  assert.deepEqual(releasedLayerRules()['bridges.geojson'], {
    operations: ['add', 'modify', 'delete'],
    geometries: ['Polygon'],
    properties: {
      kind: {requiredOnAdd: true, enum: ['bridge']},
      name: {maxLength: 128},
      'name:en': {maxLength: 128},
      method: {enum: ['osm', 'traced'], addOnly: true},
      osmTag: {enum: ['man_made=bridge'], addOnly: true},
      sourceRoadIds: {type: 'list', maxLength: 64, pattern: '^(way|relation)/[1-9][0-9]*$', addOnly: true}
    }
  });
});

test('railways are editable as stored, with only the reviewed property rules', () => {
  assert.deepEqual(releasedLayerRules()['railways.geojson'], {
    operations: ['add', 'modify', 'delete'],
    geometries: ['Point', 'LineString', 'Polygon'],
    properties: {
      kind: {requiredOnAdd: true, enum: ['disused_rail', 'halt', 'platform', 'rail', 'station']},
      name: {maxLength: 128},
      osmTag: {
        enum: ['disused:railway=rail', 'railway=halt', 'railway=platform', 'railway=rail', 'railway=station'],
        addOnly: true
      },
      gauge: {maxLength: 128},
      ref: {maxLength: 128}
    }
  });
});

test('version 6 railway bridge tags use the same editing rules as roads', () => {
  const railways = version6LayerRules()['railways.geojson'].properties;
  const roads = version6LayerRules()['roads.geojson'].properties;
  for (const field of ['bridge', 'tunnel', 'layer']) {
    assert.deepEqual(railways[field], roads[field], `railways ${field} must match roads`);
  }
});

// The sun's direction is one derivation convention, not a fact repeated on each ridge.
test('ridges are drawn facts with only the reviewed property rules', () => {
  const layers = releasedLayerRules();
  assert.deepEqual(layers['ridges.geojson'], {
    operations: ['add', 'modify', 'delete'],
    geometries: ['LineString'],
    properties: {
      kind: {requiredOnAdd: true, enum: ['ridge']},
      summit: {pattern: '^((node|way|relation)/[1-9][0-9]*|local:[0-9a-f-]{36})$'},
      summitName: {maxLength: 120},
      name: {maxLength: 120}
    }
  });
});

// A limited kind cannot be added, so the shade link is an editable land kind with an entity-ID pattern.
test('land rules offer a shade kind with a green-area entity-ID pattern', () => {
  const land = releasedLayerRules()['land.geojson'];
  assert.deepEqual(land.operations, ['add', 'modify', 'delete']);
  assert.deepEqual(land.geometries, ['Polygon', 'MultiPolygon']);
  assert.ok(land.editableKinds.includes('shade'));
  assert.ok(land.properties.kind.enum.includes('shade'));
  assert.equal(Object.hasOwn(land.limitedKinds, 'shade'), false);
  assert.deepEqual(land.properties.greenAreaEntityId, {
    pattern: '^((node|way|relation)/[1-9][0-9]*|local:[0-9a-f-]{36})$'
  });
});

// One surface holds the areas that share borders; version 5 describes its stored kinds and labels.
test('version 5 surface rules carry shared-area kinds, links and stored frame facts', () => {
  const surface = version5LayerRules()['surface.geojson'];
  assert.deepEqual(surface.geometries, ['Polygon', 'MultiPolygon', 'LineString']);
  for (const kind of [
    'park', 'garden', 'woods', 'meadow', 'grass', 'scrub', 'sports', 'cemetery', 'playground', 'shade',
    'lake', 'river', 'reservoir', 'pond', 'basin', 'water', 'stream', 'canal', 'ditch', 'drain',
    'protected-area'
  ]) {
    assert.ok(surface.editableKinds.includes(kind), kind);
    assert.ok(surface.properties.kind.enum.includes(kind), kind);
  }
  for (const kind of ['municipality', 'context', 'sea']) {
    assert.equal(surface.limitedKinds[kind].operations[0], 'modify', kind);
    assert.equal(surface.editableKinds.includes(kind), false, kind);
  }
  assert.equal(surface.properties.kind.enum.includes('unassigned-water'), false);
  assert.equal(Object.hasOwn(surface.limitedKinds, 'unassigned-water'), false);
  assert.deepEqual(
    [...surface.properties.kind.enum].sort(),
    [...surface.editableKinds, ...Object.keys(surface.limitedKinds)].sort()
  );
  assert.deepEqual(surface.geometriesForKinds, {
    river: {area: ['Polygon', 'MultiPolygon'], line: ['LineString']},
    canal: {area: ['Polygon', 'MultiPolygon'], line: ['LineString']},
    stream: {area: ['Polygon', 'MultiPolygon'], line: ['LineString']}
  });
  assert.deepEqual(surface.properties.greenAreaEntityId, {pattern: entityIdPattern, reference: 'surface.geojson'});
  assert.deepEqual(surface.properties.riverEntityId, {
    pattern: entityIdPattern,
    reference: 'surface.geojson',
    allowedForKinds: ['river', 'canal', 'stream'],
    allowedGeometryRole: 'area',
    referenceKinds: {line: ['river', 'stream', 'canal']}
  });
  assert.deepEqual(surface.properties.labelPoint, {type: 'position'});
  assert.deepEqual(surface.properties.labelLine, {type: 'positions'});
  assert.deepEqual(surface.properties.iconPoint, {
    type: 'position',
    allowedForKinds: ['lake'],
    requiredWithAnyForKinds: {kinds: ['lake'], any: ['poiKind']}
  });
  assert.deepEqual(surface.properties.name.requiredForKinds, ['context', 'protected-area']);
  assert.deepEqual(surface.properties.osmTag, {
    maxLength: 64,
    addOnly: true,
    requiredForKinds: ['protected-area']
  });
  assert.deepEqual(surface.properties.destination, {
    type: 'boolean',
    allowedForKinds: ['park', 'garden', 'woods', 'meadow', 'grass', 'scrub', 'sports', 'cemetery', 'playground']
  });
  assert.deepEqual(surface.properties.visibilityOverride, {type: 'integer', minimum: 1, maximum: 5});
  for (const name of poiProperties) {
    assert.ok(Object.hasOwn(surface.properties, name), name);
  }
  assert.deepEqual(surface.properties['ISO3166-2'], {pattern: '^ME-[0-9]+$'});
  assert.deepEqual(surface.properties.population, {type: 'integer', minimum: 0});
  assert.deepEqual(surface.limitedKinds.municipality.properties, [
    'name', 'name:en', 'ISO3166-2', 'population', 'labelPoint'
  ]);
  assert.deepEqual(surface.limitedKinds.context.properties, ['name']);
  assert.deepEqual(surface.limitedKinds.sea.properties, []);
  assert.equal(Object.hasOwn(surface.properties, 'country'), false);
  const propertyTypes =
    readJSON('editor-layers.schema.json').$defs.propertyRules.properties.type.enum;
  assert.ok(propertyTypes.includes('position') && propertyTypes.includes('positions'));
});

// Streets, junctions and turn rules are objects in roads.geojson; end levels are released-only facts.
test('version 5 roads hold streets, junctions and turn restrictions without end levels', () => {
  const roads = version5LayerRules()['roads.geojson'];
  const releasedRoads = releasedLayerRules()['roads.geojson'];
  assert.deepEqual(roads.geometries, ['LineString', 'Point', 'None']);
  assert.deepEqual(roads.properties.pathClass.enum, ['park', 'city', 'trail']);
  assert.ok(releasedRoads.properties.pathClass.enum.includes('main'), 'released rules stay frozen');
  for (const name of ['startLevel', 'endLevel']) {
    assert.equal(Object.hasOwn(roads.properties, name), false, name);
    assert.deepEqual(releasedRoads.properties[name], {type: 'integer', minimum: -5, maximum: 5}, name);
  }
  assert.deepEqual(roads.properties.streetEntityId, {pattern: entityIdPattern, reference: 'roads.geojson'});
  assert.deepEqual(roads.properties.name.requiredForKinds, ['street']);
  assert.deepEqual(roads.properties.name.allowedForKinds, ['street']);
  assert.deepEqual(roads.properties['name:en'].allowedForKinds, ['street']);
  assert.deepEqual(roads.properties.level, {type: 'integer', minimum: -5, maximum: 5, allowedForKinds: ['junction']});
  assert.deepEqual(roads.properties.junctionKind.enum, [
    'crossing', 'give_way', 'mini_roundabout', 'stop', 'traffic_signals', 'turning_circle'
  ]);
  for (const name of ['crossing', 'traffic_signals', 'restriction', 'from', 'to', 'viaNodes', 'viaWays']) {
    assert.ok(Object.hasOwn(roads.properties, name), name);
  }
  for (const name of ['startNode', 'endNode']) {
    assert.deepEqual(roads.properties[name], {pattern: entityIdPattern, reference: 'roads.geojson'}, name);
  }
  for (const name of ['from', 'to']) {
    assert.deepEqual(roads.properties[name], {
      pattern: entityIdPattern,
      reference: 'roads.geojson',
      requiredForKinds: ['restriction'],
      allowedForKinds: ['restriction']
    }, name);
  }
  assert.deepEqual(roads.properties.restriction.requiredForKinds, ['restriction']);
  assert.deepEqual(roads.properties.restriction.allowedForKinds, ['restriction']);
  assert.deepEqual(roads.properties.viaNodes, {
    type: 'identifiers',
    pattern: '^(node/[1-9][0-9]*|local:[0-9a-f-]{36})$',
    reference: 'roads.geojson',
    allowedForKinds: ['restriction']
  });
  assert.deepEqual(roads.properties.viaWays, {
    type: 'identifiers',
    pattern: '^(way/[1-9][0-9]*|local:[0-9a-f-]{36})$',
    reference: 'roads.geojson',
    allowedForKinds: ['restriction']
  });
  for (const kind of ['street', 'junction', 'restriction']) {
    assert.ok(roads.properties.kind.enum.includes(kind), kind);
  }
});

// Entrances and labels live on buildings; a business POI is the building's own tags and icon point.
test('version 5 buildings carry entrances, labels and business tags in one file', () => {
  const buildings = version5LayerRules()['buildings.geojson'];
  const releasedBuildings = releasedLayerRules()['buildings.geojson'];
  assert.deepEqual(buildings.geometries, ['Polygon', 'Point']);
  assert.deepEqual(buildings.properties.kind.enum, ['building', 'entrance']);
  // The reviewed OSM value is admitted only here; the released versions stay frozen.
  assert.ok(buildings.properties.building.enum.includes('grandstand'));
  assert.equal(releasedBuildings.properties.building.enum.includes('grandstand'), false);
  assert.deepEqual(buildings.properties['addr:streetEntityId'], {pattern: entityIdPattern, reference: 'roads.geojson'});
  assert.deepEqual(buildings.properties.labelPoint, {type: 'position'});
  assert.deepEqual(buildings.properties.labelBearing, {
    type: 'number',
    minimum: 0,
    exclusiveMaximum: 360,
    allowedForKinds: ['building', 'entrance']
  });
  assert.deepEqual(buildings.properties.building.requiredForKinds, ['building']);
  assert.deepEqual(buildings.properties.building.allowedForKinds, ['building']);
  assert.deepEqual(buildings.properties.entrance.requiredForKinds, ['entrance']);
  assert.deepEqual(buildings.properties.entrance.allowedForKinds, ['entrance']);
  assert.deepEqual(buildings.properties.ref, {maxLength: 128});
  assert.deepEqual(buildings.properties.ref, releasedLayerRules()['building-entrances.geojson'].properties.ref);
  assert.deepEqual(buildings.properties.buildingEntityId, {
    pattern: entityIdPattern,
    reference: 'buildings.geojson',
    requiredForKinds: ['entrance'],
    allowedForKinds: ['entrance']
  });
  assert.deepEqual(buildings.properties.visibilityOverride, {type: 'integer', minimum: 1, maximum: 5});
  for (const name of ['addr:city', 'addr:postcode', 'addr:flats', 'addr:floor', 'entrance', 'door', 'wheelchair']) {
    assert.ok(Object.hasOwn(buildings.properties, name), `${name} is kept for a merged entrance`);
  }
  for (const name of poiProperties) {
    assert.ok(Object.hasOwn(buildings.properties, name), name);
  }
  for (const name of ['addr:street', 'energy_class']) {
    assert.equal(Object.hasOwn(buildings.properties, name), false, name);
    assert.ok(Object.hasOwn(releasedBuildings.properties, name), `${name} stays in released rules`);
  }
});

// Places keep stand-alone and inside-building POIs; their visibility is a policy choice, not a stored copy.
test('version 5 places and settlements follow links instead of storing derived facts', () => {
  const layers = version5LayerRules();
  const released = releasedLayerRules();
  assert.deepEqual(layers['places.geojson'].properties.buildingEntityId, {
    pattern: entityIdPattern,
    reference: 'buildings.geojson'
  });
  assert.deepEqual(layers['places.geojson'].properties['addr:streetEntityId'], {
    pattern: entityIdPattern,
    reference: 'roads.geojson'
  });
  assert.deepEqual(layers['places.geojson'].properties.visibilityOverride, {type: 'integer', minimum: 1, maximum: 5});
  for (const name of ['category', 'standalone', 'visibilityLevel', 'addr:street']) {
    assert.equal(Object.hasOwn(layers['places.geojson'].properties, name), false, name);
    assert.ok(Object.hasOwn(released['places.geojson'].properties, name), `${name} stays in released rules`);
  }
  const settlementProperties = layers['settlements.geojson'].properties;
  assert.deepEqual(layers['settlements.geojson'].geometries, ['Point', 'Polygon', 'MultiPolygon']);
  assert.deepEqual(settlementProperties.settlementEntityId, {
    pattern: entityIdPattern,
    reference: 'settlements.geojson',
    requiredForKinds: ['settlement-area'],
    allowedForKinds: ['settlement-area']
  });
  for (const name of ['name', 'place', 'source']) {
    assert.equal(Object.hasOwn(settlementProperties[name], 'required'), false, name);
    assert.deepEqual(settlementProperties[name].requiredForKinds, ['settlement'], name);
    assert.deepEqual(settlementProperties[name].allowedForKinds, ['settlement'], name);
  }
  assert.deepEqual(settlementProperties.population, {type: 'integer', minimum: 0, allowedForKinds: ['settlement']});
  for (const name of ['rank', 'municipality', 'minzoom']) {
    assert.equal(Object.hasOwn(layers['settlements.geojson'].properties, name), false, name);
    assert.ok(Object.hasOwn(released['settlements.geojson'].properties, name), `${name} stays in released rules`);
  }
});

// Relief and rims store only facts; a zoom threshold is a style choice, not a source fact.
test('version 5 relief and rims leave derived values out', () => {
  const layers = version5LayerRules();
  const released = releasedLayerRules();
  assert.deepEqual(layers['relief.geojson'].geometries, ['LineString', 'Point']);
  assert.deepEqual(layers['relief.geojson'].editableKinds, ['contour', 'summit']);
  for (const name of ['index', 'demElevation', 'minzoom', 'description']) {
    assert.equal(Object.hasOwn(layers['relief.geojson'].properties, name), false, name);
  }
  assert.ok(Object.hasOwn(released['summits.geojson'].properties, 'minzoom'), 'released summits stay frozen');
  assert.deepEqual(layers['relief.geojson'].properties.elevation.requiredForKinds, ['contour']);
  assert.deepEqual(layers['relief.geojson'].properties.elevation.allowedForKinds, ['contour']);
  assert.deepEqual(layers['relief.geojson'].properties.ele, {
    type: 'number',
    minimum: -10,
    maximum: 2600,
    allowedForKinds: ['summit']
  });
  assert.deepEqual(layers['relief.geojson'].properties.natural, {
    enum: ['peak', 'hill'],
    requiredForKinds: ['summit'],
    allowedForKinds: ['summit']
  });
  assert.deepEqual(layers['relief.geojson'].properties.visibilityOverride, {type: 'integer', minimum: 1, maximum: 5});
  for (const name of poiProperties) {
    assert.ok(Object.hasOwn(layers['relief.geojson'].properties, name), name);
  }
  assert.deepEqual(layers['canyon-rims.geojson'].properties.bank, {enum: ['left', 'right']});
  assert.deepEqual(layers['canyon-rims.geojson'].properties.riverEntityId, {
    pattern: entityIdPattern,
    reference: 'surface.geojson'
  });
  assert.equal(layers['canyon-rims.geojson'].properties.lengthMetres, undefined);
});

test('released stop facts stay in the top-level rules while version 5 drops them', () => {
  const properties = releasedLayerRules()['transport-stops.geojson'].properties;
  assert.deepEqual(properties.stopId, {required: true, maxLength: 64, addOnly: true});
  assert.deepEqual(properties.side, {enum: ['left', 'right']});
  assert.deepEqual(properties.lines, {type: 'list', maxLength: 64});
  const version5Properties = version5LayerRules()['transport-stops.geojson'].properties;
  assert.deepEqual(Object.keys(version5Properties).sort(), ['name', 'name:en', 'stopId']);
});

// Published version 5 keeps its original shared POI-kind vocabulary.
test('version 5 shares one POI-kind vocabulary with every object that is a POI', () => {
  const layers = version5LayerRules();
  const vocabulary = layers['places.geojson'].properties.kind.enum;
  assert.equal(vocabulary.length, 129);
  const triggers = ['iconPoint', ...poiBusinessTags];
  const poiKinds = {
    'surface.geojson': 'lake',
    'buildings.geojson': 'building',
    'relief.geojson': 'summit'
  };
  for (const [filename, kind] of Object.entries(poiKinds)) {
    const poiKind = layers[filename].properties.poiKind;
    assert.deepEqual(poiKind.enum, vocabulary, filename);
    assert.deepEqual(poiKind.allowedForKinds, [kind], filename);
    assert.deepEqual(poiKind.requiredWithAnyForKinds, {kinds: [kind], any: triggers}, filename);
    assert.deepEqual(layers[filename].properties.iconPoint, {
      type: 'position',
      allowedForKinds: [kind],
      requiredWithAnyForKinds: {kinds: [kind], any: ['poiKind']}
    }, filename);
  }
});

test('version 5 transit rules keep routes released and the network read-only', () => {
  const layers = version5LayerRules();
  assert.deepEqual(layers['transit-routes.json'], releasedLayerRules()['transit-routes.json']);
  assert.deepEqual(layers['transit-network.json'], {operations: [], geometries: ['None'], properties: {}});
});

test('version 6 keeps version-5 rules for files the model does not change', () => {
  const version5 = version5LayerRules();
  const version6 = version6LayerRules();
  const changedModelFiles = new Set([
    'administrative.geojson',
    'bridges.geojson',
    'buildings.geojson',
    'canyon-rims.geojson',
    'green-areas.geojson',
    'places.geojson',
    'relief.geojson',
    'railways.geojson',
    'roads.geojson',
    'settlements.geojson',
    'surface.geojson',
    'transit-routes.json',
    'transit-network.json',
    'transport-stops.geojson'
  ]);
  for (const filename of Object.keys(version5)) {
    if (changedModelFiles.has(filename)) continue;
    assert.deepEqual(version6[filename], version5[filename], filename);
  }
});

test('version 6 normalizes transit into line, direction, variant and timing records', () => {
  const version6 = version6LayerRules();
  assert.equal(Object.hasOwn(version6, 'transit-network.json'), false);
  const routes = version6['transit-routes.json'];
  assert.deepEqual(routes.geometries, ['None']);
  assert.deepEqual(Object.keys(routes.records).sort(), ['direction', 'line', 'timingProfile', 'variant']);
  assert.deepEqual(routes.records.line.properties.network, {required: true, enum: ['bus', 'intercity']});
  assert.deepEqual(Object.keys(routes.records.line.properties).sort(), ['colour', 'name', 'network', 'number']);
  assert.deepEqual(Object.keys(routes.records.direction.properties).sort(), [
    'headsign',
    'lineEntityId'
  ]);
  assert.equal(routes.records.direction.properties.lineEntityId.required, true);
  assert.equal(routes.records.direction.properties.lineEntityId.reference, 'transit-routes.json');
  assert.deepEqual(Object.keys(routes.records.variant.properties).sort(), ['directionEntityId', 'stops']);
  assert.deepEqual(routes.records.variant.properties.stops, {required: true, type: 'routeStops'});
  assert.deepEqual(routes.records.timingProfile, {operations: [], properties: {}});
  assert.equal(Object.hasOwn(version6, 'transport-stops.geojson'), false);
});

test('canyon rims state one optional whole-metre width beside their height', () => {
  const rimProperties = readJSON('relief.schema.json').$defs.canyonRim.then.properties;
  assert.equal(rimProperties.width.type, 'integer');
  assert.match(rimProperties.width.description, /omitted width means 0 m: a vertical edge/);
  const layerRules = releasedLayerRules()['canyon-rims.geojson'].properties;
  assert.deepEqual(layerRules.width, {type: 'integer', minimum: 0, maximum: 2000});
  const widthCases = readJSON('fixtures/editor-property-cases.json').cases.filter(
    ({properties}) => Object.hasOwn(properties, 'width')
  );
  assert.ok(widthCases.some(({properties, isValid}) => isValid && properties.width === 0), 'zero width is valid');
  assert.ok(widthCases.some(({properties, isValid}) => isValid && properties.width > 0), 'a painted width is valid');
  assert.ok(widthCases.some(({isValid}) => !isValid), 'an invalid width case is shared');
});

test('shared fixtures are valid JSON', () => {
  for (const filename of readdirSync(new URL('fixtures/', contractsDirectory))) {
    assert.doesNotThrow(() => readJSON(`fixtures/${filename}`), filename);
  }
});

// Version 2 schema tests: buildings-v2, places-v2, relief-v2 adopt entitySchemaVersion: 2 and sourceMemberships
test('buildings-v2 schema adopts version-2 identity and lineage', () => {
  const schema = readJSON('buildings-v2.schema.json');
  assert.equal(schema.$id, 'https://github.com/ivanov-gv/cg-map/contracts/buildings/v2');
  assert.equal(schema.properties.entitySchemaVersion.const, 2);
  const feature = schema.$defs.feature;
  assert.ok(feature.properties.properties.allOf.some(ref => ref.$ref && ref.$ref.includes('entity-lineage/v2')));
  // kind includes building, entrance and the separately owned address point
  assert.deepEqual(feature.properties.properties.properties.kind.enum, ['building', 'entrance', 'address']);
  // building enum includes grandstand
  assert.ok(feature.properties.properties.properties.building.enum.includes('grandstand'));
  // addr:streetEntityId reuses the shared canonical entity ID definition.
  assert.equal(feature.properties.properties.properties['addr:streetEntityId'].$ref, entityIdSchemaReference);
  assert.equal(feature.properties.properties.properties.buildingEntityId.$ref, entityIdSchemaReference);
  assert.ok(feature.properties.properties.allOf.some(ref => ref.$ref && ref.$ref.includes('poi-roles/v1')));
  assert.equal(Object.hasOwn(feature.properties.properties.properties, 'poiKind'), false);
});

test('places-v2 schema adopts version-2 identity and lineage', () => {
  const schema = readJSON('places-v2.schema.json');
  assert.equal(schema.$id, 'https://github.com/ivanov-gv/cg-map/contracts/places/v2');
  assert.equal(schema.properties.entitySchemaVersion.const, 2);
  const feature = schema.$defs.feature;
  assert.ok(feature.properties.properties.allOf.some(ref => ref.$ref && ref.$ref.includes('entity-lineage/v2')));
  // Independent places use one structural kind and at least one source role; primary names stay optional.
  const kind = feature.properties.properties.properties.kind;
  assert.deepEqual(kind, {const: 'place'});
  const placeProperties = feature.properties.properties.properties;
  assert.equal(feature.properties.properties.required.includes('name'), false);
  assert.deepEqual(placeProperties.name, {type: 'string', minLength: 1, maxLength: 120, pattern: '\\S'});
  assert.deepEqual(placeProperties.iconPoint, {$ref: '#/$defs/position'});
  assert.ok(feature.properties.properties.allOf.some(ref => ref.$ref?.endsWith('/$defs/placeRolePresence')));
  assert.deepEqual(version6LayerRules()['places.geojson'].requiredAny, [
    'amenity', 'shop', 'tourism', 'historic', 'craft', 'office', 'healthcare', 'man_made', 'leisure', 'highway'
  ]);
  const postalFieldLengths = {
    'addr:city': 120,
    'addr:postcode': 32,
    'addr:flats': 128,
    'addr:floor': 128
  };
  const version6PlaceRules = version6LayerRules()['places.geojson'];
  const version5PlaceRules = version5LayerRules()['places.geojson'];
  assert.deepEqual(version6PlaceRules.properties.highway, {
    enum: ['bus_stop'],
    allowedForKinds: ['place']
  });
  assert.deepEqual(version6PlaceRules.properties.iconPoint, {
    type: 'position',
    allowedForKinds: ['place']
  });
  assert.equal(Object.hasOwn(version5PlaceRules.properties, 'iconPoint'), false);
  assert.equal(version6PlaceRules.properties.name.required, undefined);
  assert.deepEqual(version6PlaceRules.properties.name.forbiddenValues, ['']);
  assert.equal(version5PlaceRules.properties.name.required, true);
  assert.equal(version5PlaceRules.properties.name.pattern, undefined);
  for (const [propertyName, maxLength] of Object.entries(postalFieldLengths)) {
    assert.deepEqual(placeProperties[propertyName], {type: 'string', maxLength});
    assert.deepEqual(version6PlaceRules.properties[propertyName], {maxLength});
    assert.equal(Object.hasOwn(version5PlaceRules.properties, propertyName), false, propertyName);
  }
  // Entity links use the shared canonical entity ID definition.
  assert.equal(placeProperties.buildingEntityId.$ref, entityIdSchemaReference);
  assert.equal(placeProperties['addr:streetEntityId'].$ref, entityIdSchemaReference);
});

test('places-v2 accepts only positive decimal ePodgorica car-park references', () => {
  const schema = readJSON('places-v2.schema.json');
  for (const validValue of ['5', '123456789012345678']) {
    const place = sourceFeature('node/711', pointGeometry, {
      kind: 'place',
      amenity: 'cafe',
      'ref:epodgorica': validValue
    });

    assert.equal(
      validate(schema, sourceCollection([place])),
      true,
      `a positive decimal string is valid: ${validValue}`
    );
  }

  for (const invalidValue of ['', '0', '05', 'abc', 5, '1234567890123456789']) {
    const invalidPlace = sourceFeature('node/711', pointGeometry, {
      kind: 'place',
      amenity: 'cafe',
      'ref:epodgorica': invalidValue
    });

    assert.equal(
      validate(schema, sourceCollection([invalidPlace])),
      false,
      `invalid ePodgorica car-park reference: ${JSON.stringify(invalidValue)}`
    );
  }
});

test('version 6 rejects whitespace-only supplied place names', () => {
  const version6NameRule = version6LayerRules()['places.geojson'].properties.name;
  const version5NameRule = version5LayerRules()['places.geojson'].properties.name;
  assert.equal(version6NameRule.pattern, '\\S');
  assert.equal(version5NameRule.pattern, undefined);
});

test('places-v2 preserves reviewed area POI positions without inferring missing ones', () => {
  const schema = readJSON('places-v2.schema.json');
  const fixture = readJSON('fixtures/places-area-poi-cases.json');
  const placesRule = version6LayerRules()['places.geojson'];

  assert.ok(validate(schema, fixture), `populated area POI fixture: ${JSON.stringify(validate.errors)}`);
  const placeWithoutName = structuredClone(fixture.features[0]);
  delete placeWithoutName.properties.name;
  assert.equal(validate(schema, sourceCollection([placeWithoutName])), true, 'primary name stays optional');
  const placeWithWhitespaceOnlyName = structuredClone(fixture.features[0]);
  placeWithWhitespaceOnlyName.properties.name = ' \t\n';
  assert.equal(
    validate(schema, sourceCollection([placeWithWhitespaceOnlyName])),
    false,
    'a supplied primary name must contain non-whitespace text'
  );
  assert.deepEqual(placesRule.geometries, ['Point', 'Polygon', 'MultiPolygon']);
  assert.deepEqual(version5LayerRules()['places.geojson'].geometries, ['Point']);
  assert.deepEqual(fixture.features.map(({geometry}) => geometry.type), ['Polygon', 'MultiPolygon']);
  assert.deepEqual(fixture.features[0].properties.iconPoint, [19.255, 42.445]);
  assert.equal(Object.hasOwn(fixture.features[1].properties, 'iconPoint'), false);
  assert.equal(fixture.features[0].properties.buildingEntityId, 'way/702');
  assert.equal(fixture.features[0].properties['addr:streetEntityId'], 'way/703');
  const placePostalFacts = fixture.features[0].properties;
  assert.deepEqual({
    'addr:city': placePostalFacts['addr:city'],
    'addr:postcode': placePostalFacts['addr:postcode'],
    'addr:flats': placePostalFacts['addr:flats'],
    'addr:floor': placePostalFacts['addr:floor']
  }, {'addr:city': 'Podgorica', 'addr:postcode': '81000', 'addr:flats': '1', 'addr:floor': '2'});

  for (const feature of fixture.features) {
    assert.equal(Object.hasOwn(feature.properties, 'labelPoint'), false);
  }

  const placeWithInvalidIconPoint = structuredClone(fixture.features[0]);
  placeWithInvalidIconPoint.properties.iconPoint = [190, 42.44];
  assert.equal(
    validate(schema, sourceCollection([placeWithInvalidIconPoint])),
    false,
    'reviewed icon positions retain the canonical coordinate bounds'
  );

  const polygonFeature = fixture.features.find(({geometry}) => geometry.type === 'Polygon');
  const multiPolygonFeature = fixture.features.find(({geometry}) => geometry.type === 'MultiPolygon');
  const invalidGeometries = [
    {
      name: 'unsupported LineString',
      feature: {...polygonFeature, geometry: lineGeometry}
    },
    {
      name: 'legacy None pseudo-geometry',
      feature: {...polygonFeature, geometry: {type: 'None', coordinates: []}}
    },
    {
      name: 'Polygon coordinates without ring nesting',
      feature: {
        ...polygonFeature,
        geometry: {
          type: 'Polygon',
          coordinates: polygonFeature.geometry.coordinates[0]
        }
      }
    },
    {
      name: 'MultiPolygon coordinates without polygon nesting',
      feature: {
        ...multiPolygonFeature,
        geometry: {
          type: 'MultiPolygon',
          coordinates: multiPolygonFeature.geometry.coordinates[0]
        }
      }
    },
    {
      name: 'position with a third coordinate',
      feature: {
        ...polygonFeature,
        geometry: {
          ...polygonFeature.geometry,
          coordinates: polygonFeature.geometry.coordinates.map(ring =>
            ring.map(([longitude, latitude]) => [longitude, latitude, 0])
          )
        }
      }
    },
    {
      name: 'position outside the local coordinate bounds',
      feature: {
        ...polygonFeature,
        geometry: {
          ...polygonFeature.geometry,
          coordinates: polygonFeature.geometry.coordinates.map(ring =>
            ring.map((position, index) => index === 0 ? [190, position[1]] : position)
          )
        }
      }
    }
  ];

  for (const {name, feature} of invalidGeometries) {
    assert.equal(validate(schema, sourceCollection([feature])), false, name);
  }

  const cacheAliases = {category: 'attraction', standalone: true, visibilityLevel: 3};
  for (const [alias, value] of Object.entries(cacheAliases)) {
    const featureWithCacheAlias = structuredClone(polygonFeature);
    featureWithCacheAlias.properties[alias] = value;
    assert.equal(validate(schema, sourceCollection([featureWithCacheAlias])), false, alias);
  }
});

test('relief-v2 schema adopts version-2 identity and stores summit classification once', () => {
  const schema = readJSON('relief-v2.schema.json');
  assert.equal(schema.$id, 'https://github.com/ivanov-gv/cg-map/contracts/relief/v2');
  assert.equal(schema.properties.entitySchemaVersion.const, 2);
  const feature = schema.$defs.feature;
  const properties = feature.properties.properties.properties;
  assert.ok(feature.properties.properties.allOf.some(ref => ref.$ref && ref.$ref.includes('entity-lineage/v2')));
  // kind enum is contour and summit only (no ridge, slope, canyon-rim)
  assert.deepEqual(properties.kind.enum, ['contour', 'summit']);
  assert.equal(Object.hasOwn(properties, 'natural'), false);
  // elevation required for contour
  const contourRule = feature.properties.properties.allOf.find(r => r.if?.properties?.kind?.const === 'contour');
  assert.ok(contourRule);
  assert.deepEqual(contourRule.then.required, ['elevation']);
  // Summit uses its kind as classification; sourced elevation remains optional.
  const summitRule = feature.properties.properties.allOf.find(r => r.if?.properties?.kind?.const === 'summit');
  assert.ok(summitRule);
  assert.equal(summitRule.then.required, undefined);
  assert.ok(properties.ele);
  assert.ok(feature.properties.properties.allOf.some(ref => ref.$ref && ref.$ref.includes('poi-roles/v1')));
  assert.equal(Object.hasOwn(feature.properties.properties.properties, 'poiKind'), false);
});

test('new canonical schemas are valid and exported', () => {
  const newSchemas = [
    'administrative.schema.json',
    'surface.schema.json',
    'green-areas.schema.json',
    'settlements.schema.json',
    'roads.schema.json',
    'canyon-rims.schema.json',
    'bridges.schema.json',
    'railways.schema.json',
    'buildings-v2.schema.json',
    'places-v2.schema.json',
    'relief-v2.schema.json'
  ];
  for (const filename of newSchemas) {
    const schema = readJSON(filename);
    assert.ok(schema.$schema, `${filename} needs $schema`);
    assert.ok(schema.$id, `${filename} needs $id`);
    assert.ok(schema.title, `${filename} needs a title`);
    assert.ok(schema.type || schema.properties, `${filename} needs a shape`);
    assert.equal(schema.properties.entitySchemaVersion.const, 2, `${filename} must have entitySchemaVersion: 2`);
    const feature = schema.$defs.feature;
    assert.ok(feature, `${filename} must have $defs.feature`);
    assert.ok(feature.properties.properties.allOf.some(ref => ref.$ref && ref.$ref.includes('entity-lineage/v2')),
      `${filename} must reference entity-lineage/v2`);
  }
});

test('editor-bundle version 6 lists exactly 12 canonical files', () => {
  const schema = readJSON('editor-bundle.schema.json');
  const v6Branch = schema.oneOf.find(b => b.properties.version.const === 6);
  assert.ok(v6Branch, 'version 6 branch must exist');
  const files = v6Branch.properties.layers.items.properties.filename.enum;
  assert.deepEqual(files.sort(), [
    'administrative.geojson',
    'bridges.geojson',
    'buildings.geojson',
    'canyon-rims.geojson',
    'green-areas.geojson',
    'places.geojson',
    'railways.geojson',
    'relief.geojson',
    'roads.geojson',
    'settlements.geojson',
    'surface.geojson',
    'transit-routes.json'
  ]);
});

test('canyon-rims schema allows optional bank and riverEntityId for all methods', () => {
  const schema = readJSON('canyon-rims.schema.json');
  const feature = schema.$defs.feature;
  const propSchema = feature.properties.properties;
  const propRequired = propSchema.required;
  // bank and riverEntityId are not required at top level
  assert.equal(propRequired.includes('bank'), false);
  assert.equal(propRequired.includes('riverEntityId'), false);
  // method enum includes all three
  assert.deepEqual(propSchema.properties.method.enum, ['osm-cliff', 'dem-canyon-bank', 'editor-drawn']);
  // No conditional requirement for bank/riverEntityId based on method
  const conditionalRules = propSchema.allOf.filter(r => r.if?.properties?.method);
  assert.equal(conditionalRules.length, 0, 'no conditional requirement for bank/riverEntityId');
});

test('administrative schema has correct ISO3166-2 requirements per kind', () => {
  const schema = readJSON('administrative.schema.json');
  const feature = schema.$defs.feature;
  const propSchema = feature.properties.properties;
  const props = propSchema.properties;
  // Country kind requires name, ISO3166-2 is just country code (ME, AL, BA, HR, RS, XK)
  const countryRule = propSchema.allOf.find(r => r.if?.properties?.kind?.const === 'country');
  assert.ok(countryRule);
  assert.deepEqual(countryRule.then.required, ['name']);
  // Municipality kind requires name, ISO3166-2 (ME-XX), labelPoint
  const municipalityRule = propSchema.allOf.find(r => r.if?.properties?.kind?.const === 'municipality');
  assert.ok(municipalityRule);
  assert.deepEqual(municipalityRule.then.required, ['name', 'ISO3166-2', 'labelPoint']);
  // ISO3166-2 pattern allows both country codes and municipality codes
  assert.match(props['ISO3166-2'].pattern, /ME\|AL\|BA\|HR\|RS\|XK/);
});

test('all canonical schemas reject unknown and legacy feature properties', () => {
  const schemas = [
    'administrative.schema.json',
    'surface.schema.json',
    'green-areas.schema.json',
    'settlements.schema.json',
    'roads.schema.json',
    'canyon-rims.schema.json',
    'bridges.schema.json',
    'railways.schema.json',
    'buildings-v2.schema.json',
    'places-v2.schema.json',
    'relief-v2.schema.json'
  ];
  for (const filename of schemas) {
    const schema = readJSON(filename);
    const feature = schema.$defs.feature;
    const propSchema = feature.properties.properties;
    assert.equal(propSchema.unevaluatedProperties, false, `${filename} must reject unevaluated feature properties`);
    // Check that entity-lineage/v2 is referenced
    const hasLineageRef = propSchema.allOf.some(ref => ref.$ref && ref.$ref.includes('entity-lineage/v2'));
    assert.ok(hasLineageRef, `${filename} must reference entity-lineage/v2`);
  }
});

test('surface schema rejects legacy fields through its closed property allowlist', () => {
  const schema = readJSON('surface.schema.json');
  const feature = schema.$defs.feature;
  const propSchema = feature.properties.properties;
  assert.equal(propSchema.unevaluatedProperties, false);
  // Check that id/osm_id/footprintIndex are not in properties
  const props = propSchema.properties;
  assert.equal(Object.hasOwn(props, 'id'), false);
  assert.equal(Object.hasOwn(props, 'osm_id'), false);
  assert.equal(Object.hasOwn(props, 'footprintIndex'), false);
  assert.equal(Object.hasOwn(props, 'lengthMetres'), false);
  assert.equal(Object.hasOwn(props, 'areaSquareMetres'), false);
});

test('green-areas schema rejects legacy fields and validates shade ownership', () => {
  const schema = readJSON('green-areas.schema.json');
  const feature = schema.$defs.feature;
  const propSchema = feature.properties.properties;
  assert.equal(propSchema.unevaluatedProperties, false);
  const props = propSchema.properties;
  assert.equal(Object.hasOwn(props, 'id'), false);
  assert.equal(Object.hasOwn(props, 'osm_id'), false);
  // Shade requires greenAreaEntityId
  const shadeRule = propSchema.allOf.find(r => r.if?.properties?.kind?.const === 'shade');
  assert.ok(shadeRule);
  assert.deepEqual(shadeRule.then.required, ['greenAreaEntityId']);
});

test('settlements schema rejects legacy rank/municipality/minzoom', () => {
  const schema = readJSON('settlements.schema.json');
  const feature = schema.$defs.feature;
  const propSchema = feature.properties.properties;
  assert.equal(propSchema.unevaluatedProperties, false);
  const props = propSchema.properties;
  assert.equal(Object.hasOwn(props, 'rank'), false);
  assert.equal(Object.hasOwn(props, 'municipality'), false);
  assert.equal(Object.hasOwn(props, 'minzoom'), false);
  assert.equal(Object.hasOwn(props, 'id'), false);
  assert.equal(Object.hasOwn(props, 'osm_id'), false);
});

test('roads schema rejects legacy startLevel/endLevel/inGreenArea', () => {
  const schema = readJSON('roads.schema.json');
  const feature = schema.$defs.feature;
  const propSchema = feature.properties.properties;
  assert.equal(propSchema.unevaluatedProperties, false);
  const props = propSchema.properties;
  assert.equal(Object.hasOwn(props, 'startLevel'), false);
  assert.equal(Object.hasOwn(props, 'endLevel'), false);
  assert.equal(Object.hasOwn(props, 'inGreenArea'), false);
  assert.equal(Object.hasOwn(props, 'id'), false);
  assert.equal(Object.hasOwn(props, 'osm_id'), false);
  assert.equal(Object.hasOwn(props, 'footprintIndex'), false);
});

test('road and railway schemas allow optional typed bridgeEntityId links', () => {
  for (const [filename, kind] of [
    ['roads.schema.json', 'residential'],
    ['railways.schema.json', 'rail']
  ]) {
    const schema = readJSON(filename);
    const feature = sourceFeature('way/500', lineGeometry, {
      kind,
      bridge: 'yes',
      bridgeEntityId: 'relation/9001'
    });

    assert.equal(
      validate(schema, sourceCollection([feature])),
      true,
      `${filename} accepts a typed bridge owner ID: ${JSON.stringify(validate.errors)}`
    );

    delete feature.properties.bridgeEntityId;
    assert.equal(
      validate(schema, sourceCollection([feature])),
      true,
      `${filename} keeps the bridge owner link optional: ${JSON.stringify(validate.errors)}`
    );

    feature.properties.bridgeEntityId = 'not-an-entity-id';
    assert.equal(
      validate(schema, sourceCollection([feature])),
      false,
      `${filename} rejects an invalid bridge owner ID`
    );
  }
});

test('roads schema allows settlementEntityId only on street kind', () => {
  const schema = readJSON('roads.schema.json');
  const streetCases = readJSON('fixtures/street-identity-cases.json').roadsSchemaCases;

  // Valid scoped street
  assert.equal(validate(schema, streetCases.validScopedStreet), true, 'scoped street valid: ' + JSON.stringify(validate.errors));

  // Valid unscoped street
  assert.equal(validate(schema, streetCases.validUnscopedStreet), true, 'unscoped street valid: ' + JSON.stringify(validate.errors));

  // Valid address-only street
  assert.equal(validate(schema, streetCases.validAddressOnlyStreet), true, 'address-only street valid: ' + JSON.stringify(validate.errors));

  // Invalid: settlementEntityId on road (not street)
  assert.equal(validate(schema, streetCases.invalidSettlementEntityIdOnRoad), false, 'road must not have settlementEntityId');
});

test('map-catalog schema declares street settlementEntityId link to settlement', () => {
  const catalogSchema = readJSON('map-catalog.schema.json');
  const catalogCases = readJSON('fixtures/street-identity-cases.json').mapCatalogCases;

  // Valid scoped street
  assert.equal(validate(catalogSchema, catalogCases.validScopedStreet), true, 'scoped street valid: ' + JSON.stringify(validate.errors));

  // Valid unscoped street
  assert.equal(validate(catalogSchema, catalogCases.validUnscopedStreet), true, 'unscoped street valid: ' + JSON.stringify(validate.errors));

  // Valid address-only street
  assert.equal(validate(catalogSchema, catalogCases.validAddressOnlyStreet), true, 'address-only street valid: ' + JSON.stringify(validate.errors));

  // Schema declares settlementEntityId as allowed link for streets (target validation is producer responsibility)
  const streetRule = catalogSchema.$defs.entity.allOf.find(r =>
    r.if?.properties?.owner?.const === 'roads.geojson' && r.if?.properties?.kind?.const === 'street'
  );
  assert.ok(streetRule, 'street rule must exist');
  assert.deepEqual(streetRule.then.properties.links.propertyNames.enum, ['settlementEntityId'], 'street links must allow only settlementEntityId');

  // Invalid: settlementEntityId on road (not street) - road kind has no links propertyNames restriction for settlementEntityId
  assert.equal(validate(catalogSchema, catalogCases.invalidSettlementEntityIdOnRoad), false, 'road must not have settlementEntityId in catalog');
});

test('editor-layers version 6 declares street settlementEntityId with correct reference and kinds', () => {
  const editorLayers = readJSON('editor-layers.json');
  const v6Roads = editorLayers.bundleRules['6'].layers['roads.geojson'];
  const settlementEntityIdRule = v6Roads.properties.settlementEntityId;
  assert.ok(settlementEntityIdRule, 'settlementEntityId rule must exist');
  assert.equal(settlementEntityIdRule.reference, 'settlements.geojson', 'reference must be settlements.geojson');
  assert.deepEqual(settlementEntityIdRule.referenceKinds, {
    point: ['settlement'],
    area: ['settlement']
  }, 'referenceKinds must list settlement point and settlement area (both kind settlement)');
  assert.deepEqual(settlementEntityIdRule.allowedForKinds, ['street'], 'allowedForKinds must be street only');
  // Pattern matches entity-lineage/v2 entityId
  assert.ok(settlementEntityIdRule.pattern, 'pattern must exist');
});

test('editor-layers version 6 resolves road and railway bridge links to bridge owners', () => {
  const editorLayers = readJSON('editor-layers.json');
  const v6Layers = editorLayers.bundleRules['6'].layers;
  const roadSchema = readJSON('roads.schema.json');
  const railwaySchema = readJSON('railways.schema.json');
  const roadProperties = roadSchema.$defs.feature.properties.properties;
  const railwayProperties = railwaySchema.$defs.feature.properties.properties;
  const roadKinds = roadProperties.properties.kind.enum;
  const railwayKinds = railwayProperties.properties.kind.enum;
  const roadBridgeKinds = v6Layers['roads.geojson'].properties.bridgeEntityId.allowedForKinds;
  const railwayBridgeKinds = v6Layers['railways.geojson'].properties.bridgeEntityId.allowedForKinds;
  const nonRoadParts = new Set(['street', 'junction', 'restriction']);

  assert.deepEqual(roadBridgeKinds, roadKinds.filter(kind => !nonRoadParts.has(kind)));
  assert.deepEqual(railwayBridgeKinds, railwayKinds);
  for (const filename of ['roads.geojson', 'railways.geojson']) {
    const bridgeEntityIdRule = v6Layers[filename].properties.bridgeEntityId;
    assert.ok(bridgeEntityIdRule, `${filename} has a bridgeEntityId property rule`);
    assert.equal(bridgeEntityIdRule.reference, 'bridges.geojson');
    assert.deepEqual(bridgeEntityIdRule.referenceKinds, {area: ['bridge']});
    assert.ok(bridgeEntityIdRule.pattern, `${filename} validates typed bridge IDs`);
  }
});

test('uniqueness fixture cases are schema-valid (producer enforces uniqueness)', () => {
  const schema = readJSON('roads.schema.json');
  const cases = readJSON('fixtures/street-identity-cases.json').roadsSchemaCases;

  // Strip expectedProducerError from collections for schema validation
  const stripExpectedError = collection => {
    const copy = {...collection};
    delete copy.expectedProducerError;
    return copy;
  };

  // Duplicate scoped name - valid per schema, producer rejects
  assert.equal(validate(schema, stripExpectedError(cases.invalidDuplicateScopedName)), true, 'duplicate scoped name valid per schema: ' + JSON.stringify(validate.errors));

  // Duplicate unscoped name - valid per schema, producer rejects
  assert.equal(validate(schema, stripExpectedError(cases.invalidDuplicateUnscopedName)), true, 'duplicate unscoped name valid per schema: ' + JSON.stringify(validate.errors));

  // Same name in two settlements - valid per schema
  assert.equal(validate(schema, stripExpectedError(cases.validSameNameTwoSettlements)), true, 'same name two settlements valid per schema: ' + JSON.stringify(validate.errors));
});

test('relief-v2 schema rejects legacy ridge/slope/canyon-rim/index/demElevation', () => {
  const schema = readJSON('relief-v2.schema.json');
  const feature = schema.$defs.feature;
  const propSchema = feature.properties.properties;
  assert.equal(propSchema.unevaluatedProperties, false);
  const props = propSchema.properties;
  // Only contour and summit kinds allowed
  assert.deepEqual(props.kind.enum, ['contour', 'summit']);
  // Legacy fields not in properties
  assert.equal(Object.hasOwn(props, 'index'), false);
  assert.equal(Object.hasOwn(props, 'demElevation'), false);
  assert.equal(Object.hasOwn(props, 'ridge'), false);
  assert.equal(Object.hasOwn(props, 'slope'), false);
  assert.equal(Object.hasOwn(props, 'canyon-rim'), false);
  assert.equal(Object.hasOwn(props, 'natural'), false);
  assert.equal(Object.hasOwn(props, 'id'), false);
  assert.equal(Object.hasOwn(props, 'osm_id'), false);
  assert.equal(Object.hasOwn(props, 'heightCheck'), false);
  assert.equal(Object.hasOwn(props, 'mismatch'), false);
  assert.equal(Object.hasOwn(props, 'minzoom'), false);
});

test('buildings-v2 schema rejects legacy osm_id/footprintIndex/energy_class/addr:street', () => {
  const schema = readJSON('buildings-v2.schema.json');
  const feature = schema.$defs.feature;
  const propSchema = feature.properties.properties;
  assert.equal(propSchema.unevaluatedProperties, false);
  const props = propSchema.properties;
  assert.equal(Object.hasOwn(props, 'osm_id'), false);
  assert.equal(Object.hasOwn(props, 'footprintIndex'), false);
  assert.equal(Object.hasOwn(props, 'energy_class'), false);
  assert.equal(Object.hasOwn(props, 'addr:street'), false);
  assert.equal(Object.hasOwn(props, 'id'), false);
  assert.equal(Object.hasOwn(props, 'addr:streetEntityIds'), false);
});

test('places-v2 schema rejects legacy id/category/standalone/visibilityLevel/addr:street', () => {
  const schema = readJSON('places-v2.schema.json');
  const feature = schema.$defs.feature;
  const propSchema = feature.properties.properties;
  assert.equal(propSchema.unevaluatedProperties, false);
  const props = propSchema.properties;
  assert.equal(Object.hasOwn(props, 'id'), false);
  assert.equal(Object.hasOwn(props, 'category'), false);
  assert.equal(Object.hasOwn(props, 'standalone'), false);
  assert.equal(Object.hasOwn(props, 'visibilityLevel'), false);
  assert.equal(Object.hasOwn(props, 'addr:street'), false);
  assert.equal(Object.hasOwn(props, 'osm_id'), false);
});

test('version 6 source registry maps exactly the bundle files to their source schemas', () => {
  const registry = readJSON('canonical-bundle.schema.json');
  const bundleSchema = readJSON('editor-bundle.schema.json');
  const version6 = bundleSchema.oneOf.find(branch => branch.properties.version.const === 6);
  const manifestFiles = version6.properties.layers.items.properties.filename.enum;
  const expectedFiles = [...canonicalSchemasByFile.keys()].sort();
  const schemaReferences = Object.fromEntries(
    [...canonicalSchemasByFile].map(([filename, schemaFilename]) => [filename, {$ref: readJSON(schemaFilename).$id}])
  );

  assert.deepEqual([...manifestFiles].sort(), expectedFiles);
  assert.deepEqual(Object.keys(version6LayerRules()).sort(), expectedFiles);
  assert.deepEqual([...registry.required].sort(), expectedFiles);
  assert.deepEqual(registry.properties, schemaReferences);
  assert.equal(registry.additionalProperties, false);
  assert.equal(typeof ajv.compile(registry), 'function');
});

test('version 6 canonical bundle validates without a separate stops file', () => {
  const registry = readJSON('canonical-bundle.schema.json');
  const bundle = canonicalBundleWithoutStops();

  assert.equal(validate(registry, bundle), true, JSON.stringify(validate.errors));
});

test('version 6 canonical bundle rejects a separate transport stops file', () => {
  const registry = readJSON('canonical-bundle.schema.json');
  const bundleWithStops = {
    ...canonicalBundleWithoutStops(),
    'transport-stops.geojson': sourceCollection([])
  };

  assert.equal(validate(registry, bundleWithStops), false, 'stops are represented as places, not a separate file');
});

test('version 6 keeps real green-area POI facts on the area without inventing a point', () => {
  const greenSchema = readJSON('green-areas.schema.json');
  const localizedAreaName = sourceFeature('way/961707115', polygonGeometry, {
    kind: 'grass',
    'name:sr-Latn': 'Lokalni naziv'
  });
  const realAreaPoi = sourceFeature('way/961707114', polygonGeometry, {
    kind: 'grass',
    name: 'Duklja',
    historic: 'archaeological_site',
    phone: '+382 20 000 000'
  });
  const collection = sourceCollection([localizedAreaName, realAreaPoi]);

  assert.ok(validate(greenSchema, collection), JSON.stringify(validate.errors));
  assert.equal(Object.hasOwn(localizedAreaName.properties, 'poiKind'), false);
  assert.equal(Object.hasOwn(realAreaPoi.properties, 'iconPoint'), false);

  const cachedClassification = structuredClone(collection);
  cachedClassification.features[0].properties.category = 'archaeological_site';
  cachedClassification.features[0].properties.visibilityLevel = 3;
  assert.equal(validate(greenSchema, cachedClassification), false);

  const rules = version6LayerRules()['green-areas.geojson'];
  const greenProperties = greenSchema.$defs.feature.properties.properties.properties;
  const poiBusinessFields = ['phone', 'website', 'email', 'opening_hours', 'wheelchair', 'level', 'cuisine', 'wikidata', 'wikipedia'];
  const roleNames = Object.keys(readJSON('poi-roles.schema.json').$defs.roleFacts.properties);
  assert.equal(Object.hasOwn(greenProperties, 'poiKind'), false);
  assert.equal(Object.hasOwn(rules.properties, 'highway'), false);
  for (const roleName of roleNames) {
    assert.deepEqual(greenProperties[roleName], undefined, `${roleName} is provided by the shared role schema`);
    assert.deepEqual(rules.properties[roleName].allowedForKinds, rules.properties.iconPoint.allowedForKinds, roleName);
  }
  for (const field of poiBusinessFields) {
    assert.ok(Object.hasOwn(greenProperties, field), `schema field ${field}`);
    assert.ok(Object.hasOwn(rules.properties, field), `editing rule ${field}`);
    assert.ok(rules.properties[field].allowedForKinds.includes('grass'), `allowed kind for ${field}`);
  }
  assert.equal(rules.properties.iconPoint.type, 'position');
  assert.equal(rules.properties.iconPoint.requiredWithAnyForKinds, undefined);
  assert.equal(rules.properties.category, undefined);
  assert.equal(rules.properties.visibilityLevel, undefined);
});

test('version 6 accepts an area-only settlement without a fabricated point', () => {
  const areaSettlement = sourceFeature('way/383768698', polygonGeometry, {
    kind: 'settlement',
    name: 'Area-only settlement',
    place: 'village'
  });
  const pointSettlement = sourceFeature('node/23', pointGeometry, {
    kind: 'settlement',
    name: 'Town',
    place: 'town'
  });
  const linkedArea = sourceFeature('way/24', polygonGeometry, {
    kind: 'settlement-area',
    settlementEntityId: 'node/23'
  });
  const collection = sourceCollection([areaSettlement, pointSettlement, linkedArea]);

  assert.ok(validate(readJSON('settlements.schema.json'), collection), JSON.stringify(validate.errors));
  assert.equal(areaSettlement.geometry.type, 'Polygon');
  assert.equal(Object.hasOwn(areaSettlement.properties, 'settlementEntityId'), false);
  assert.equal(Object.hasOwn(areaSettlement.properties, 'population'), false);
  assert.equal(Object.hasOwn(areaSettlement.properties, 'source'), false);

  const linkedAreaWithDuplicateFacts = structuredClone(collection);
  linkedAreaWithDuplicateFacts.features[2].properties.name = 'Town';
  assert.equal(validate(readJSON('settlements.schema.json'), linkedAreaWithDuplicateFacts), false);

  const settlementRules = version6LayerRules()['settlements.geojson'];
  assert.deepEqual(settlementRules.geometriesForKinds.settlement, {
    point: ['Point'],
    area: ['Polygon', 'MultiPolygon']
  });
  assert.equal(settlementRules.properties.population.requiredForKinds, undefined);
  assert.equal(settlementRules.properties.source.requiredForKinds, undefined);
});

test('version 6 keeps copied settlement source facts on the settlement owner', () => {
  const schema = readJSON('settlements.schema.json');
  const pointSettlement = sourceFeature('node/24', pointGeometry, {
    kind: 'settlement',
    name: 'Point settlement',
    place: 'city',
    wikidata: 'Q3421461',
    capital: '6',
    admin_level: 8
  });
  const areaSettlement = sourceFeature('way/25', polygonGeometry, {
    kind: 'settlement',
    name: 'Area settlement',
    place: 'village',
    wikidata: 'Q3042604',
    capital: 'yes',
    admin_level: 2
  });
  const linkedArea = sourceFeature('way/26', polygonGeometry, {
    kind: 'settlement-area',
    settlementEntityId: 'node/24'
  });
  const collection = sourceCollection([pointSettlement, areaSettlement, linkedArea]);

  assert.ok(validate(schema, collection), JSON.stringify(validate.errors));

  const invalidValues = [
    ['wikidata', 42],
    ['capital', true],
    ['admin_level', '8']
  ];
  for (const [propertyName, invalidValue] of invalidValues) {
    const invalidCollection = structuredClone(collection);
    invalidCollection.features[0].properties[propertyName] = invalidValue;
    assert.equal(validate(schema, invalidCollection), false, `${propertyName} must keep its source type`);
  }

  const linkedAreaFacts = [
    ['wikidata', 'Q3421461'],
    ['capital', '6'],
    ['admin_level', 8]
  ];
  for (const [propertyName, value] of linkedAreaFacts) {
    const linkedAreaWithCopiedFact = structuredClone(collection);
    linkedAreaWithCopiedFact.features[2].properties[propertyName] = value;
    assert.equal(validate(schema, linkedAreaWithCopiedFact), false, `${propertyName} must not be copied`);
  }

  const schemaProperties = schema.$defs.feature.properties.properties.properties;
  const settlementRules = version6LayerRules()['settlements.geojson'].properties;
  const expectedTypes = [
    ['wikidata', 'string'],
    ['capital', 'string'],
    ['admin_level', 'integer']
  ];
  for (const [propertyName, expectedType] of expectedTypes) {
    assert.equal(schemaProperties[propertyName].type, expectedType, propertyName);
    assert.equal(settlementRules[propertyName].type ?? 'string', expectedType, propertyName);
    assert.deepEqual(settlementRules[propertyName].allowedForKinds, ['settlement'], propertyName);
    assert.equal(settlementRules[propertyName].requiredForKinds, undefined, propertyName);
  }
});

test('version 6 preserves informal crossing subtypes only on junctions', () => {
  const fixture = readJSON('fixtures/informal-crossing-cases.json');
  const schema = readJSON('roads.schema.json');
  const informalCrossing = fixture.validCollection.features[0];

  assert.ok(validate(schema, fixture.validCollection), JSON.stringify(validate.errors));
  assert.equal(informalCrossing.properties.crossing, 'informal');
  assert.equal(informalCrossing.properties.junctionKind, 'crossing');

  for (const value of fixture.invalidValues) {
    const invalidCollection = structuredClone(fixture.validCollection);
    invalidCollection.features[0].properties.crossing = value;

    assert.equal(validate(schema, invalidCollection), false, `crossing value ${value} must be rejected`);
  }

  for (const value of fixture.invalidTypes) {
    const invalidCollection = structuredClone(fixture.validCollection);
    invalidCollection.features[0].properties.crossing = value;

    assert.equal(validate(schema, invalidCollection), false, `crossing type ${value} must be rejected`);
  }

  for (const kind of fixture.invalidKinds) {
    const wrongKindCrossing = sourceFeature('local:550e8400-e29b-41d4-a716-446655440032', lineGeometry, {
      kind,
      crossing: 'informal'
    });
    const invalidCollection = sourceCollection([wrongKindCrossing]);

    assert.equal(validate(schema, invalidCollection), false, `${kind} cannot own a crossing fact`);
  }

  const version6RoadRules = version6LayerRules()['roads.geojson'];
  assert.ok(version6RoadRules.properties.crossing.enum.includes('informal'));
  assert.deepEqual(version6RoadRules.properties.crossing.allowedForKinds, ['junction']);
  assert.equal(releasedLayerRules()['road-nodes.geojson'].properties.crossing.enum.includes('informal'), false);
  assert.equal(version5LayerRules()['roads.geojson'].properties.crossing.enum.includes('informal'), false);
});

test('version 6 stores turn restrictions without a duplicate junction geometry', () => {
  const firstRoadId = 'local:550e8400-e29b-41d4-a716-446655440001';
  const secondRoadId = 'local:550e8400-e29b-41d4-a716-446655440002';
  const junctionId = 'local:550e8400-e29b-41d4-a716-446655440005';
  const streetId = 'local:550e8400-e29b-41d4-a716-446655440006';
  const restriction = sourceFeature('local:550e8400-e29b-41d4-a716-446655440003', null, {
    kind: 'restriction',
    restriction: 'no_left_turn',
    from: firstRoadId,
    to: secondRoadId,
    viaNodes: [junctionId],
    viaWays: [firstRoadId]
  });
  const collection = sourceCollection([
    sourceFeature(firstRoadId, lineGeometry, {kind: 'residential', streetEntityId: streetId}),
    sourceFeature(secondRoadId, lineGeometry, {kind: 'residential', streetEntityId: streetId}),
    sourceFeature(streetId, null, {kind: 'street', name: 'Local street'}),
    sourceFeature(junctionId, pointGeometry, {kind: 'junction', level: 0, junctionKind: 'crossing'}),
    restriction
  ]);
  const schema = readJSON('roads.schema.json');

  assert.ok(validate(schema, collection), JSON.stringify(validate.errors));
  assert.equal(restriction.geometry, null);
  const wrongGeometryByRole = [
    [0, pointGeometry],
    [2, pointGeometry],
    [3, lineGeometry],
    [4, pointGeometry]
  ];
  for (const [featureIndex, wrongGeometry] of wrongGeometryByRole) {
    const invalidCollection = structuredClone(collection);
    invalidCollection.features[featureIndex].geometry = wrongGeometry;
    assert.equal(validate(schema, invalidCollection), false, `feature ${featureIndex} must keep its geometry role`);
  }
  const roadsRules = version6LayerRules()['roads.geojson'];
  assert.deepEqual(roadsRules.geometriesForKinds.restriction.none, ['None']);
  assert.deepEqual(roadsRules.geometriesForKinds.street.none, ['None']);
  assert.deepEqual(roadsRules.geometriesForKinds.junction.point, ['Point']);
  assert.deepEqual(roadsRules.geometriesForKinds.residential.line, ['LineString']);
  const roadLineKinds = roadsRules.properties.kind.enum.filter(kind => !['street', 'junction', 'restriction'].includes(kind));
  for (const propertyName of ['from', 'to', 'viaWays']) {
    assert.equal(roadsRules.properties[propertyName].reference, 'roads.geojson');
  }
  assert.deepEqual(roadsRules.properties.from.referenceKinds.line, roadLineKinds);
  assert.deepEqual(roadsRules.properties.to.referenceKinds.line, roadLineKinds);
  assert.deepEqual(roadsRules.properties.viaWays.referenceKinds.line, roadLineKinds);
  for (const propertyName of ['startNode', 'endNode', 'viaNodes']) {
    assert.ok(roadsRules.properties[propertyName].pattern, `${propertyName} keeps its typed ID grammar`);
    assert.equal(roadsRules.properties[propertyName].reference, undefined, `${propertyName} is a graph vertex key`);
    assert.equal(roadsRules.properties[propertyName].referenceKinds, undefined, `${propertyName} need not name a Feature`);
  }
  assert.equal(roadsRules.properties.entrance.maxLength, 64);
  assert.deepEqual(roadsRules.properties.entrance.allowedForKinds, ['junction']);
  assert.equal(roadsRules.properties.entrance.enum, undefined, 'preserve raw entrance values');
  assert.equal(roadsRules.properties.streetEntityId.requiredForKinds, undefined);
  assert.deepEqual(roadsRules.properties.streetEntityId.allowedForKinds, roadLineKinds);
  assert.deepEqual(roadsRules.properties.streetEntityId.referenceKinds.none, ['street']);
});

test('version 6 keeps road graph vertices implicit and sourced entrance facts on junctions', () => {
  const fixture = readJSON('fixtures/roads-graph-cases.json');
  const schema = readJSON('roads.schema.json');
  const implicitEndpoints = fixture.implicitEndpointCollection;
  const entranceJunction = fixture.entranceJunctionCollection;
  const roads = implicitEndpoints.features.filter(feature => feature.properties.kind === 'footway');
  const firstRoad = roads[0];
  const secondRoad = roads[1];
  const restriction = implicitEndpoints.features.find(feature => feature.properties.kind === 'restriction');
  const sharedVertexId = firstRoad.properties.endNode;
  const sharedVertexPosition = firstRoad.geometry.coordinates.at(-1);

  assert.ok(validate(schema, implicitEndpoints), JSON.stringify(validate.errors));
  assert.equal(secondRoad.properties.startNode, sharedVertexId);
  assert.deepEqual(secondRoad.geometry.coordinates[0], sharedVertexPosition);
  assert.ok(restriction.properties.viaNodes.includes(sharedVertexId));
  assert.equal(implicitEndpoints.features.some(feature => feature.properties.entityId === sharedVertexId), false);

  assert.ok(validate(schema, entranceJunction), JSON.stringify(validate.errors));
  const sourcedEntrance = entranceJunction.features[0];
  assert.deepEqual(sourcedEntrance.geometry.coordinates, [19.2690573, 42.4318549]);
  assert.equal(sourcedEntrance.properties.entityId, 'node/10963657727');
  assert.equal(sourcedEntrance.properties.entrance, 'yes');
  assert.equal(Object.hasOwn(sourcedEntrance.properties, 'buildingEntityId'), false);

  for (const kind of fixture.invalidEntranceOwnerKinds) {
    const invalidFeature = structuredClone(sourcedEntrance);
    invalidFeature.properties.kind = kind;
    if (kind === 'footway') invalidFeature.geometry = lineGeometry;
    if (kind === 'street') {
      invalidFeature.geometry = null;
      invalidFeature.properties.name = 'Unrelated street';
    }
    if (kind === 'restriction') {
      invalidFeature.geometry = null;
      invalidFeature.properties.restriction = 'no_left_turn';
      invalidFeature.properties.from = 'way/1180463529';
      invalidFeature.properties.to = 'way/1180463531';
    }
    const invalidCollection = {...entranceJunction, features: [invalidFeature]};

    assert.equal(validate(schema, invalidCollection), false, `${kind} cannot own an entrance fact`);
  }
});

test('version 6 has one marine kind and no standalone coastline object', () => {
  const surfaceSchema = readJSON('surface.schema.json');
  const surfaceKinds = surfaceSchema.$defs.feature.properties.properties.properties.kind.enum;
  const surfaceRules = version6LayerRules()['surface.geojson'];

  assert.ok(surfaceKinds.includes('sea'));
  assert.equal(surfaceKinds.includes('ocean'), false);
  assert.equal(surfaceKinds.includes('coastline'), false);
  assert.deepEqual(surfaceRules.geometriesForKinds.sea.area, ['Polygon', 'MultiPolygon']);
  assert.equal(surfaceRules.geometriesForKinds.coastline, undefined);

  const sea = sourceFeature('derived:ocean', polygonGeometry, {
    kind: 'sea',
    sourceMemberships: [{sourceEntityId: 'way/34', sourceEntityVersion: 1}]
  });
  const collection = sourceCollection([sea], {coverageExtent: [17.8, 41.3, 21, 44.1]});
  assert.ok(validate(surfaceSchema, collection), JSON.stringify(validate.errors));
  for (const kind of ['ocean', 'coastline']) {
    const legacyKind = structuredClone(collection);
    legacyKind.features[0].properties.kind = kind;
    assert.equal(validate(surfaceSchema, legacyKind), false, `${kind} is not a canonical surface kind`);
  }
});

test('version 6 aligns its manifest, editing rules and source schemas on the canonical 12 files', () => {
  const bundleSchema = readJSON('editor-bundle.schema.json');
  const version6 = bundleSchema.oneOf.find(branch => branch.properties.version.const === 6);
  const manifestFiles = version6.properties.layers.items.properties.filename.enum;
  const expectedFiles = [...canonicalSchemasByFile.keys()].sort();
  const version6Rules = version6LayerRules();

  assert.deepEqual([...manifestFiles].sort(), expectedFiles);
  assert.deepEqual(Object.keys(version6Rules).sort(), expectedFiles);
  for (const [filename, schemaFilename] of canonicalSchemasByFile) {
    const schema = readJSON(schemaFilename);
    assert.ok(schema.$id, `${filename} needs a published schema ID in ${schemaFilename}`);
  }
});

test('version 6 gives physical surface, administrative and green-area facts separate owners', () => {
  const layers = version6LayerRules();
  const surface = layers['surface.geojson'];
  const administrative = layers['administrative.geojson'];
  const greenAreas = layers['green-areas.geojson'];
  const physicalSurfaceKinds = [
    'land', 'sea', 'lake', 'river', 'reservoir', 'pond', 'basin', 'water', 'stream', 'canal', 'ditch', 'drain'
  ];
  const nonSurfaceKinds = [
    'country', 'municipality', 'context', 'ocean', 'coastline', 'park', 'garden', 'woods', 'meadow', 'grass', 'scrub',
    'sports', 'cemetery', 'playground', 'shade', 'protected-area'
  ];

  for (const kind of physicalSurfaceKinds) {
    assert.ok(surface.editableKinds.includes(kind), kind);
    assert.ok(surface.properties.kind.enum.includes(kind), kind);
  }
  for (const kind of nonSurfaceKinds) assert.equal(surface.properties.kind.enum.includes(kind), false, kind);
  assert.equal(surface.limitedKinds, undefined);
  for (const name of ['greenAreaEntityId', 'destination', 'labelLine', 'ISO3166-2', 'population']) {
    assert.equal(Object.hasOwn(surface.properties, name), false, name);
  }
  assert.deepEqual(surface.geometriesForKinds.land.area, ['Polygon', 'MultiPolygon']);
  assert.deepEqual(surface.geometriesForKinds.sea.area, ['Polygon', 'MultiPolygon']);
  assert.equal(surface.properties.riverEntityId.requiredForKinds, undefined);
  assert.equal(surface.properties.riverEntityId.reference, 'surface.geojson');
  assert.deepEqual(surface.properties.riverEntityId.referenceKinds.line, ['river', 'stream', 'canal']);

  assert.deepEqual(administrative.properties.kind.enum, ['country', 'municipality']);
  assert.deepEqual(Object.keys(administrative.limitedKinds).sort(), ['country', 'municipality']);
  assert.ok(greenAreas.properties.kind.enum.includes('shade'));
  assert.deepEqual(greenAreas.properties.greenAreaEntityId.requiredForKinds, ['shade']);
  assert.deepEqual(greenAreas.properties.greenAreaEntityId.allowedForKinds, ['shade']);
  assert.equal(greenAreas.properties.greenAreaEntityId.reference, 'green-areas.geojson');
  assert.deepEqual(greenAreas.properties.greenAreaEntityId.referenceKinds.area, [
    'park', 'garden', 'woods', 'meadow', 'grass', 'scrub', 'sports', 'cemetery', 'playground', 'protected-area'
  ]);
  for (const name of ['category', 'visibilityLevel', 'addr:streetEntityId', 'addr:housenumber']) {
    assert.equal(Object.hasOwn(greenAreas.properties, name), false, name);
  }
  for (const roleName of ['amenity', 'shop', 'tourism', 'historic', 'craft', 'office', 'healthcare', 'man_made', 'leisure']) {
    assert.ok(greenAreas.properties[roleName].allowedForKinds.includes('grass'), roleName);
    assert.equal(Object.hasOwn(greenAreas.properties, 'poiKind'), false);
  }
  assert.deepEqual(greenAreas.properties.iconPoint, {
    type: 'position',
    allowedForKinds: ['park', 'garden', 'woods', 'meadow', 'grass', 'scrub', 'sports', 'cemetery', 'playground', 'protected-area']
  });
  assert.deepEqual(greenAreas.properties.labelLine, {
    type: 'positions',
    allowedForKinds: [
      'park', 'garden', 'woods', 'meadow', 'grass', 'scrub', 'sports', 'cemetery', 'playground', 'protected-area'
    ]
  });
  assert.deepEqual(greenAreas.geometriesForKinds.shade.area, ['MultiPolygon']);
});

test('version 6 source schemas accept lineage-bearing records and reject aliases and caches', () => {
  const areaFeature = sourceFeature('way/20', polygonGeometry, {
    kind: 'park',
    labelLine: [[19.2, 42.4], [19.3, 42.5]]
  });
  const protectedAreaFeature = sourceFeature('way/22', polygonGeometry, {
    kind: 'protected-area',
    name: 'Test Reserve',
    osmTag: 'leisure=nature_reserve',
    labelLine: [[19.21, 42.41], [19.23, 42.41]]
  });
  const shadeFeature = sourceFeature('way/21', multiPolygonGeometry, {
    kind: 'shade',
    greenAreaEntityId: 'way/20'
  });
  const surfaceCollection = sourceCollection([
    sourceFeature('derived:land', landGeometry, {
      kind: 'land',
      sourceMemberships: [{sourceEntityId: 'relation/33', sourceEntityVersion: 1}]
    }),
    sourceFeature('derived:ocean', oceanGeometry, {
      kind: 'sea',
      sourceMemberships: [{sourceEntityId: 'way/34', sourceEntityVersion: 1}]
    }),
    sourceFeature('way/22', polygonGeometry, {
      kind: 'lake',
      name: 'Lake',
      amenity: 'drinking_water'
    }),
    sourceFeature('way/23', lineGeometry, {kind: 'river'})
  ], {coverageExtent: [17.8, 41.3, 21, 44.1]});
  const collections = new Map([
    ['administrative.schema.json', sourceCollection([
      sourceFeature('ne:AL', polygonGeometry, {
        kind: 'country',
        name: 'Albania',
        'ISO3166-2': 'AL',
        labelPoint: [19.25, 42.44]
      })
    ])],
    ['surface.schema.json', surfaceCollection],
    ['green-areas.schema.json', sourceCollection([areaFeature, shadeFeature, protectedAreaFeature])],
    ['settlements.schema.json', sourceCollection([
      sourceFeature('node/23', pointGeometry, {
        kind: 'settlement',
        name: 'Town',
        place: 'village',
        population: 200,
        source: 'survey'
      })
    ])],
    ['buildings-v2.schema.json', sourceCollection([
      sourceFeature('way/24', polygonGeometry, {
        kind: 'building',
        building: 'house',
        name: 'House',
        labelPoint: [19.25, 42.44],
        tourism: 'hotel'
      })
    ])],
    ['roads.schema.json', sourceCollection([
      sourceFeature('way/25', lineGeometry, {kind: 'residential', streetEntityId: 'way/250'})
    ])],
    ['relief-v2.schema.json', sourceCollection([
      sourceFeature('node/26', pointGeometry, {
        kind: 'summit',
        name: 'Mountain',
        ele: 1234,
        tourism: 'viewpoint'
      })
    ])],
    ['canyon-rims.schema.json', sourceCollection(
      ['osm-cliff', 'dem-canyon-bank', 'editor-drawn'].map((method, index) =>
        sourceFeature(`way/${27 + index}`, lineGeometry, {kind: 'canyon-rim', method})
      )
    )],
    ['bridges.schema.json', sourceCollection([
      sourceFeature('way/30', polygonGeometry, {kind: 'bridge', method: 'traced'})
    ])],
    ['railways.schema.json', sourceCollection([
      sourceFeature('way/31', lineGeometry, {
        kind: 'rail', name: 'Railway', gauge: '1435', ref: 'R-1',
        bridge: 'viaduct', tunnel: 'no', layer: '1'
      })
    ])],
    ['places-v2.schema.json', sourceCollection([
      sourceFeature('node/32', pointGeometry, {kind: 'place', name: 'Cafe', amenity: 'cafe'})
    ])]
  ]);
  const geoJSONSchemaFiles = [...canonicalSchemasByFile.values()]
    .filter(filename => filename !== 'transit-routes-v2.schema.json')
    .sort();

  assert.deepEqual([...collections.keys()].sort(), geoJSONSchemaFiles);
  for (const [filename, collection] of collections) {
    const schema = readJSON(filename);
    assert.ok(validate(schema, collection), `${filename}: ${JSON.stringify(validate.errors)}`);

    const withAlias = structuredClone(collection);
    withAlias.features[0].properties.osm_id = 'way/999';
    assert.equal(validate(schema, withAlias), false, `${filename} must reject the osm_id alias`);
  }

  const malformedProtectedAreaLine = structuredClone(collections.get('green-areas.schema.json'));
  malformedProtectedAreaLine.features[2].properties.labelLine = [[19.21, 42.41]];
  assert.equal(validate(readJSON('green-areas.schema.json'), malformedProtectedAreaLine), false);

  const reliefProperties = readJSON('relief-v2.schema.json').$defs.feature.properties.properties.properties;
  const railwayProperties = readJSON('railways.schema.json').$defs.feature.properties.properties.properties;
  const roadProperties = readJSON('roads.schema.json').$defs.feature.properties.properties.properties;
  assert.equal(Object.hasOwn(reliefProperties, 'natural'), false);
  assert.equal(Object.hasOwn(railwayProperties, 'osmTag'), false);
  for (const propertyName of ['name', 'gauge', 'ref']) {
    assert.ok(Object.hasOwn(railwayProperties, propertyName), `railways must retain ${propertyName}`);
  }
  for (const propertyName of ['bridge', 'tunnel', 'layer']) {
    assert.deepEqual(railwayProperties[propertyName], roadProperties[propertyName]);
  }

  const countryWithoutMunicipalityCode = structuredClone(collections.get('administrative.schema.json'));
  delete countryWithoutMunicipalityCode.features[0].properties['ISO3166-2'];
  assert.ok(validate(readJSON('administrative.schema.json'), countryWithoutMunicipalityCode));
  const countryWithMunicipalityCode = structuredClone(collections.get('administrative.schema.json'));
  countryWithMunicipalityCode.features[0].properties['ISO3166-2'] = 'ME-12';
  assert.equal(validate(readJSON('administrative.schema.json'), countryWithMunicipalityCode), false);

  const surfaceSchema = readJSON('surface.schema.json');
  const surfaceWithFeatureId = structuredClone(surfaceCollection);
  surfaceWithFeatureId.features[0].id = 'way/22';
  assert.equal(validate(surfaceSchema, surfaceWithFeatureId), false, 'feature identity belongs in properties.entityId');
  const surfaceWithCache = {...surfaceCollection, cachedAreaSquareMetres: 5};
  assert.equal(validate(surfaceSchema, surfaceWithCache), false, 'surface rejects uncontracted collection fields');

  const buildingsWithWrappedLabel = structuredClone(collections.get('buildings-v2.schema.json'));
  buildingsWithWrappedLabel.features[0].properties.labelPoint = {type: 'Point', coordinates: [19.25, 42.44]};
  assert.equal(validate(readJSON('buildings-v2.schema.json'), buildingsWithWrappedLabel), false);
  const greenAreasWithWrappedLabel = structuredClone(collections.get('green-areas.schema.json'));
  greenAreasWithWrappedLabel.features[0].properties.labelLine = {
    type: 'MultiLineString',
    coordinates: [[[19.2, 42.4], [19.3, 42.5]]]
  };
  assert.equal(validate(readJSON('green-areas.schema.json'), greenAreasWithWrappedLabel), false);
  const shadeWithPolygonGeometry = structuredClone(collections.get('green-areas.schema.json'));
  shadeWithPolygonGeometry.features[1].geometry = polygonGeometry;
  assert.equal(validate(readJSON('green-areas.schema.json'), shadeWithPolygonGeometry), false);
  const landWithLineGeometry = structuredClone(surfaceCollection);
  landWithLineGeometry.features[0].geometry = lineGeometry;
  assert.equal(validate(surfaceSchema, landWithLineGeometry), false);
});

test('version 6 preserves direct owner roles and address point geometry', () => {
  const cases = readJSON('fixtures/v6-role-geometry-cases.json');
  const geometries = {
    Point: pointGeometry,
    LineString: lineGeometry,
    Polygon: polygonGeometry,
    MultiPolygon: multiPolygonGeometry
  };
  const roleNames = Object.keys(readJSON('poi-roles.schema.json').$defs.roleFacts.properties);
  assert.deepEqual(roleNames, ['amenity', 'shop', 'tourism', 'historic', 'craft', 'office', 'healthcare', 'man_made', 'leisure']);

  for (const {name, schema: schemaFilename, entityId, geometry, lineage, properties} of cases.valid) {
    const schema = readJSON(schemaFilename);
    const feature = sourceFeature(entityId, geometries[geometry], properties);
    if (lineage) Object.assign(feature.properties, lineage);
    const collectionProperties = schemaFilename === 'surface.schema.json'
      ? {coverageExtent: [17.8, 41.3, 21, 44.1]}
      : {};
    const collection = sourceCollection([feature], collectionProperties);

    assert.ok(validate(schema, collection), `${name}: ${JSON.stringify(validate.errors)}`);
    assert.equal(Object.hasOwn(properties, 'iconPoint'), false, `${name} must not require a fabricated position`);
  }

  for (const {name, schema: schemaFilename, entityId, geometry, lineage, properties} of cases.invalid) {
    const schema = readJSON(schemaFilename);
    const feature = sourceFeature(entityId, geometries[geometry], properties);
    if (lineage) Object.assign(feature.properties, lineage);
    const collectionProperties = schemaFilename === 'surface.schema.json'
      ? {coverageExtent: [17.8, 41.3, 21, 44.1]}
      : {};

    assert.equal(validate(schema, sourceCollection([feature], collectionProperties)), false, name);
  }

  const pivaCase = cases.valid.find(({entityId}) => entityId === 'relation/11538700');
  assert.ok(pivaCase);
  const pivaProperties = {...pivaCase.properties, ...pivaCase.lineage};
  const pivaFeature = sourceFeature(pivaCase.entityId, geometries[pivaCase.geometry], pivaProperties);
  const pivaCollection = sourceCollection([pivaFeature], {coverageExtent: [17.8, 41.3, 21, 44.1]});
  const invalidIdentifierValues = [
    {name: 'waterbody Wikidata remains a string', property: 'wikidata', value: 123},
    {name: 'waterbody Wikipedia remains a string', property: 'wikipedia', value: 123},
    {name: 'waterbody Wikidata keeps its maximum length', property: 'wikidata', value: 'a'.repeat(65)},
    {name: 'waterbody Wikipedia keeps its maximum length', property: 'wikipedia', value: 'a'.repeat(129)}
  ];
  for (const {name, property, value} of invalidIdentifierValues) {
    const invalidCollection = structuredClone(pivaCollection);
    invalidCollection.features[0].properties[property] = value;

    assert.equal(validate(readJSON('surface.schema.json'), invalidCollection), false, name);
  }

  const version6Rules = version6LayerRules();
  const surfaceRoleOwnerKinds = ['lake', 'pond', 'basin', 'reservoir', 'water'];
  const roleOwnerKinds = {
    'surface.geojson': surfaceRoleOwnerKinds,
    'green-areas.geojson': version6Rules['green-areas.geojson'].properties.iconPoint.allowedForKinds,
    'buildings.geojson': ['building'],
    'relief.geojson': ['summit'],
    'places.geojson': ['place']
  };
  for (const [filename, allowedKinds] of Object.entries(roleOwnerKinds)) {
    for (const roleName of roleNames) {
      const roleRule = version6Rules[filename].properties[roleName];
      assert.deepEqual(roleRule.allowedForKinds, allowedKinds, `${filename}.${roleName}`);
      assert.equal(roleRule.maxLength, 64, `${filename}.${roleName}`);
      assert.equal(roleRule.type, undefined, `${filename}.${roleName} uses the existing text property shape`);
    }
    assert.equal(Object.hasOwn(version6Rules[filename].properties, 'poiKind'), false, filename);
  }
  assert.equal(Object.hasOwn(version6Rules['green-areas.geojson'].properties, 'highway'), false);
  assert.deepEqual(version6Rules['places.geojson'].properties.highway, {
    enum: ['bus_stop'],
    allowedForKinds: ['place']
  });
  const waterbodyKinds = [
    'lake', 'river', 'reservoir', 'pond', 'basin', 'water', 'stream', 'canal', 'ditch', 'drain'
  ];
  for (const [propertyName, maxLength] of [['wikidata', 64], ['wikipedia', 128]]) {
    const identifierRule = version6Rules['surface.geojson'].properties[propertyName];
    assert.deepEqual(identifierRule.allowedForKinds, waterbodyKinds, propertyName);
    assert.equal(identifierRule.maxLength, maxLength, propertyName);
  }
  for (const propertyName of ['phone', 'website', 'email', 'opening_hours', 'wheelchair', 'level', 'cuisine']) {
    assert.deepEqual(version6Rules['surface.geojson'].properties[propertyName].allowedForKinds, ['lake'], propertyName);
  }
  assert.deepEqual(version6Rules['surface.geojson'].properties.iconPoint.allowedForKinds, ['lake']);
  assert.deepEqual(version6Rules['places.geojson'].requiredAny, [...roleNames, 'highway']);
  assert.deepEqual(version6Rules['places.geojson'].properties.kind.enum, ['place']);
  for (const propertyName of ['category', 'priority', 'visibilityLevel', 'visibilityOverride']) {
    assert.equal(Object.hasOwn(version6Rules['places.geojson'].properties, propertyName), false, propertyName);
  }
  const buildingRules = version6Rules['buildings.geojson'];
  assert.equal(Object.hasOwn(buildingRules.properties, 'addr:street'), false);
  assert.deepEqual(buildingRules.geometriesForKinds, {
    building: {area: ['Polygon']},
    entrance: {point: ['Point']},
    address: {point: ['Point']}
  });
  assert.deepEqual(buildingRules.properties.kind.enum, ['building', 'entrance', 'address']);
  assert.deepEqual(buildingRules.properties['addr:housenumber'].requiredForKinds, ['address']);
  assert.deepEqual(buildingRules.properties['addr:housenumber'].allowedForKinds, ['building', 'entrance', 'address']);
  assert.deepEqual(buildingRules.properties.buildingEntityId.requiredForKinds, ['entrance']);
  assert.deepEqual(buildingRules.properties.buildingEntityId.allowedForKinds, ['entrance', 'address']);
  assert.deepEqual(buildingRules.properties.buildingEntityId.referenceKinds, {area: ['building']});
  assert.deepEqual(buildingRules.properties['addr:streetEntityId'].allowedForKinds, ['building', 'entrance', 'address']);
  assert.deepEqual(buildingRules.properties['addr:streetEntityId'].referenceKinds, {none: ['street']});
  for (const propertyName of ['addr:city', 'addr:postcode', 'addr:flats', 'addr:floor']) {
    assert.ok(buildingRules.properties[propertyName].allowedForKinds.includes('address'), propertyName);
  }
  const addressFields = new Set([
    'addr:housenumber',
    'addr:city',
    'addr:postcode',
    'addr:flats',
    'addr:floor',
    'addr:streetEntityId',
    'buildingEntityId'
  ]);
  for (const [propertyName, propertyRule] of Object.entries(buildingRules.properties)) {
    if (propertyName === 'kind' || addressFields.has(propertyName)) continue;

    assert.ok(Array.isArray(propertyRule.allowedForKinds), `${propertyName} must be excluded from address owners`);
    assert.equal(propertyRule.allowedForKinds.includes('address'), false, propertyName);
  }
  assert.deepEqual(version6Rules['relief.geojson'].geometriesForKinds, {
    contour: {line: ['LineString']},
    summit: {point: ['Point']}
  });
  for (const filename of ['surface.geojson', 'buildings.geojson', 'relief.geojson']) {
    assert.equal(version6Rules[filename].properties.iconPoint.requiredWithAnyForKinds, undefined, filename);
  }
});

test('version 6 editing rules retire duplicate classifications without changing released rules', () => {
  const editorRules = readJSON('editor-layers.json');
  const version6Layers = editorRules.bundleRules['6'].layers;
  const releasedRuleSets = [
    {layers: editorRules.layers, summitFilename: 'summits.geojson'},
    {layers: editorRules.bundleRules['5'].layers, summitFilename: 'relief.geojson'}
  ];

  assert.equal(Object.hasOwn(version6Layers['relief.geojson'].properties, 'natural'), false);
  assert.equal(Object.hasOwn(version6Layers['railways.geojson'].properties, 'osmTag'), false);
  assert.deepEqual(editorRules.layers['buildings.geojson'].properties.kind.enum, ['building']);
  assert.deepEqual(editorRules.bundleRules['5'].layers['buildings.geojson'].properties.kind.enum, ['building', 'entrance']);
  for (const propertyName of ['name', 'gauge', 'ref']) {
    assert.ok(Object.hasOwn(version6Layers['railways.geojson'].properties, propertyName), propertyName);
  }
  for (const {layers, summitFilename} of releasedRuleSets) {
    assert.ok(Object.hasOwn(layers[summitFilename].properties, 'natural'), summitFilename);
    assert.ok(Object.hasOwn(layers['railways.geojson'].properties, 'osmTag'), 'railways.geojson');
  }
});

test('version 6 stores street names once and links roads when a street is known', () => {
  const schema = readJSON('roads.schema.json');
  const streetId = 'way/200';
  const roadId = 'way/201';
  const validCollection = sourceCollection([
    sourceFeature(streetId, null, {kind: 'street', name: 'Main Street', 'name:en': 'Main Street'}),
    sourceFeature(roadId, lineGeometry, {kind: 'residential', streetEntityId: streetId, ref: 'R-2'})
  ]);

  assert.ok(validate(schema, validCollection), JSON.stringify(validate.errors));

  const roadWithCopiedName = structuredClone(validCollection);
  roadWithCopiedName.features[1].properties.name = 'Main Street';
  assert.equal(validate(schema, roadWithCopiedName), false, 'road line cannot duplicate a street name');

  const roadWithCopiedEnglishName = structuredClone(validCollection);
  roadWithCopiedEnglishName.features[1].properties['name:en'] = 'Main Street';
  assert.equal(validate(schema, roadWithCopiedEnglishName), false, 'road line cannot duplicate a localized street name');

  const unnamedRoad = sourceFeature('way/202', lineGeometry, {kind: 'path'});
  const unnamedRoadCollection = sourceCollection([unnamedRoad]);
  assert.ok(validate(schema, unnamedRoadCollection), 'an unnamed road without a known street object needs no link');

  const streetWithRoadLink = structuredClone(validCollection);
  streetWithRoadLink.features[0].properties.streetEntityId = roadId;
  assert.equal(validate(schema, streetWithRoadLink), false, 'a street owner cannot carry a road-to-street link');
});

test('optional entity ID fields use the shared lineage namespace definition', () => {
  const lineageSchema = readJSON('entity-lineage.schema.json');
  for (const entityId of canonicalEntityIds) {
    assert.ok(validate(lineageSchema, entityLineageProperties(entityId)), entityId);
  }

  const optionalIdFields = [
    ['surface.schema.json', ['riverEntityId', 'addr:streetEntityId']],
    ['green-areas.schema.json', ['greenAreaEntityId']],
    ['settlements.schema.json', ['settlementEntityId']],
    ['roads.schema.json', ['streetEntityId', 'from', 'to', 'startNode', 'endNode']],
    ['canyon-rims.schema.json', ['riverEntityId']],
    ['buildings-v2.schema.json', ['addr:streetEntityId', 'buildingEntityId']],
    ['places-v2.schema.json', ['buildingEntityId', 'addr:streetEntityId']],
    ['relief-v2.schema.json', ['addr:streetEntityId']]
  ];
  for (const [filename, names] of optionalIdFields) {
    const schema = readJSON(filename);
    const properties = schema.$defs.feature.properties.properties.properties;
    for (const name of names) {
      assert.deepEqual(properties[name], {$ref: entityIdSchemaReference}, `${filename}.${name}`);
    }
  }
  const roadProperties = readJSON('roads.schema.json').$defs.feature.properties.properties.properties;
  for (const name of ['viaNodes', 'viaWays']) {
    assert.deepEqual(roadProperties[name].items, {$ref: entityIdSchemaReference}, `roads.geojson.${name}`);
  }
  assert.deepEqual(readJSON('bridges.schema.json').$defs.feature.properties.properties.properties.sourceRoadIds.items, {
    $ref: entityIdSchemaReference
  });
  assert.equal(readJSON('transit-routes-v2.schema.json').$defs.stopReference.$ref, entityIdSchemaReference);

  const version6Rules = version6LayerRules();
  const ruleIdFields = [
    ['surface.geojson', ['riverEntityId', 'addr:streetEntityId']],
    ['green-areas.geojson', ['greenAreaEntityId']],
    ['settlements.geojson', ['settlementEntityId']],
    ['roads.geojson', ['streetEntityId', 'from', 'to', 'startNode', 'endNode']],
    ['canyon-rims.geojson', ['riverEntityId']],
    ['buildings.geojson', ['addr:streetEntityId', 'buildingEntityId']],
    ['places.geojson', ['buildingEntityId', 'addr:streetEntityId']],
    ['relief.geojson', ['addr:streetEntityId']]
  ];
  for (const [filename, names] of ruleIdFields) {
    for (const name of names) {
      const propertyRule = version6Rules[filename].properties[name];
      assert.ok(propertyRule?.pattern, `${filename}.${name} needs an entity ID pattern`);
      const entityIdPattern = new RegExp(propertyRule.pattern);
      for (const entityId of canonicalEntityIds) {
        assert.equal(entityIdPattern.test(entityId), true, `${filename}.${name} must allow ${entityId}`);
      }
    }
  }
  const roadRules = version6Rules['roads.geojson'].properties;
  const viaNodePattern = new RegExp(roadRules.viaNodes.pattern);
  const viaWayPattern = new RegExp(roadRules.viaWays.pattern);
  const bridgeRoadIdPattern = new RegExp(version6Rules['bridges.geojson'].properties.sourceRoadIds.pattern);
  for (const entityId of canonicalEntityIds) {
    assert.equal(viaNodePattern.test(entityId), true, `roads.geojson.viaNodes must allow ${entityId}`);
    assert.equal(viaWayPattern.test(entityId), true, `roads.geojson.viaWays must allow ${entityId}`);
    assert.equal(bridgeRoadIdPattern.test(entityId), true, `bridges.geojson.sourceRoadIds must allow ${entityId}`);
  }

  const streetReferenceFields = [
    ['surface.geojson', 'addr:streetEntityId'],
    ['roads.geojson', 'streetEntityId'],
    ['buildings.geojson', 'addr:streetEntityId'],
    ['places.geojson', 'addr:streetEntityId'],
    ['relief.geojson', 'addr:streetEntityId']
  ];
  for (const [filename, name] of streetReferenceFields) {
    const propertyRule = version6Rules[filename].properties[name];
    assert.equal(propertyRule.reference, 'roads.geojson', `${filename}.${name}`);
    assert.deepEqual(propertyRule.referenceKinds, {none: ['street']}, `${filename}.${name}`);
  }
  assert.equal(version6Rules['places.geojson'].properties.buildingEntityId.reference, 'buildings.geojson');
  assert.deepEqual(version6Rules['places.geojson'].properties.buildingEntityId.referenceKinds, {area: ['building']});
  assert.equal(version6Rules['settlements.geojson'].properties.settlementEntityId.reference, 'settlements.geojson');
  assert.deepEqual(version6Rules['settlements.geojson'].properties.settlementEntityId.referenceKinds, {point: ['settlement']});
});

test('version 6 editing rules and source schemas agree on positional property shapes', () => {
  const rules = version6LayerRules();
  assert.equal(rules['surface.geojson'].properties.labelPoint.type, 'position');
  assert.equal(rules['surface.geojson'].properties.iconPoint.type, 'position');
  assert.equal(rules['green-areas.geojson'].properties.labelLine.type, 'positions');
  assert.equal(rules['buildings.geojson'].properties.labelPoint.type, 'position');
  assert.equal(rules['buildings.geojson'].properties.iconPoint.type, 'position');
  assert.equal(rules['relief.geojson'].properties.iconPoint.type, 'position');

  for (const filename of ['administrative.schema.json', 'surface.schema.json', 'buildings-v2.schema.json']) {
    const schema = readJSON(filename);
    const featureProperties = schema.$defs.feature.properties.properties.properties;
    assert.deepEqual(featureProperties.labelPoint, {$ref: '#/$defs/position'}, filename);
  }
  for (const filename of ['surface.schema.json', 'buildings-v2.schema.json', 'relief-v2.schema.json']) {
    const schema = readJSON(filename);
    const featureProperties = schema.$defs.feature.properties.properties.properties;
    assert.deepEqual(featureProperties.iconPoint, {$ref: '#/$defs/position'}, filename);
  }
  const greenSchema = readJSON('green-areas.schema.json');
  assert.deepEqual(
    greenSchema.$defs.feature.properties.properties.properties.labelLine,
    {$ref: '#/$defs/positions'}
  );
});

test('version 6 canyon rims accept every source method without a river or bank', () => {
  const schema = readJSON('canyon-rims.schema.json');
  const properties = schema.$defs.feature.properties.properties;
  const methods = ['osm-cliff', 'dem-canyon-bank', 'editor-drawn'];
  const collection = sourceCollection(methods.map((method, index) =>
    sourceFeature(`way/${40 + index}`, lineGeometry, {kind: 'canyon-rim', method})
  ));

  assert.deepEqual(properties.properties.method.enum, methods);
  assert.equal(properties.required.includes('riverEntityId'), false);
  assert.equal(properties.required.includes('bank'), false);
  assert.ok(validate(schema, collection), JSON.stringify(validate.errors));
});

test('cuisine source contract preserves long strings on all five owners', () => {
  const genuineCuisine = 'coffee_shop;pizza;regional;sandwich;burger;italian;chicken;french;cake;juice;pasta;crepe;bakery;breakfast;italian_pizza;local;salad';
  const invalidCuisineValues = [
    {type: 'number', value: 123},
    {type: 'boolean', value: true},
    {type: 'null', value: null},
    {type: 'array', value: []},
    {type: 'object', value: {}}
  ];
  const sourceOwners = [
    {
      name: 'independent place',
      schemaFilename: 'places-v2.schema.json',
      layerFilename: 'places.geojson',
      entityId: 'node/11016474949',
      geometry: pointGeometry,
      properties: {kind: 'place', name: 'La Parisienne', amenity: 'restaurant'},
      collectionProperties: {},
      expectedEditorCuisine: {},
      wrongOwner: {
        geometry: pointGeometry,
        properties: {kind: 'building', name: 'Not a place', amenity: 'restaurant'}
      }
    },
    {
      name: 'hosted building business',
      schemaFilename: 'buildings-v2.schema.json',
      layerFilename: 'buildings.geojson',
      entityId: 'way/702',
      geometry: polygonGeometry,
      properties: {kind: 'building', building: 'yes', name: 'Building with restaurant', iconPoint: [19.25, 42.44]},
      collectionProperties: {},
      expectedEditorCuisine: {allowedForKinds: ['building']},
      wrongOwner: {
        geometry: pointGeometry,
        properties: {kind: 'entrance', entrance: 'yes', buildingEntityId: 'way/702'}
      }
    },
    {
      name: 'lake',
      schemaFilename: 'surface.schema.json',
      layerFilename: 'surface.geojson',
      entityId: 'way/23',
      geometry: polygonGeometry,
      properties: {kind: 'lake', name: 'Lake'},
      collectionProperties: {coverageExtent: [17.8, 41.3, 21, 44.1]},
      expectedEditorCuisine: {allowedForKinds: ['lake']},
      wrongOwner: {geometry: polygonGeometry, properties: {kind: 'land', name: 'Land'}}
    },
    {
      name: 'green-area POI',
      schemaFilename: 'green-areas.schema.json',
      layerFilename: 'green-areas.geojson',
      entityId: 'way/24',
      geometry: polygonGeometry,
      properties: {kind: 'grass', name: 'Park'},
      collectionProperties: {},
      expectedEditorCuisine: {
        allowedForKinds: ['park', 'garden', 'woods', 'meadow', 'grass', 'scrub', 'sports', 'cemetery', 'playground', 'protected-area']
      },
      wrongOwner: {
        geometry: multiPolygonGeometry,
        properties: {kind: 'shade', greenAreaEntityId: 'way/25'}
      }
    },
    {
      name: 'summit',
      schemaFilename: 'relief-v2.schema.json',
      layerFilename: 'relief.geojson',
      entityId: 'node/26',
      geometry: pointGeometry,
      properties: {kind: 'summit'},
      collectionProperties: {},
      expectedEditorCuisine: {allowedForKinds: ['summit']},
      wrongOwner: {geometry: lineGeometry, properties: {kind: 'contour', elevation: 100}}
    }
  ];
  const version6Rules = version6LayerRules();

  assert.equal(genuineCuisine.length, 131, 'the source value must exceed 128 characters');
  for (const owner of sourceOwners) {
    const schema = readJSON(owner.schemaFilename);
    const cuisineSchema = schema.$defs.feature.properties.properties.properties.cuisine;
    const cuisineRule = version6Rules[owner.layerFilename].properties.cuisine;
    const cuisineFeature = sourceFeature(owner.entityId, owner.geometry, {
      ...owner.properties,
      cuisine: genuineCuisine
    });
    const cuisineCollection = sourceCollection([cuisineFeature], owner.collectionProperties);

    assert.ok(validate(schema, cuisineCollection), `${owner.name}: ${JSON.stringify(validate.errors)}`);
    assert.deepEqual(cuisineSchema, {type: 'string'}, `${owner.name} schema keeps string typing without a length cap`);
    assert.deepEqual(cuisineRule, owner.expectedEditorCuisine, `${owner.name} v6 editor rule preserves owner restrictions`);

    for (const invalidCuisine of invalidCuisineValues) {
      const invalidFeature = sourceFeature(owner.entityId, owner.geometry, {
        ...owner.properties,
        cuisine: invalidCuisine.value
      });
      const invalidCollection = sourceCollection([invalidFeature], owner.collectionProperties);

      assert.equal(
        validate(schema, invalidCollection),
        false,
        `${owner.name} must reject ${invalidCuisine.type} cuisine`
      );
    }

    const wrongOwnerFeature = sourceFeature(owner.entityId, owner.wrongOwner.geometry, {
      ...owner.wrongOwner.properties,
      cuisine: genuineCuisine
    });
    const wrongOwnerCollection = sourceCollection([wrongOwnerFeature], owner.collectionProperties);
    assert.equal(validate(schema, wrongOwnerCollection), false, `${owner.name} schema must retain its cuisine owner-kind restriction`);
  }

  const publishedPlacesSchema = readJSON('places.schema.json');
  const publishedCuisine = publishedPlacesSchema.properties.properties.properties.cuisine;
  assert.deepEqual(publishedCuisine, {type: 'string'},
    'published places.schema.json must remain unchanged with no maxLength on cuisine');
});
