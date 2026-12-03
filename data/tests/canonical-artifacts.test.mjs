import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CANONICAL_TILE_LAYER_IDS,
  compileCanonicalTileLayers,
  projectCanonicalTileLayers
} from '../tools/canonical-tile-layers.mjs';
import {compileCanonicalAppData} from '../tools/canonical-app-data.mjs';
import {canonicalDocuments} from './fixtures/canonical-documents.mjs';

test('canonical tile compilation keeps owner layers and only stored placements', () => {
  const documents = canonicalDocuments();
  const originalDocuments = structuredClone(documents);
  const layers = projectCanonicalTileLayers(documents);

  assert.deepEqual([...layers.keys()], [
    ...CANONICAL_TILE_LAYER_IDS,
    'label_points',
    'label_lines',
    'icon_points'
  ]);
  for (const layerId of CANONICAL_TILE_LAYER_IDS) {
    assert.ok(layers.get(layerId).features.length > 0, `${layerId} has projected owner geometry`);
  }

  const physicalLand = layers.get('surface').features.find(
    ({properties}) => properties.entityId === 'way/3001'
  );
  assert.deepEqual(physicalLand.geometry.coordinates, [[
    [20.4, 43.6], [20.5, 43.6], [20.5, 43.7], [20.4, 43.7], [20.4, 43.6]
  ]]);

  const playgroundFeatures = layers.get('green_areas').features.filter(
    ({properties}) => properties.entityId === 'way/1001'
  );
  assert.equal(playgroundFeatures.length, 2, 'stored geometry parts remain distinct in tiles');
  assert.equal(playgroundFeatures[0].properties.amenity, 'fuel');
  assert.equal(playgroundFeatures[0].properties.shop, 'convenience');
  assert.equal(Object.hasOwn(playgroundFeatures[0].properties, 'poiKind'), false);

  const areaCafe = layers.get('places').features.find(
    ({properties}) => properties.entityId === 'way/11002'
  );
  assert.equal(areaCafe.geometry.type, 'Polygon', 'an independent area POI keeps its source geometry');
  assert.equal(layers.get('label_points').features.some(
    ({properties}) => properties.entityId === 'way/11002'
  ), false, 'a source polygon does not gain a representative label point');

  const roadFeatures = layers.get('roads').features;
  const namedRoad = roadFeatures.find(({properties}) => properties.entityId === 'way/6001');
  const unnamedRoad = roadFeatures.find(({properties}) => properties.entityId === 'way/6002');
  assert.equal(roadFeatures.length, 2, 'null street and restriction records have no display geometry');
  assert.equal(namedRoad.properties.name, 'Cetinjska', 'road text comes from the linked street ID');
  assert.equal(namedRoad.properties['name:en'], 'Cetinje Street');
  assert.equal(unnamedRoad.properties.name, undefined, 'names are not copied from unmatched records');
  assert.equal(namedRoad.properties.pathClass, 'city', 'stored road class is preserved');
  assert.equal(unnamedRoad.properties.pathClass, 'trail', 'an unlinked path remains valid and unnamed');

  const labelPoints = layers.get('label_points').features;
  assert.deepEqual(labelPoints.map(({properties}) => properties.entityId), [
    'ne:ME',
    'way/2001',
    'way/5002'
  ]);
  assert.deepEqual(labelPoints.find(({properties}) => properties.entityId === 'way/5002').geometry, {
    type: 'Point',
    coordinates: [19.12, 42.02]
  });
  assert.deepEqual(layers.get('label_lines').features[0].geometry, {
    type: 'LineString',
    coordinates: [[19.51, 42.31], [19.59, 42.39]]
  });
  assert.deepEqual(layers.get('icon_points').features.map(({properties}) => properties.entityId), ['way/5002']);
  assert.equal(
    layers.get('icon_points').features[0].geometry.coordinates[0],
    19.13,
    'an icon uses the stored owner placement'
  );
  assert.equal(layers.get('icon_points').features[0].properties.amenity, 'cafe');
  assert.equal(labelPoints.some(({properties}) => properties.entityId === 'way/5001'), false);
  assert.equal(layers.get('icon_points').features.some(
    ({properties}) => ['way/5001', 'way/1001', 'way/3002', 'node/7001'].includes(properties.entityId)
  ), false, 'missing owner placements do not become inferred points');

  const documentsWithoutPlacements = canonicalDocuments();
  for (const [filename, document] of documentsWithoutPlacements) {
    if (!filename.endsWith('.geojson')) continue;
    for (const feature of document.features) {
      delete feature.properties.labelPoint;
      delete feature.properties.labelLine;
      delete feature.properties.iconPoint;
    }
  }
  const emptyPlacementLayers = projectCanonicalTileLayers(documentsWithoutPlacements);
  assert.deepEqual(emptyPlacementLayers.get('label_points').features, []);
  assert.deepEqual(emptyPlacementLayers.get('label_lines').features, []);
  assert.deepEqual(emptyPlacementLayers.get('icon_points').features, []);
  assert.deepEqual(documents, originalDocuments, 'projection leaves its canonical inputs unchanged');
});

