import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CANONICAL_TILE_PROPERTY_FIELDS,
  CANONICAL_TILE_LAYER_IDS,
  projectCanonicalTileLayers
} from '../tools/canonical-tile-layers.mjs';
import {compileCanonicalAppData} from '../tools/canonical-app-data.mjs';
import {buildIndex} from '../tools/tile-index.mjs';
import {CANONICAL_TILE_LAYERS, canonicalTileLayerMetadata} from '../tools/tile-layers.mjs';
import {validateCanonicalMapCatalog} from '../tools/validate-pending-data.mjs';
import {canonicalDocuments} from './fixtures/canonical-documents.mjs';
import {fileURLToPath} from 'node:url';

const contractsDirectory = fileURLToPath(new URL('../node_modules/@ivanov-gv/map-contracts', import.meta.url));

function removeUnrelatedMultipartRecords(documents) {
  for (const [filename, entityId] of [
    ['roads.geojson', 'way/6001'],
    ['canyon-rims.geojson', 'derived:canyon-rim-1']
  ]) {
    const document = documents.get(filename);
    const primaryPart = document.features.find(({properties}) =>
      properties.entityId === entityId && properties.entityPart === 0
    );
    document.features = document.features.filter(feature =>
      feature.properties.entityId !== entityId || feature === primaryPart
    );
    delete primaryPart.properties.entityPart;
  }
}

test('canonical TileJSON fields share the projection property definitions', () => {
  const metadata = canonicalTileLayerMetadata();
  const metadataByLayer = new Map(metadata.vector_layers.map(layer => [layer.id, layer]));

  for (const layer of CANONICAL_TILE_LAYERS) {
    assert.strictEqual(layer.fields, CANONICAL_TILE_PROPERTY_FIELDS[layer.name]);
    assert.deepEqual(Object.keys(metadataByLayer.get(layer.name).fields), layer.fields);
  }

  for (const layerName of ['buildings', 'places']) {
    const fields = CANONICAL_TILE_PROPERTY_FIELDS[layerName];
    for (const addressField of ['addr:housenumber', 'addr:city', 'addr:postcode', 'addr:flats', 'addr:floor']) {
      assert.ok(fields.includes(addressField), `${layerName} includes ${addressField}`);
    }
  }
  for (const layerName of ['roads', 'railways']) {
    assert.ok(CANONICAL_TILE_PROPERTY_FIELDS[layerName].includes('bridgeEntityId'));
  }
  assert.ok(CANONICAL_TILE_PROPERTY_FIELDS.places.includes('highway'));
  for (const layerName of ['surface', 'green_areas', 'buildings', 'relief']) {
    assert.ok(!CANONICAL_TILE_PROPERTY_FIELDS[layerName].includes('highway'), `${layerName} excludes highway`);
  }
});

