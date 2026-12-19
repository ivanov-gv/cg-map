function feature(entityId, kind, geometry, facts = {}, links = {}) {
  const isOsmEntity = /^(node|way|relation)\//.test(entityId);
  const entityVersion = isOsmEntity ? 1 : `sha256:${'a'.repeat(64)}`;
  const sourceMemberships = isOsmEntity
    ? [{sourceEntityId: entityId, sourceEntityVersion: 1}]
    : [];
  const properties = {
    entityId,
    entityVersion,
    sourceMemberships,
    ...facts,
    ...links
  };
  if (kind !== undefined) properties.kind = kind;
  return {
    type: 'Feature',
    geometry,
    properties
  };
}

function polygon(west, south, east, north) {
  return {
    type: 'Polygon',
    coordinates: [[
      [west, south],
      [east, south],
      [east, north],
      [west, north],
      [west, south]
    ]]
  };
}

function collection(features, coverageExtent) {
  const document = {type: 'FeatureCollection', entitySchemaVersion: 2, features};
  if (coverageExtent) document.coverageExtent = coverageExtent;
  return document;
}

// Provides a complete, local canonical fixture without depending on editable snapshots or another project.
export function canonicalDocuments() {
  const playground = feature(
    'way/1001',
    'playground',
    polygon(19.5, 42.3, 19.6, 42.4),
    {
      amenity: 'fuel',
      shop: 'convenience',
      entityPart: 0,
      visibilityOverride: 3,
      name: 'Playground',
      labelLine: [[19.51, 42.31], [19.59, 42.39]]
    }
  );
  const splitPlayground = {
    ...playground,
    geometry: polygon(19.6, 42.3, 19.7, 42.4),
    properties: {...playground.properties, entityPart: 1}
  };

  const documents = new Map([
    ['administrative.geojson', collection([
      feature('ne:ME', 'country', polygon(18, 41.5, 20, 43.5), {
        name: 'Montenegro',
        labelPoint: [19, 42.5]
      }),
      feature('way/2001', 'municipality', polygon(18.5, 42.1, 19.5, 42.8), {
        name: 'North Municipality',
        'ISO3166-2': 'ME-01',
        labelPoint: [19, 42.45]
      })
    ])],
    ['surface.geojson', collection([
      feature('way/3001', 'land', polygon(20.4, 43.6, 20.5, 43.7), {name: 'Physical land'}),
      feature('way/3002', 'lake', polygon(19.2, 42.2, 19.3, 42.3), {
        name: 'Blue Lake',
        tourism: 'attraction'
      }),
      feature('way/3003', 'river', {
        type: 'LineString',
        coordinates: [[19.3, 42.3], [19.4, 42.4]]
      }, {name: 'Rivertown'})
    ], [17.8, 41.3, 21, 44.1])],
    ['green-areas.geojson', collection([playground, splitPlayground])],
    ['settlements.geojson', collection([
      feature('node/4001', 'settlement', {type: 'Point', coordinates: [19.25, 42.25]}, {
        name: 'Town',
        place: 'town',
        population: 1200
      }),
      feature('way/4002', 'settlement', polygon(19.2, 42.15, 19.24, 42.19), {
        entityPart: 0,
        name: 'Area-only settlement',
        place: 'village',
        population: 75,
        wikidata: 'Q12345',
        capital: 'yes',
        admin_level: 8
      }),
      feature('way/4002', 'settlement', polygon(19.24, 42.15, 19.28, 42.19), {
        entityPart: 1,
        name: 'Area-only settlement',
        place: 'village',
        population: 75,
        wikidata: 'Q12345',
        admin_level: 8
      }),
      feature('way/4003', 'settlement-area', polygon(19.25, 42.25, 19.3, 42.3), {}, {
        settlementEntityId: 'node/4001'
      }),
      feature('node/4004', 'settlement', {type: 'Point', coordinates: [19.35, 42.35]}, {
        name: 'Settlement with unknown source facts',
        place: 'hamlet'
      })
    ])],
    ['buildings.geojson', collection([
      feature('way/5001', 'building', polygon(19, 42, 19.05, 42.05), {
        building: 'hotel',
        tourism: 'hotel',
        name: 'Hotel without a saved icon'
      }),
      feature('way/5004', 'building', polygon(19.06, 42, 19.09, 42.03), {
        building: 'sports_hall',
        leisure: 'sports_centre',
        name: 'Sports building without a saved icon'
      }),
      feature('way/5002', 'building', polygon(19.1, 42, 19.15, 42.05), {
        building: 'commercial',
        amenity: 'cafe',
        name: 'Cafe with stored placements',
        labelPoint: [19.12, 42.02],
        iconPoint: [19.13, 42.03],
        'addr:housenumber': '12',
        visibilityOverride: 4
      }, {'addr:streetEntityId': 'way/6003'}),
      feature('node/5003', 'entrance', {type: 'Point', coordinates: [19.12, 42.02]}, {
        entrance: 'main',
        ref: '2',
        labelBearing: 180
      }, {buildingEntityId: 'way/5002'})
    ])],
    ['roads.geojson', collection([
      feature('way/6001', 'residential', {
        type: 'LineString',
        coordinates: [[19, 42.2], [19.2, 42.2]]
      }, {entityPart: 0, pathClass: 'city'}, {
        streetEntityId: 'way/6003',
        startNode: 'node/6100',
        endNode: 'node/6101'
      }),
      feature('way/6001', 'residential', {
        type: 'LineString',
        coordinates: [[19.2, 42.2], [19.4, 42.2]]
      }, {entityPart: 1, pathClass: 'city'}, {
        streetEntityId: 'way/6003',
        startNode: 'node/6101',
        endNode: 'node/6102'
      }),
      feature('way/6002', 'path', {
        type: 'LineString',
        coordinates: [[19, 42.3], [19.2, 42.3]]
      }, {pathClass: 'trail'}),
      feature('way/6005', 'residential', {
        type: 'LineString',
        coordinates: [[19.82, 42.75], [19.85, 42.75]]
      }, {pathClass: 'city', bridge: 'yes'}, {bridgeEntityId: 'way/9001'}),
      feature('node/6101', 'junction', {type: 'Point', coordinates: [19.2, 42.2]}, {
        level: 0,
        junctionKind: 'crossing',
        entrance: 'yes'
      }),
      feature('way/6003', 'street', null, {
        name: 'Cetinjska',
        'name:en': 'Cetinje Street'
      }),
      feature('relation/6004', 'restriction', null, {}, {
        restriction: 'no_left_turn',
        from: 'way/6001',
        to: 'way/6002'
      })
    ])],
    ['relief.geojson', collection([
      feature('derived:contour-100', 'contour', {
        type: 'LineString',
        coordinates: [[19.7, 42.5], [19.8, 42.6]]
      }, {elevation: 100}),
      feature('node/7001', 'summit', {type: 'Point', coordinates: [19.8, 42.6]}, {
        name: 'Summit',
        natural: 'peak',
        tourism: 'viewpoint'
      })
    ])],
    ['canyon-rims.geojson', collection([
      feature('derived:canyon-rim-1', 'canyon-rim', {
        type: 'LineString',
        coordinates: [[19.3, 42.3], [19.35, 42.35]]
      }, {entityPart: 0, method: 'editor-drawn', bank: 'left', height: 24, width: 8}, {
        riverEntityId: 'way/3003'
      }),
      feature('derived:canyon-rim-1', 'canyon-rim', {
        type: 'LineString',
        coordinates: [[19.35, 42.35], [19.4, 42.4]]
      }, {entityPart: 1, method: 'editor-drawn', bank: 'left', height: 31, width: 8}, {
        riverEntityId: 'way/3003'
      })
    ])],
    ['bridges.geojson', collection([
      feature('way/9001', 'bridge', polygon(19.8, 42.7, 19.9, 42.8), {
        name: 'Stone Bridge',
        method: 'osm',
        osmTag: 'man_made=bridge'
      })
    ])],
    ['railways.geojson', collection([
      feature('way/10001', 'rail', {
        type: 'LineString',
        coordinates: [[20, 42.8], [20.1, 42.9]]
      }, {name: 'Railway', ref: 'R-1', osmTag: 'railway=rail'}),
      feature('way/10002', 'rail', {
        type: 'LineString',
        coordinates: [[19.82, 42.76], [19.85, 42.76]]
      }, {bridge: 'yes'}, {bridgeEntityId: 'way/9001'})
    ])],
    ['places.geojson', collection([
      feature('node/11001', 'place', {type: 'Point', coordinates: [19.7, 42.7]}, {
        name: 'Independent Cafe',
        amenity: 'cafe'
      }),
      feature('way/11002', 'place', polygon(19.72, 42.71, 19.74, 42.73), {
        name: 'Area Cafe',
        amenity: 'cafe'
      }),
      feature('epodgorica:stop-1', 'place', {type: 'Point', coordinates: [19.8, 42.8]}, {
        name: 'Main Stop',
        highway: 'bus_stop'
      }),
      feature('node/12001', 'place', {type: 'Point', coordinates: [19.9, 42.9]}, {
        highway: 'bus_stop'
      })
    ])],
    ['transit-routes.json', {
      version: 2,
      retrievedAt: '2026-12-03T00:00:00Z',
      source: 'fixture-only provenance',
      lines: [{
        entityId: 'local:b9f079d1-d796-476d-b70c-32506f07fafe',
        entityVersion: 'sha256:bd2024b316b014c14e3c91d3752578c3fee9fe709838cf0687d3cf2076de806f',
        sourceMemberships: [{sourceEntityId: 'relation/4505531', sourceEntityVersion: 47}],
        number: '1',
        name: '',
        network: 'bus'
      }],
      directions: [{
        entityId: 'relation/4505531',
        entityVersion: 47,
        sourceMemberships: [{sourceEntityId: 'relation/4505531', sourceEntityVersion: 47}],
        lineEntityId: 'local:b9f079d1-d796-476d-b70c-32506f07fafe',
        headsign: ''
      }],
      variants: [{
        entityId: 'local:00000000-0000-4000-8000-000000000003',
        entityVersion: `sha256:${'d'.repeat(64)}`,
        sourceMemberships: [],
        directionEntityId: 'relation/4505531',
        stops: ['epodgorica:stop-1', 'epodgorica:stop-1', {turn: [19.6, 42.6]}]
      }],
      timingProfiles: [{
        entityId: 'local:00000000-0000-4000-8000-000000000004',
        entityVersion: `sha256:${'e'.repeat(64)}`,
        sourceMemberships: [],
        variantEntityId: 'local:00000000-0000-4000-8000-000000000003',
        offsets: [0, 45],
        provenance: {source: 'fixture', sampleTrip: 'fixture-trip'}
      }]
    }]
  ]);

  return documents;
}