test('canonical tile indexes quantize stored geometry without generating feature identities', () => {
  const documents = canonicalDocuments();
  const originalDocuments = structuredClone(documents);
  const indexes = compileCanonicalTileLayers(documents, {
    maxZoom: 2,
    indexMaxZoom: 0,
    indexMaxPoints: 10000,
    tolerance: 0,
    extent: 4096,
    buffer: 0
  });
  const tile = indexes.get('buildings').getTile(0, 0, 0);
  const cafe = tile.features.find(({tags}) => tags.entityId === 'way/5002');
  const entrance = tile.features.find(({tags}) => tags.entityId === 'node/5003');

  assert.ok(cafe, 'the stored building geometry is available in the tile index');
  assert.ok(entrance, 'the stored entrance point is available under its own stable ID');
  assert.equal(cafe.id, undefined, 'an array index is not substituted for entityId');
  assert.ok(cafe.geometry.flat(Infinity).every(Number.isInteger), 'tile coordinates are quantized integers');
  assert.deepEqual(documents, originalDocuments, 'indexing leaves its canonical inputs unchanged');
});

test('canonical app data keeps one owner fact record per ID and normalized transit links', () => {
  const documents = canonicalDocuments();
  const originalDocuments = structuredClone(documents);
  const appData = compileCanonicalAppData(documents);
  const playground = appData.entities.find(({entityId}) => entityId === 'way/1001');
  const hotel = appData.entities.find(({entityId}) => entityId === 'way/5001');
  const summit = appData.entities.find(({entityId}) => entityId === 'node/7001');
  const stop = appData.entities.find(({entityId}) => entityId === 'epodgorica:stop-1');

  assert.equal(appData.entities.filter(({entityId}) => entityId === 'way/1001').length, 1);
  assert.equal(playground.owner, 'green-areas.geojson');
  assert.equal(playground.facts.amenity, 'fuel');
  assert.equal(playground.facts.shop, 'convenience');
  assert.equal(Object.hasOwn(playground.facts, 'poiKind'), false);
  assert.equal(Object.hasOwn(playground.facts, 'category'), false);
  assert.equal(Object.hasOwn(playground.facts, 'entityVersion'), false);
  assert.equal(Object.hasOwn(playground.facts, 'visibilityLevel'), false);
  assert.equal(Object.hasOwn(playground.facts, 'visibilityOverride'), false);
  assert.equal(Object.hasOwn(playground.facts, 'priority'), false);
  assert.equal(Object.hasOwn(playground, 'sourceMemberships'), false);
  assert.equal(Object.hasOwn(playground, 'geometry'), false, 'editable geometry stays out of the card catalog');
  assert.equal(hotel.facts.tourism, 'hotel', 'host POI facts stay on the building owner');
  assert.equal(summit.facts.tourism, 'viewpoint', 'summit facts are not copied into a place record');
  assert.equal(stop.facts.name, 'Main Stop');
  assert.equal(Object.hasOwn(stop, 'lines'), false, 'stops do not gain reverse route lists');
  assert.equal(Object.hasOwn(stop, 'kind'), false, 'the compiler does not invent a stop kind');
  assert.equal(
    appData.entities.some(({entityId}) => entityId === 'way/11002'),
    true,
    'independent area POIs keep a card record without replacing their tile geometry'
  );

  const cafe = appData.entities.find(({entityId}) => entityId === 'way/5002');
  assert.deepEqual(cafe.links, {'addr:streetEntityId': 'way/6003'});
  assert.equal(appData.entities.some(({entityId}) => entityId === 'way/6003'), true);
  const entrance = appData.entities.find(({entityId}) => entityId === 'node/5003');
  assert.equal(entrance.links.buildingEntityId, 'way/5002');
  assert.equal(entrance.facts.labelBearing, 180);
  assert.equal(Object.hasOwn(entrance, 'footprintIndex'), false);
  const road = appData.entities.find(({entityId}) => entityId === 'way/6001');
  assert.equal(Object.hasOwn(road.facts, 'name'), false, 'road names remain on linked street entities');
  assert.equal(Object.hasOwn(road.facts, 'inGreenArea'), false, 'no derived road cache enters the catalog');

  assert.deepEqual(appData.transitRoutes.variants[0].stops, [
    'epodgorica:stop-1',
    {turn: [19.6, 42.6]}
  ]);
  assert.equal(Object.hasOwn(appData.transitRoutes, 'source'), false);
  assert.equal(Object.hasOwn(appData.transitRoutes.variants[0], 'sourceMemberships'), false);
  assert.equal(Object.hasOwn(appData.transitRoutes.variants[0], 'entityVersion'), false);
  assert.equal(Object.hasOwn(appData.transitRoutes.timingProfiles[0], 'provenance'), false);
  assert.deepEqual(documents, originalDocuments, 'app-data projection leaves its canonical inputs unchanged');
});

test('canonical compilers reject incomplete document maps instead of falling back to repository sources', () => {
  const documents = canonicalDocuments();
  documents.delete('transit-routes.json');

  assert.throws(
    () => compileCanonicalAppData(documents),
    /Missing canonical document: transit-routes\.json/
  );
});

test('canonical app data rejects conflicting facts on parts of one owner entity', () => {
  const documents = canonicalDocuments();
  documents.get('green-areas.geojson').features[1].properties.shop = 'retail';

  assert.throws(
    () => compileCanonicalAppData(documents),
    /Canonical entity way\/1001 has conflicting owner facts or links/
  );
});