test('canonical tile compilation keeps owner layers and only stored placements', () => {
  const documents = canonicalDocuments();
  documents.get('places.geojson').features.push({
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.85, 42.85]},
    properties: {
      entityId: 'node/12002',
      entityVersion: 1,
      sourceMemberships: [{sourceEntityId: 'node/12002', sourceEntityVersion: 1}],
      name: 'Traffic Signal',
      kind: 'place',
      highway: 'traffic_signals'
    }
  });
  const namedLake = documents.get('surface.geojson').features.find(
    ({properties}) => properties.entityId === 'way/3002'
  );
  namedLake.properties.labelPoint = [19.25, 42.25];
  documents.get('surface.geojson').features.push({
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [19.31, 42.31], [19.32, 42.31], [19.32, 42.32],
        [19.31, 42.32], [19.31, 42.31]
      ]]
    },
    properties: {
      entityId: 'way/3004',
      entityVersion: 1,
      sourceMemberships: [{sourceEntityId: 'way/3004', sourceEntityVersion: 1}],
      kind: 'river',
      riverEntityId: 'way/3003'
    }
  });
  const originalDocuments = structuredClone(documents);
  const layers = projectCanonicalTileLayers(documents);

  assert.deepEqual([...layers.keys()], [
    ...CANONICAL_TILE_LAYER_IDS,
    'label_points',
    'label_lines'
  ]);
  for (const layerId of CANONICAL_TILE_LAYER_IDS) {
    assert.ok(layers.get(layerId).features.length > 0, `${layerId} has projected owner geometry`);
  }

  const physicalLand = layers.get('surface').features.find(
    ({properties}) => properties.entityId === 'way/3001'
  );
  const lakeLabel = layers.get('label_points').features.find(
    ({properties}) => properties.entityId === 'way/3002'
  );
  assert.deepEqual(lakeLabel.properties, {
    entityId: 'way/3002', kind: 'lake', name: 'Blue Lake'
  });
  const riverArea = layers.get('surface').features.find(
    ({properties}) => properties.entityId === 'way/3004'
  );
  const bridgeRoad = layers.get('roads').features.find(
    ({properties}) => properties.entityId === 'way/6005'
  );
  const bridgeRailway = layers.get('railways').features.find(
    ({properties}) => properties.entityId === 'way/10002'
  );
  assert.equal(riverArea.properties.riverEntityId, 'way/3003');
  assert.equal(bridgeRoad.properties.bridgeEntityId, 'way/9001');
  assert.equal(bridgeRailway.properties.bridgeEntityId, 'way/9001');
  assert.deepEqual(physicalLand.geometry.coordinates, [[
    [20.4, 43.6], [20.5, 43.6], [20.5, 43.7], [20.4, 43.7], [20.4, 43.6]
  ]]);

  const playgroundFeatures = layers.get('green_areas').features.filter(
    ({properties}) => properties.entityId === 'way/1001'
  );
  assert.equal(playgroundFeatures.length, 2, 'stored geometry parts remain distinct in tiles');
  assert.equal(playgroundFeatures[0].properties.amenity, 'fuel');
  assert.equal(playgroundFeatures[0].properties.shop, 'convenience');
  assert.deepEqual(playgroundFeatures.map(({properties}) => properties.entityPart), [0, 1]);
  assert.equal(playgroundFeatures[0].properties.visibilityOverride, 3);
  assert.equal(Object.hasOwn(playgroundFeatures[0].properties, 'poiKind'), false);

  const areaCafe = layers.get('places').features.find(
    ({properties}) => properties.entityId === 'way/11002'
  );
  const busStop = layers.get('places').features.find(
    ({properties}) => properties.entityId === 'epodgorica:stop-1'
  );
  const trafficSignal = layers.get('places').features.find(
    ({properties}) => properties.entityId === 'node/12002'
  );
  assert.equal(areaCafe.geometry.type, 'Polygon', 'an independent area POI keeps its source geometry');
  assert.equal(busStop.properties.highway, 'bus_stop', 'the bus-stop role reaches the place tile');
  assert.equal(trafficSignal.properties.highway, 'traffic_signals', 'other highway tags remain facts');
  assert.equal(layers.get('label_points').features.some(
    ({properties}) => properties.entityId === 'way/11002'
  ), false, 'a source polygon does not gain a representative label point');
  const appEntitiesById = new Map(compileCanonicalAppData(documents).entities.map(entity => [entity.entityId, entity]));
  assert.deepEqual(appEntitiesById.get('epodgorica:stop-1').iconPoint, [19.8, 42.8]);
  assert.equal(Object.hasOwn(appEntitiesById.get('node/12002'), 'iconPoint'), false,
    'an unsupported highway value does not create a POI role');

  const roadFeatures = layers.get('roads').features;
  const namedRoad = roadFeatures.find(({properties}) => properties.entityId === 'way/6001');
  const unnamedRoad = roadFeatures.find(({properties}) => properties.entityId === 'way/6002');
  const roadJunction = roadFeatures.find(({properties}) => properties.entityId === 'node/6101');
  assert.equal(roadFeatures.length, 5, 'null street and restriction records have no display geometry');
  assert.deepEqual(roadFeatures.filter(({properties}) => properties.entityId === 'way/6001')
    .map(({properties}) => properties.entityPart), [0, 1]);
  assert.equal(namedRoad.properties.name, 'Cetinjska', 'road text comes from the linked street ID');
  assert.equal(namedRoad.properties['name:en'], 'Cetinje Street');
  assert.equal(unnamedRoad.properties.name, undefined, 'names are not copied from unmatched records');
  assert.equal(namedRoad.properties.pathClass, 'city', 'stored road class is preserved');
  assert.equal(unnamedRoad.properties.pathClass, 'trail', 'an unlinked path remains valid and unnamed');
  assert.deepEqual(roadJunction.geometry, {type: 'Point', coordinates: [19.2, 42.2]});
  assert.equal(roadJunction.properties.entrance, 'yes', 'junction entrance stays on its road owner');
  assert.equal(Object.hasOwn(namedRoad.properties, 'entrance'), false, 'absent entrance stays absent');
  assert.equal(layers.get('buildings').features.some(
    ({properties}) => properties.entityId === 'node/6101'
  ), false, 'a road junction does not gain a building owner');
  assert.equal(layers.get('label_points').features.some(
    ({properties}) => properties.entityId === 'node/6101'
  ), false, 'a road junction does not gain a label placement');
  const labelPoints = layers.get('label_points').features;
  assert.deepEqual(labelPoints.map(({properties}) => properties.entityId), [
    'ne:ME',
    'way/2001',
    'way/3002',
    'way/5002'
  ]);
  assert.deepEqual(labelPoints.find(({properties}) => properties.entityId === 'way/5002').geometry, {
    type: 'Point',
    coordinates: [19.12, 42.02]
  });
  const buildingLabel = labelPoints.find(({properties}) => properties.entityId === 'way/5002');
  assert.equal(buildingLabel.properties['addr:housenumber'], '12');
  assert.equal(buildingLabel.properties.visibilityOverride, 4);
  assert.equal(Object.hasOwn(buildingLabel.properties, 'building_number'), false);
  assert.deepEqual(layers.get('label_lines').features[0].geometry, {
    type: 'LineString',
    coordinates: [[19.51, 42.31], [19.59, 42.39]]
  });
  assert.equal(layers.get('label_lines').features[0].properties.visibilityOverride, 3);
  const buildingTileFeature = layers.get('buildings').features.find(
    ({properties}) => properties.entityId === 'way/5002'
  );
  assert.equal(buildingTileFeature.properties.visibilityOverride, 4);
  const sportsBuildingFeatures = layers.get('buildings').features.filter(
    ({properties}) => properties.entityId === 'way/5004'
  );
  assert.equal(sportsBuildingFeatures.length, 1, 'a sports building keeps one owner geometry');
  assert.equal(sportsBuildingFeatures[0].properties.leisure, 'sports_centre');
  const summitTileFeature = layers.get('relief').features.find(
    ({properties}) => properties.entityId === 'node/7001'
  );
  assert.equal(Object.hasOwn(summitTileFeature.properties, 'natural'), false);
  assert.equal(labelPoints.some(({properties}) => properties.entityId === 'way/5001'), false);
  const documentsWithoutPlacements = canonicalDocuments();
  for (const [filename, document] of documentsWithoutPlacements) {
    if (!filename.endsWith('.geojson')) continue;
    for (const feature of document.features) {
      delete feature.properties.labelPoint;
      delete feature.properties.labelLine;
    }
  }
  const emptyPlacementLayers = projectCanonicalTileLayers(documentsWithoutPlacements);
  assert.deepEqual(emptyPlacementLayers.get('label_points').features, []);
  assert.deepEqual(emptyPlacementLayers.get('label_lines').features, []);
  assert.deepEqual(documents, originalDocuments, 'projection leaves its canonical inputs unchanged');
});

test('shared tile index quantizes canonical geometry without generating feature identities', () => {
  const documents = canonicalDocuments();
  const originalDocuments = structuredClone(documents);
  const collections = projectCanonicalTileLayers(documents);
  const index = buildIndex(collections.get('buildings'), {
    maxZoom: 2,
    indexMaxZoom: 0,
    indexMaxPoints: 10000,
    tolerance: 0,
    extent: 4096,
    buffer: 0
  });
  const tile = index.getTile(0, 0, 0);
  const cafe = tile.features.find(({tags}) => tags.entityId === 'way/5002');
  const entrance = tile.features.find(({tags}) => tags.entityId === 'node/5003');

  assert.ok(cafe, 'the stored building geometry is available in the tile index');
  assert.ok(entrance, 'the stored entrance point is available under its own stable ID');
  assert.equal(entrance.tags.ref, '2', 'the entrance reference reaches the building tile');
  assert.equal(cafe.id, undefined, 'an array index is not substituted for entityId');
  assert.ok(cafe.geometry.flat(Infinity).every(Number.isInteger), 'tile coordinates are quantized integers');
  assert.deepEqual(documents, originalDocuments, 'indexing leaves its canonical inputs unchanged');
});

test('address facts follow their source Point owners through runtime projections', () => {
  const documents = canonicalDocuments();
  const building = documents.get('buildings.geojson').features.find(
    ({properties}) => properties.entityId === 'way/5002'
  );
  delete building.properties['addr:housenumber'];
  const address = {
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.125, 42.025]},
    properties: {
      entityId: 'node/5005',
      entityVersion: 4,
      sourceMemberships: [{sourceEntityId: 'node/5005', sourceEntityVersion: 4}],
      kind: 'address',
      'addr:housenumber': '12',
      'addr:city': 'Podgorica',
      'addr:postcode': '81000',
      'addr:flats': '4-6',
      'addr:floor': '2',
      buildingEntityId: 'way/5002'
    }
  };
  documents.get('buildings.geojson').features.push(address);
  const existingPlace = documents.get('places.geojson').features.find(
    ({properties}) => properties.entityId === 'node/11001'
  );
  existingPlace.properties['addr:housenumber'] = '8';
  existingPlace.properties['addr:city'] = 'Podgorica';
  existingPlace.properties['addr:postcode'] = '81000';

  const layers = projectCanonicalTileLayers(documents);
  const addressTileFeature = layers.get('buildings').features.find(
    ({properties}) => properties.entityId === 'node/5005'
  );
  const labelPoint = layers.get('label_points').features.find(
    ({properties}) => properties.entityId === 'way/5002'
  );
  const placeTileFeature = layers.get('places').features.find(
    ({properties}) => properties.entityId === 'node/11001'
  );

  assert.equal(addressTileFeature.properties['addr:housenumber'], '12');
  assert.equal(addressTileFeature.properties['addr:city'], 'Podgorica');
  assert.equal(addressTileFeature.properties['addr:postcode'], '81000');
  assert.equal(addressTileFeature.properties['addr:flats'], '4-6');
  assert.equal(addressTileFeature.properties['addr:floor'], '2');
  assert.deepEqual(addressTileFeature.geometry, address.geometry);
  assert.deepEqual(labelPoint.geometry, {
    type: 'Point',
    coordinates: [19.12, 42.02]
  });
  assert.equal(labelPoint.properties['addr:housenumber'], undefined);
  assert.equal(placeTileFeature.properties['addr:housenumber'], '8');
  assert.equal(placeTileFeature.properties['addr:city'], 'Podgorica');
  assert.equal(placeTileFeature.properties['addr:postcode'], '81000');

  const appData = compileCanonicalAppData(documents);
  const bridgeRoad = appData.entities.find(({entityId}) => entityId === 'way/6005');
  const bridgeRailway = appData.entities.find(({entityId}) => entityId === 'way/10002');
  assert.deepEqual(bridgeRoad.links, {bridgeEntityId: 'way/9001'});
  assert.deepEqual(bridgeRailway.links, {bridgeEntityId: 'way/9001'});
  assert.doesNotThrow(() => validateCanonicalMapCatalog({version: 1, ...appData}, {contractsDirectory}));
  const addressEntity = appData.entities.find(({entityId}) => entityId === 'node/5005');
  const placeEntity = appData.entities.find(({entityId}) => entityId === 'node/11001');
  const addressNumberOwners = appData.entities.filter(
    entity => entity.facts['addr:housenumber'] === '12'
  );
  assert.equal(addressEntity.owner, 'buildings.geojson');
  assert.equal(addressEntity.facts['addr:housenumber'], '12');
  assert.equal(addressEntity.facts['addr:city'], 'Podgorica');
  assert.equal(addressEntity.facts['addr:postcode'], '81000');
  assert.equal(addressEntity.facts['addr:flats'], '4-6');
  assert.equal(addressEntity.facts['addr:floor'], '2');
  assert.equal(addressEntity.links.buildingEntityId, 'way/5002');
  assert.equal(placeEntity.facts['addr:housenumber'], '8');
  assert.equal(placeEntity.facts['addr:city'], 'Podgorica');
  assert.equal(placeEntity.facts['addr:postcode'], '81000');
  assert.deepEqual(addressNumberOwners.map(({entityId}) => entityId), ['node/5005']);
});

test('canonical app data keeps one owner fact record per ID and normalized transit links', () => {
  const documents = canonicalDocuments();
  const originalDocuments = structuredClone(documents);
  const buildingFeatures = documents.get('buildings.geojson').features;
  const cafeFeature = buildingFeatures.find(({properties}) => properties.entityId === 'way/5002');
  const entranceFeature = buildingFeatures.find(({properties}) => properties.entityId === 'node/5003');

  assert.equal(Object.hasOwn(cafeFeature.properties, 'building_number'), false);
  assert.equal(Object.hasOwn(entranceFeature.properties, 'footprintIndex'), false);

  const appData = compileCanonicalAppData(documents);
  const playground = appData.entities.find(({entityId}) => entityId === 'way/1001');
  const hotel = appData.entities.find(({entityId}) => entityId === 'way/5001');
  const sportsBuilding = appData.entities.find(({entityId}) => entityId === 'way/5004');
  const summit = appData.entities.find(({entityId}) => entityId === 'node/7001');
  const stop = appData.entities.find(({entityId}) => entityId === 'epodgorica:stop-1');
  const areaSettlement = appData.entities.find(({entityId}) => entityId === 'way/4002');
  const linkedSettlementArea = appData.entities.find(({entityId}) => entityId === 'way/4003');
  const settlementWithoutSourceFacts = appData.entities.find(({entityId}) => entityId === 'node/4004');

  assert.equal(appData.entities.filter(({entityId}) => entityId === 'way/1001').length, 1);
  assert.equal(playground.owner, 'green-areas.geojson');
  assert.equal(playground.facts.amenity, 'fuel');
  assert.equal(playground.facts.shop, 'convenience');
  assert.equal(playground.facts.visibilityOverride, 3);
  assert.deepEqual(playground.parts, {
    0: {facts: {}, links: {}},
    1: {facts: {}, links: {}}
  });
  assert.equal(Object.hasOwn(playground.facts, 'poiKind'), false);
  assert.equal(Object.hasOwn(playground.facts, 'category'), false);
  assert.equal(Object.hasOwn(playground.facts, 'entityVersion'), false);
  assert.equal(Object.hasOwn(playground.facts, 'visibilityLevel'), false);
  assert.equal(Object.hasOwn(playground.facts, 'priority'), false);
  assert.equal(Object.hasOwn(playground, 'sourceMemberships'), false);
  assert.equal(Object.hasOwn(playground, 'geometry'), false, 'editable geometry stays out of the card catalog');
  assert.equal(hotel.facts.tourism, 'hotel', 'host POI facts stay on the building owner');
  assert.equal(appData.entities.filter(({entityId}) => entityId === 'way/5004').length, 1);
  assert.equal(sportsBuilding.owner, 'buildings.geojson');
  assert.equal(sportsBuilding.kind, 'building');
  assert.equal(sportsBuilding.facts.leisure, 'sports_centre');
  assert.equal(summit.facts.tourism, 'viewpoint', 'summit facts are not copied into a place record');
  assert.equal(Object.hasOwn(summit.facts, 'natural'), false, 'summit kind replaces the natural classification alias');
  assert.equal(areaSettlement.owner, 'settlements.geojson');
  assert.equal(areaSettlement.kind, 'settlement');
  assert.deepEqual(areaSettlement.facts, {
    name: 'Area-only settlement',
    place: 'village',
    population: 75,
    wikidata: 'Q12345',
    admin_level: 8
  });
  assert.equal(typeof areaSettlement.facts.wikidata, 'string');
  assert.equal(typeof areaSettlement.facts.admin_level, 'number');
  assert.equal(Object.hasOwn(areaSettlement.facts, 'capital'), false);
  assert.deepEqual(areaSettlement.parts, {
    0: {facts: {capital: 'yes'}, links: {}},
    1: {facts: {}, links: {}}
  });
  assert.equal(typeof areaSettlement.parts[0].facts.capital, 'string');
  assert.equal(Object.hasOwn(areaSettlement, 'geometry'), false);
  assert.equal(linkedSettlementArea.owner, 'settlements.geojson');
  assert.equal(linkedSettlementArea.kind, 'settlement-area');
  assert.deepEqual(linkedSettlementArea.facts, {});
  assert.deepEqual(linkedSettlementArea.links, {settlementEntityId: 'node/4001'});
  assert.deepEqual(settlementWithoutSourceFacts.facts, {
    name: 'Settlement with unknown source facts',
    place: 'hamlet'
  });
  assert.equal(stop.facts.name, 'Main Stop');
  assert.equal(stop.facts.highway, 'bus_stop');
  assert.equal(Object.hasOwn(stop, 'lines'), false, 'stops do not gain reverse route lists');
  assert.equal(stop.kind, 'place', 'migrated stops retain their canonical owner kind');
  assert.equal(
    appData.entities.some(({entityId}) => entityId === 'way/11002'),
    true,
    'independent area POIs keep a card record without replacing their tile geometry'
  );

  const cafe = appData.entities.find(({entityId}) => entityId === 'way/5002');
  assert.deepEqual(cafe.links, {'addr:streetEntityId': 'way/6003'});
  assert.equal(cafe.facts['addr:housenumber'], '12');
  assert.equal(cafe.facts.visibilityOverride, 4);
  assert.equal(Object.hasOwn(cafe.facts, 'building_number'), false);
  assert.equal(appData.entities.some(({entityId}) => entityId === 'way/6003'), true);
  const entrance = appData.entities.find(({entityId}) => entityId === 'node/5003');
  assert.equal(entrance.links.buildingEntityId, 'way/5002');
  assert.equal(entrance.facts.labelBearing, 180);
  assert.equal(Object.hasOwn(entrance.facts, 'footprintIndex'), false);
  const road = appData.entities.find(({entityId}) => entityId === 'way/6001');
  const roadJunction = appData.entities.find(({entityId}) => entityId === 'node/6101');
  assert.equal(appData.entities.filter(({entityId}) => entityId === 'way/6001').length, 1);
  assert.equal(Object.hasOwn(road.facts, 'name'), false, 'road names remain on linked street entities');
  assert.equal(Object.hasOwn(road.facts, 'inGreenArea'), false, 'no derived road cache enters the catalog');
  assert.equal(Object.hasOwn(road.facts, 'entrance'), false, 'absent road entrance stays absent');
  assert.deepEqual(road.links, {streetEntityId: 'way/6003'});
  assert.deepEqual(road.parts, {
    0: {facts: {}, links: {startNode: 'node/6100', endNode: 'node/6101'}},
    1: {facts: {}, links: {startNode: 'node/6101', endNode: 'node/6102'}}
  });
  assert.equal(roadJunction.owner, 'roads.geojson');
  assert.equal(roadJunction.kind, 'junction');
  assert.equal(roadJunction.facts.entrance, 'yes');
  assert.deepEqual(roadJunction.links, {});
  const canyonRim = appData.entities.find(({entityId}) => entityId === 'derived:canyon-rim-1');
  assert.equal(appData.entities.filter(({entityId}) => entityId === 'derived:canyon-rim-1').length, 1);
  assert.equal(canyonRim.facts.height, undefined, 'part-specific heights are not collapsed into the owner facts');
  assert.deepEqual(canyonRim.parts, {
    0: {facts: {height: 24}, links: {}},
    1: {facts: {height: 31}, links: {}}
  });

  assert.deepEqual(appData.transitRoutes.variants[0].stops, [
    'epodgorica:stop-1',
    'epodgorica:stop-1',
    {turn: [19.6, 42.6]}
  ]);
  assert.deepEqual(appData.transitRoutes.timingProfiles[0].offsets, [0, 45]);
  assert.deepEqual(appData.transitRoutes.directions[0], {
    entityId: 'relation/4505531',
    lineEntityId: 'local:b9f079d1-d796-476d-b70c-32506f07fafe',
    headsign: ''
  });
  assert.equal(Object.hasOwn(appData.transitRoutes.lines[0], 'name'), false, 'optional empty names stay omitted');
  assert.equal(Object.hasOwn(appData.transitRoutes, 'source'), false);
  assert.equal(Object.hasOwn(appData.transitRoutes.variants[0], 'sourceMemberships'), false);
  assert.equal(Object.hasOwn(appData.transitRoutes.variants[0], 'entityVersion'), false);
  assert.equal(Object.hasOwn(appData.transitRoutes.directions[0], 'fromMunicipality'), false);
  assert.equal(Object.hasOwn(appData.transitRoutes.directions[0], 'toMunicipality'), false);
  assert.equal(Object.hasOwn(appData.transitRoutes.timingProfiles[0], 'provenance'), false);
  assert.deepEqual(documents, originalDocuments, 'app-data projection leaves its canonical inputs unchanged');
});

test('canonical catalog keeps shared POI roles once while resolving every numbered owner part', () => {
  const documents = canonicalDocuments();
  const places = documents.get('places.geojson');
  const firstPlace = places.features[0];
  firstPlace.properties.entityPart = 0;
  const secondPart = structuredClone(firstPlace);
  secondPart.properties.entityPart = 1;
  places.features.push(secondPart);

  const catalog = {version: 1, ...compileCanonicalAppData(documents)};
  const place = catalog.entities.find(entity => entity.entityId === firstPlace.properties.entityId);

  assert.ok(place.facts.amenity);
  assert.deepEqual(place.parts, {
    0: {facts: {}, links: {}},
    1: {facts: {}, links: {}}
  });
  assert.doesNotThrow(() => validateCanonicalMapCatalog(catalog, {contractsDirectory}));
});

test('canonical catalog represents a single numbered owner part and split transit records', () => {
  const documents = canonicalDocuments();
  const building = documents.get('buildings.geojson').features[0];
  building.properties.entityPart = 0;
  const routes = documents.get('transit-routes.json');
  const splitLine = structuredClone(routes.lines[0]);
  routes.lines = [
    {...splitLine, entityPart: 0},
    {...splitLine, entityPart: 1, name: 'Split line part'}
  ];

  const catalog = {version: 1, ...compileCanonicalAppData(documents)};
  const buildingEntity = catalog.entities.find(entity => entity.entityId === building.properties.entityId);

  assert.deepEqual(buildingEntity.parts, {0: {facts: {}, links: {}}});
  assert.deepEqual(catalog.transitRoutes.lines.map(line => ({
    entityId: line.entityId,
    entityPart: line.entityPart
  })), [
    {entityId: splitLine.entityId, entityPart: 0},
    {entityId: splitLine.entityId, entityPart: 1}
  ]);
  assert.doesNotThrow(() => validateCanonicalMapCatalog(catalog, {contractsDirectory}));
});

test('canonical compilers reject incomplete document maps instead of falling back to repository sources', () => {
  const documents = canonicalDocuments();
  documents.delete('transit-routes.json');

  assert.throws(
    () => compileCanonicalAppData(documents),
    /Missing canonical document: transit-routes\.json/
  );
});

test('canonical app data rejects inconsistent facts for a repeated entityPart', () => {
  const documents = canonicalDocuments();
  removeUnrelatedMultipartRecords(documents);
  const greenAreas = documents.get('green-areas.geojson');
  const conflictingPart = structuredClone(greenAreas.features[0]);
  conflictingPart.properties.amenity = 'retail';
  greenAreas.features.push(conflictingPart);

  assert.throws(
    () => compileCanonicalAppData(documents),
    /conflicting/
  );
});

test('canonical app data rejects repeated IDs without distinct entityPart values', () => {
  const documents = canonicalDocuments();
  removeUnrelatedMultipartRecords(documents);
  delete documents.get('green-areas.geojson').features[1].properties.entityPart;

  assert.throws(
    () => compileCanonicalAppData(documents),
    /Canonical entity way\/1001 repeats without distinct entityPart values/
  );
});

test('canonical app data rejects an entity ID owned by multiple documents', () => {
  const documents = canonicalDocuments();
  removeUnrelatedMultipartRecords(documents);
  const duplicateBuilding = structuredClone(documents.get('buildings.geojson').features[0]);
  documents.get('places.geojson').features.push(duplicateBuilding);

  assert.throws(
    () => compileCanonicalAppData(documents),
    /Canonical entity way\/5001 has multiple owner documents/
  );
});
