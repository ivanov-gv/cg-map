"""Owner normalization and exact-ID OSM inventory tests."""

import json
import tempfile
import unittest
from pathlib import Path

import osmium
from osmium.osm.mutable import Node, Way

from data.tools.osm_extract import canonical_entities
from data.tools.osm_extract.canonical_entities import (
    EntityNormalizationError,
    collect_reviewed_pbf_inventory,
    normalize_buildings,
    normalize_places,
    normalize_reviewed_entities,
    normalize_settlements,
    write_entity_candidates,
)
from data.tools.osm_extract.canonical_stage import _collect_entity_raw_entities
from data.tools.osm_extract.source_corrections import SourceCorrectionTracker


def feature(entity_id, geometry, properties, version=1):
    """Build a compact legacy source feature for normalization tests."""
    return {
        'type': 'Feature',
        'geometry': geometry,
        'properties': {
            'entityId': entity_id,
            'entityVersion': version,
            **properties,
        },
    }


def collection(features):
    """Wrap source features in a legacy collection."""
    return {'type': 'FeatureCollection', 'features': features}


def reviewed_group_sources(sources=None):
    """Complete the required reviewed entity groups with empty collections."""
    documents = {
        filename: collection([])
        for filename in (
            'buildings.geojson',
            'building-labels.geojson',
            'building-entrances.geojson',
            'settlements.geojson',
            'settlement-areas.geojson',
            'places.geojson',
        )
    }
    documents.update(sources or {})
    return documents


def raw_entity(entity_id, tags, geometry=None, version=1):
    """Build a raw PBF record as returned by the exact-ID collector."""
    record = {
        'entityId': entity_id,
        'entityVersion': version,
        'tags': tags,
    }
    if geometry is not None:
        record['geometry'] = geometry
    return record


def building_owner_feature():
    return feature(
        'way/1',
        {
            'type': 'Polygon',
            'coordinates': [[[0, 0], [1, 0], [1, 1], [0, 0]]],
        },
        {
            'kind': 'building',
            'building': 'house',
            'osm_id': 'way/1',
            'addr:street': 'Old Street',
            'addr:streetEntityId': 'way/90',
            'addr:streetEntityIds': ['way/90', 'way/91'],
        },
    )


def building_label_feature():
    return feature(
        'way/1',
        {'type': 'Point', 'coordinates': [0.25, 0.75]},
        {
            'kind': 'building',
            'footprintIndex': 7,
            'address_sources': ['way/1'],
            'entrances': [{
                'id': 'node/2',
                'coordinates': [0.8, 0.8],
                'ref': 'A',
            }],
        },
    )


def building_entrance_sources():
    entrances = [
        feature(
            'node/2',
            {'type': 'Point', 'coordinates': [0.5, 0.5]},
            {
                'kind': 'entrance',
                'buildingEntityId': 'way/1',
                'entrance': 'yes',
                'ref': 'A',
            },
        ),
        feature(
            'node/3',
            {'type': 'Point', 'coordinates': [0.75, 0.5]},
            {
                'kind': 'entrance',
                'buildingEntityId': 'way/1',
                'entrance': 'main',
                'nohousenumber': 'yes',
            },
        ),
    ]
    return collection(entrances)


def building_raw_entities():
    return {
        'way/1': raw_entity('way/1', {'building': 'house'}),
        'node/2': raw_entity('node/2', {'entrance': 'yes'}),
        'node/3': raw_entity(
            'node/3', {'entrance': 'main', 'nohousenumber': 'yes'}
        ),
    }


def building_address_sources():
    building = building_owner_feature()
    building['geometry'] = {
        'type': 'Polygon',
        'coordinates': [[
            [19.23, 42.43], [19.28, 42.43], [19.28, 42.46],
            [19.23, 42.46], [19.23, 42.43],
        ]],
    }
    label = building_label_feature()
    label['geometry'] = {'type': 'Point', 'coordinates': [19.25, 42.45]}
    label['properties']['addr:housenumber'] = '12; 13; 18; 2'
    label['properties']['address_sources'] = [
        'node/2', 'node/4', 'node/5', 'node/10125015318',
    ]

    entrance = feature(
        'node/2',
        {'type': 'Point', 'coordinates': [19.255, 42.445]},
        {'kind': 'entrance', 'buildingEntityId': 'way/1', 'entrance': 'yes'},
        version=2,
    )
    existing_place = feature(
        'node/10125015318',
        {'type': 'Point', 'coordinates': [19.2348451, 42.4405747]},
        {
            'kind': 'place',
            'name': 'Arabian Tea House',
            'amenity': 'cafe',
            'addr:housenumber': '18',
            'cuisine': 'emirati',
            'opening_hours': 'Mo-Su 08:00-24:00',
        },
        version=2,
    )
    sources = {
        'buildings.geojson': collection([building]),
        'building-labels.geojson': collection([label]),
        'building-entrances.geojson': collection([entrance]),
        'places.geojson': collection([existing_place]),
        'settlements.geojson': collection([]),
        'settlement-areas.geojson': collection([]),
    }
    raw_entities = {
        'way/1': raw_entity('way/1', {'building': 'house'}),
        'node/2': raw_entity(
            'node/2',
            {
                'entrance': 'yes',
                'addr:housenumber': '2',
                'addr:city': 'Podgorica',
                'addr:postcode': '81000',
                'addr:street': 'Entrance Street',
            },
            {'type': 'Point', 'coordinates': [19.255, 42.445]},
            version=2,
        ),
        'node/4': raw_entity(
            'node/4',
            {
                'amenity': 'cafe',
                'name': 'Corner Cafe',
                'addr:housenumber': '12',
                'addr:city': 'Podgorica',
                'addr:postcode': '81000',
                'addr:street': 'Cafe Street',
            },
            {'type': 'Point', 'coordinates': [19.24, 42.45]},
            version=4,
        ),
        'node/5': raw_entity(
            'node/5',
            {
                'addr:housenumber': '13',
                'addr:city': 'Podgorica',
                'addr:postcode': '81000',
                'addr:flats': '4-6',
                'addr:floor': '2',
                'addr:street': 'Address Street',
            },
            {'type': 'Point', 'coordinates': [19.26, 42.44]},
            version=5,
        ),
        'node/10125015318': raw_entity(
            'node/10125015318',
            {
                'amenity': 'cafe',
                'name': 'Arabian Tea House',
                'addr:housenumber': '18',
                'addr:city': 'Podgorica',
                'addr:postcode': '81000',
                'addr:street': 'Vojvode Maša Đurovića',
                'cuisine': 'emirati',
                'opening_hours': 'Mo-Su 08:00-24:00',
            },
            {'type': 'Point', 'coordinates': [19.2348451, 42.4405747]},
            version=2,
        ),
    }
    return sources, raw_entities


def unnamed_poi_address_sources():
    building = feature(
        'way/900',
        {
            'type': 'Polygon',
            'coordinates': [[
                [19.23, 42.43], [19.28, 42.43], [19.28, 42.46],
                [19.23, 42.46], [19.23, 42.43],
            ]],
        },
        {'kind': 'building', 'building': 'yes'},
    )
    label = feature(
        'way/900',
        {'type': 'Point', 'coordinates': [19.25, 42.45]},
        {
            'kind': 'building',
            'addr:housenumber': '13; 21; 24',
            'address_sources': [
                'node/11445836869', 'node/12888259962', 'node/5209068321',
                'node/6898846885',
            ],
        },
    )
    sources = {
        'buildings.geojson': collection([building]),
        'building-labels.geojson': collection([label]),
        'building-entrances.geojson': collection([]),
        'places.geojson': collection([]),
        'settlements.geojson': collection([]),
        'settlement-areas.geojson': collection([]),
    }
    raw_entities = {
        'way/900': raw_entity('way/900', {'building': 'yes'}),
        'node/11445836869': raw_entity(
            'node/11445836869',
            {
                'amenity': 'cafe',
                'name:en': 'Gloria Jean’s Coffee Podgorica',
                'cuisine': 'coffee_shop',
                'addr:housenumber': '13',
                'addr:postcode': '81000',
                'addr:street': 'Zgrada Oaza, Sasa Capital, 13, 1 Cetinjski Put',
            },
            {'type': 'Point', 'coordinates': [19.2420478, 42.4403866]},
            version=1,
        ),
        'node/12888259962': raw_entity(
            'node/12888259962',
            {
                'shop': 'laundry',
                'opening_hours': 'Mo-Su 08:00-20:00',
                'addr:housenumber': '24',
            },
            {'type': 'Point', 'coordinates': [19.2337916, 42.4509475]},
            version=2,
        ),
        'node/5209068321': raw_entity(
            'node/5209068321',
            {
                'amenity': 'dentist',
                'healthcare': 'dentist',
                'addr:housenumber': '21',
                'addr:postcode': '81000',
                'addr:street': 'Atinska',
            },
            {'type': 'Point', 'coordinates': [19.2737709, 42.4443981]},
            version=4,
        ),
        'node/6898846885': raw_entity(
            'node/6898846885',
            {
                'tourism': 'apartment',
                'addr:housenumber': '13',
                'addr:street': 'Bulevar Jovana Tomaševića',
            },
            {'type': 'Point', 'coordinates': [19.2551932, 42.4423838]},
            version=3,
        ),
    }
    return sources, raw_entities


def disused_address_owner_sources():
    building_specs = [
        (
            'way/172458093',
            (19.275, 42.434, 19.278, 42.437),
            [19.27589, 42.435569],
            '35; Zgrada Celebica',
            ['node/12009177621', 'node/5924286686'],
        ),
        (
            'way/197031552',
            (19.263, 42.442, 19.265, 42.444),
            [19.264053, 42.442706],
            '75; 79',
            ['node/4616002891', 'node/5485265732'],
        ),
        (
            'way/197032921',
            (19.260, 42.442, 19.262, 42.445),
            [19.261133, 42.443341],
            '30',
            ['node/2430543958'],
        ),
    ]
    buildings = []
    labels = []
    for building_id, bounds, label_point, number, source_ids in building_specs:
        minimum_longitude, minimum_latitude, maximum_longitude, maximum_latitude = bounds
        ring = [
            [minimum_longitude, minimum_latitude],
            [maximum_longitude, minimum_latitude],
            [maximum_longitude, maximum_latitude],
            [minimum_longitude, maximum_latitude],
            [minimum_longitude, minimum_latitude],
        ]
        buildings.append(feature(
            building_id,
            {'type': 'Polygon', 'coordinates': [ring]},
            {'kind': 'building', 'building': 'house'},
        ))
        labels.append(feature(
            building_id,
            {'type': 'Point', 'coordinates': label_point},
            {
                'kind': 'building',
                'addr:housenumber': number,
                'address_sources': source_ids,
            },
        ))

    meridianbet = feature(
        'node/12009177621',
        {'type': 'Point', 'coordinates': [19.2762081, 42.4354331]},
        {
            'kind': 'place',
            'name': 'Meridianbet',
            'shop': 'bookmaker',
            'addr:housenumber': 'Zgrada Celebica',
        },
        version=3,
    )
    telecom = feature(
        'node/5485265732',
        {'type': 'Point', 'coordinates': [19.2641177, 42.4427041]},
        {
            'kind': 'place',
            'name': 'Crnogorski Telekom',
            'shop': 'mobile_phone',
            'addr:housenumber': '75',
        },
        version=4,
    )
    sources = {
        'buildings.geojson': collection(buildings),
        'building-labels.geojson': collection(labels),
        'building-entrances.geojson': collection([]),
        'places.geojson': collection([meridianbet, telecom]),
        'settlements.geojson': collection([]),
        'settlement-areas.geojson': collection([]),
    }
    raw_entities = {
        'way/172458093': raw_entity(
            'way/172458093', {'building': 'house'}
        ),
        'way/197031552': raw_entity(
            'way/197031552', {'building': 'house'}
        ),
        'way/197032921': raw_entity(
            'way/197032921', {'building': 'house'}
        ),
        'node/12009177621': raw_entity(
            'node/12009177621',
            {
                'shop': 'bookmaker',
                'name': 'Meridianbet',
                'addr:housenumber': 'Zgrada Celebica',
                'addr:city': 'Podgorica',
                'addr:postcode': '81000',
                'addr:street': 'Bulevar Pera Ćetkovića',
            },
            {'type': 'Point', 'coordinates': [19.2762081, 42.4354331]},
            version=3,
        ),
        'node/5924286686': raw_entity(
            'node/5924286686',
            {
                'addr:housenumber': '35',
                'addr:street': 'Bulevar Pera Ćetkovića',
                'check_date': '2025-06-13',
                'disused:amenity': 'fast_food',
                'name:en': 'Stari Buregdzinica Pizzeria',
                'phone': '067 011-112',
            },
            {'type': 'Point', 'coordinates': [19.2766619, 42.4352924]},
            version=2,
        ),
        'node/4616002891': raw_entity(
            'node/4616002891',
            {
                'addr:housenumber': '79',
                'addr:postcode': '81000',
                'addr:street': 'Slobode',
                'description': 'Najstarija poslastičara u gradu',
                'description:en': 'Oldest bakery in the town',
                'disused:shop': 'bakery',
                'internet_access': 'wlan',
                'name:en': 'Korzo',
                'name:sr': 'Korzo',
            },
            {'type': 'Point', 'coordinates': [19.2641545, 42.4427532]},
            version=4,
        ),
        'node/5485265732': raw_entity(
            'node/5485265732',
            {
                'shop': 'mobile_phone',
                'name': 'Crnogorski Telekom',
                'addr:housenumber': '75',
                'addr:city': 'Podgorica',
                'addr:postcode': '81000',
                'addr:street': 'Slobode',
            },
            {'type': 'Point', 'coordinates': [19.2641177, 42.4427041]},
            version=4,
        ),
        'node/2430543958': raw_entity(
            'node/2430543958',
            {
                'addr:city': 'Podgorica',
                'addr:housenumber': '30',
                'addr:postcode': '81000',
                'addr:street': 'Bulevar Stanka Dragojevića',
                'disused:shop': 'yes',
            },
            {'type': 'Point', 'coordinates': [19.26108, 42.4433197]},
            version=4,
        ),
    }
    return sources, raw_entities


def place_geometry_pair():
    polygon = {
        'type': 'Polygon',
        'coordinates': [[
            [19.1, 42.1], [19.2, 42.1], [19.2, 42.2], [19.1, 42.1],
        ]],
    }
    multipolygon = {
        'type': 'MultiPolygon',
        'coordinates': [[polygon['coordinates'][0]]],
    }
    return polygon, multipolygon


def place_source_features():
    return collection([
        feature(
            'way/10',
            {'type': 'Point', 'coordinates': [19.123456789, 42.234567891]},
            {
                'kind': 'hotel',
                'name': 'Hotel',
                'category': 'stay',
                'addr:street': 'Hotel Road',
            },
            version=4,
        ),
        feature(
            'way/11',
            {'type': 'Point', 'coordinates': [19.234567891, 42.345678912]},
            {
                'kind': 'playground',
                'name': 'Fuel Playground',
                'category': 'shops',
                'addr:street': 'Playground Road',
            },
            version=2,
        ),
        feature(
            'way/12',
            {'type': 'Point', 'coordinates': [19.345678912, 42.456789123]},
            {
                'kind': 'attraction',
                'name': 'Old Point Stand-in',
                'category': 'sights',
                'id': 'way/12',
                'visibilityLevel': 4,
                'standalone': True,
                'buildingEntityId': 'way/999',
                'addr:street': 'Area Road',
            },
            version=3,
        ),
    ])


def place_raw_entities(multipolygon):
    return {
        'way/10': raw_entity('way/10', {
            'tourism': 'hotel',
            'name': 'Hotel',
            'phone': '123',
            'addr:street': 'Hotel Road',
        }, version=4),
        'way/11': raw_entity('way/11', {
            'leisure': 'playground',
            'amenity': 'fuel',
            'shop': 'convenience',
            'name': 'Fuel Playground',
            'addr:street': 'Playground Road',
        }, version=2),
        'way/12': raw_entity('way/12', {
            'tourism': 'attraction',
            'name': 'Real Area',
            'name:en': 'Real Area',
            'contact:phone': '456',
            'addr:street': 'Area Road',
            'operator': 'Local Operator',
        }, multipolygon, version=3),
    }


def place_owner_sources(polygon):
    return {
        'buildings.geojson': {
            'way/10': feature('way/10', polygon, {
                'kind': 'building', 'building': 'hotel',
            }, version=4),
        },
        'green-areas.geojson': {
            'way/11': feature('way/11', polygon, {
                'kind': 'playground',
            }, version=2),
        },
    }


def known_green_owner_fixture():
    entity_id = 'way/383768698'
    second_entity_id = 'way/42'
    polygon, _ = place_geometry_pair()
    legacy_place = known_fuel_place_feature(entity_id)
    source_documents = building_green_owner_documents(
        entity_id, second_entity_id, polygon, legacy_place
    )
    raw_entities = building_green_owner_raw_entities(
        entity_id, second_entity_id
    )
    return source_documents, raw_entities, entity_id, second_entity_id


def known_fuel_place_feature(entity_id):
    return feature(
        entity_id,
        {'type': 'Point', 'coordinates': [19.25123456, 42.40123456]},
        {
            'kind': 'fuel',
            'name': 'Petrol',
            'category': 'shops',
            'id': entity_id,
            'visibilityLevel': 5,
            'buildingEntityId': entity_id,
            'addr:street': 'Bulevar Mitra Bakića',
            'opening_hours': '24/7',
            'phone': '+382 20 624 978',
            'website': 'https://www.petrol.eu/',
        },
        version=6,
    )


def building_green_owner_documents(
    entity_id, second_entity_id, polygon, legacy_place
):
    building = feature(
        entity_id,
        polygon,
        {'kind': 'building', 'building': 'yes', 'name': 'Petrol'},
        version=6,
    )
    second_building = feature(
        second_entity_id,
        polygon,
        {'kind': 'building', 'building': 'yes'},
        version=3,
    )
    green_area = feature(
        entity_id,
        polygon,
        {'kind': 'playground'},
        version=6,
    )
    second_green_area = feature(
        second_entity_id,
        polygon,
        {'kind': 'sports_centre'},
        version=3,
    )
    return {
        'buildings.geojson': collection([building, second_building]),
        'building-labels.geojson': collection([]),
        'building-entrances.geojson': collection([]),
        'settlements.geojson': collection([]),
        'settlement-areas.geojson': collection([]),
        'places.geojson': collection([legacy_place]),
        'land.geojson': collection([green_area, second_green_area]),
    }


def building_green_owner_raw_entities(entity_id, second_entity_id):
    raw_tags = {
        'building': 'yes',
        'leisure': 'playground',
        'amenity': 'fuel',
        'shop': 'convenience',
        'name': 'Petrol',
        'addr:street': 'Bulevar Mitra Bakića',
        'opening_hours': '24/7',
        'phone': '+382 20 624 978',
        'website': 'https://www.petrol.eu/',
    }
    second_tags = {'building': 'yes', 'leisure': 'sports_centre'}
    return {
        entity_id: raw_entity(entity_id, raw_tags, version=6),
        second_entity_id: raw_entity(
            second_entity_id, second_tags, version=3
        ),
    }
    return source_documents, raw_entities, entity_id, second_entity_id


def settlement_point_sources():
    return collection([
        feature(
            'node/20',
            {'type': 'Point', 'coordinates': [19.1, 42.1]},
            {
                'kind': 'settlement',
                'name': 'Point Name',
                'place': 'village',
                'population': 22,
                'municipality': 'ME-01',
                'rank': 'village',
                'source': 'OpenStreetMap',
            },
        ),
        feature(
            'node/21',
            {'type': 'Point', 'coordinates': [19.2, 42.2]},
            {
                'kind': 'settlement',
                'name': 'Unknown Population',
                'place': 'hamlet',
                'municipality': 'ME-01',
                'rank': 'village',
                'source': 'OpenStreetMap',
            },
        ),
    ])


def settlement_area_sources():
    return collection([
        feature(
            'relation/30',
            {
                'type': 'MultiPolygon',
                'coordinates': [[[[19, 42], [20, 42], [20, 43], [19, 42]]]],
            },
            {
                'kind': 'settlement-area',
                'name': 'Point Name',
                'settlementEntityId': 'node/20',
            },
            version=2,
        ),
        feature(
            'way/31',
            {
                'type': 'Polygon',
                'coordinates': [[[18, 42], [19, 42], [19, 43], [18, 42]]],
            },
            {'kind': 'settlement-area', 'name': 'Orphan Place'},
            version=3,
        ),
    ])


def settlement_raw_entities():
    return {
        'node/20': raw_entity('node/20', {
            'name': 'Point Name',
            'place': 'village', 'population': '22',
        }),
        'node/21': raw_entity('node/21', {
            'name': 'Unknown Population', 'place': 'hamlet',
        }),
        'relation/30': raw_entity('relation/30', {
            'name': 'Point Name',
            'name:en': 'English Point Name',
            'place': 'village',
        }, version=2),
        'way/31': raw_entity('way/31', {
            'name': 'Orphan Place', 'name:en': 'Orphan Place',
            'place': 'hamlet',
        }, version=3),
    }


def write_tiny_pbf(pbf_path, way_tag_overrides=None):
    way_tag_overrides = way_tag_overrides or {}
    header = osmium.io.Header()
    header.add_box(osmium.osm.Box(19, 42, 20, 43))
    with osmium.SimpleWriter(str(pbf_path), header=header) as writer:
        writer.add_node(Node(
            id=1,
            version=3,
            location=(19.25, 42.25),
            tags={'amenity': 'cafe', 'name': 'Point Cafe'},
        ))
        writer.add_node(Node(
            id=10963657727,
            version=1,
            location=(19.2690573, 42.4318549),
            tags={'entrance': 'yes'},
        ))
        writer.add_node(Node(
            id=4,
            version=7,
            location=(19.4, 42.4),
            tags={'addr:housenumber': '12', 'addr:city': 'Podgorica'},
        ))
        writer.add_node(Node(id=30, version=1, location=(19.3, 42.4)))
        writer.add_node(Node(id=31, version=1, location=(19.4, 42.4)))
        ring = [
            (19.1, 42.1), (19.2, 42.1),
            (19.2, 42.2),
        ]
        for node_id, location in enumerate(ring, start=10):
            writer.add_node(Node(id=node_id, version=1, location=location))
        writer.add_way(Way(
            id=20,
            version=5,
            nodes=[10, 11, 12, 10],
            tags={
                'tourism': 'attraction',
                'name': 'Area POI',
                **way_tag_overrides.get(20, {}),
            },
        ))
        writer.add_way(Way(
            id=1180463529,
            version=3,
            nodes=[10963657727, 30],
            tags={
                'highway': 'footway',
                'tunnel': 'building_passage',
            },
        ))
        writer.add_way(Way(
            id=1180463531,
            version=2,
            nodes=[10963657727, 31],
            tags={'highway': 'footway'},
        ))


def settlement_metadata_documents():
    point_geometry = {'type': 'Point', 'coordinates': [19.1, 42.1]}
    area_geometry = {
        'type': 'Polygon',
        'coordinates': [[[19, 42], [20, 42], [20, 43], [19, 42]]],
    }
    points = collection([
        feature('node/40', point_geometry, {
            'kind': 'settlement',
            'name': 'Point Owner',
            'place': 'village',
            'capital': 'yes',
            'admin_level': 6,
            'wikidata': 'Q40',
        }),
        feature('node/41', point_geometry, {
            'kind': 'settlement', 'name': 'Area Owner', 'place': 'town',
        }),
    ])
    areas = collection([
        feature('relation/50', area_geometry, {
            'kind': 'settlement-area',
            'name': 'Point Owner',
            'place': 'village',
            'capital': 'no',
            'admin_level': 8,
            'wikidata': 'Q50',
            'settlementEntityId': 'node/40',
        }, version=2),
        feature('relation/51', area_geometry, {
            'kind': 'settlement-area',
            'name': 'Area Owner',
            'place': 'town',
            'capital': 'yes',
            'admin_level': 4,
            'wikidata': 'Q51',
            'settlementEntityId': 'node/41',
        }, version=3),
        feature('way/52', area_geometry, {
            'kind': 'settlement-area',
            'name': 'Area Only',
            'place': 'hamlet',
            'capital': 'yes',
            'admin_level': 6,
            'wikidata': 'Q52',
        }, version=4),
    ])
    return points, areas


def settlement_metadata_raw_entities():
    return {
        'node/40': raw_entity('node/40', {
            'name': 'Point Owner',
            'place': 'village',
            'capital': 'yes',
            'admin_level': '6',
            'wikidata': 'Q40',
        }),
        'node/41': raw_entity('node/41', {
            'name': 'Area Owner', 'place': 'town',
        }),
        'relation/50': raw_entity('relation/50', {
            'name': 'Point Owner',
            'place': 'village',
            'capital': 'no',
            'admin_level': '8',
            'wikidata': 'Q50',
        }, version=2),
        'relation/51': raw_entity('relation/51', {
            'name': 'Area Owner',
            'place': 'town',
            'capital': 'yes',
            'admin_level': '4',
            'wikidata': 'Q51',
        }, version=3),
        'way/52': raw_entity('way/52', {
            'name': 'Area Only',
            'place': 'hamlet',
            'capital': 'yes',
            'admin_level': '6',
            'wikidata': 'Q52',
        }, version=4),
    }


class CanonicalEntitiesTest(unittest.TestCase):
    def test_address_sources_keep_facts_on_their_raw_identity_owners(self):
        sources, raw_entities = building_address_sources()

        candidates, report = normalize_reviewed_entities(sources, raw_entities)

        building_features = candidates['buildings.geojson']['features']
        buildings_by_id = {
            item['properties']['entityId']: item for item in building_features
        }
        building = buildings_by_id['way/1']
        self.assertNotIn('addr:housenumber', building['properties'])
        self.assertEqual(building['properties']['labelPoint'], [19.25, 42.45])

        address = buildings_by_id['node/5']
        self.assertEqual(address['properties']['kind'], 'address')
        self.assertEqual(address['geometry']['coordinates'], [19.26, 42.44])
        self.assertEqual(address['properties']['entityVersion'], 5)
        self.assertEqual(address['properties']['addr:housenumber'], '13')
        self.assertEqual(address['properties']['addr:city'], 'Podgorica')
        self.assertEqual(address['properties']['addr:postcode'], '81000')
        self.assertEqual(address['properties']['addr:flats'], '4-6')
        self.assertEqual(address['properties']['addr:floor'], '2')
        self.assertEqual(address['properties']['buildingEntityId'], 'way/1')
        self.assertNotIn('addr:streetEntityId', address['properties'])
        self.assertNotIn('addr:street', address['properties'])
        self.assertNotIn('disused:shop', address['properties'])
        self.assertNotIn('labelPoint', address['properties'])
        self.assertNotIn('iconPoint', address['properties'])

        entrance = buildings_by_id['node/2']
        self.assertEqual(entrance['properties']['kind'], 'entrance')
        self.assertEqual(entrance['properties']['addr:housenumber'], '2')
        self.assertEqual(entrance['properties']['addr:city'], 'Podgorica')
        self.assertEqual(entrance['properties']['addr:postcode'], '81000')

        places_by_id = {
            item['properties']['entityId']: item
            for item in candidates['places.geojson']['features']
        }
        new_poi = places_by_id['node/4']
        self.assertEqual(new_poi['properties']['kind'], 'place')
        self.assertEqual(new_poi['properties']['name'], 'Corner Cafe')
        self.assertEqual(new_poi['properties']['amenity'], 'cafe')
        self.assertEqual(new_poi['geometry']['coordinates'], [19.24, 42.45])
        self.assertEqual(new_poi['properties']['addr:housenumber'], '12')
        existing_place = places_by_id['node/10125015318']
        self.assertEqual(existing_place['properties']['addr:housenumber'], '18')
        self.assertEqual(existing_place['properties']['addr:city'], 'Podgorica')
        self.assertEqual(existing_place['properties']['addr:postcode'], '81000')

        output_owner_ids = [
            item['properties']['entityId']
            for document in candidates.values()
            for item in document['features']
        ]
        self.assertEqual(output_owner_ids.count('node/2'), 1)
        self.assertEqual(output_owner_ids.count('node/4'), 1)
        self.assertEqual(output_owner_ids.count('node/5'), 1)
        self.assertEqual(output_owner_ids.count('node/10125015318'), 1)

        retired_aggregate = report['retiredAddressAggregates'][0]
        self.assertEqual(retired_aggregate['entityId'], 'way/1')
        self.assertEqual(retired_aggregate['value'], '12; 13; 18; 2')
        self.assertEqual(
            {
                (source['entityId'], source['entityVersion'], source['number'])
                for source in retired_aggregate['sourceAddresses']
            },
            {
                ('node/2', 2, '2'),
                ('node/4', 4, '12'),
                ('node/5', 5, '13'),
                ('node/10125015318', 2, '18'),
            },
        )
        association = next(
            item for item in report['addressBuildingAssociationAnnotations']
            if item['entityId'] == 'node/5'
        )
        self.assertEqual(association['buildingEntityId'], 'way/1')
        self.assertIn('legacy', association['evidence'].lower())
        self.assertIn({
            'sourceFile': 'pinned-pbf',
            'entityId': 'node/5',
            'field': 'addr:street',
            'value': 'Address Street',
        }, report['unmappedSourceFacts'])
        self.assertEqual(report['conflicts'], [])

    def test_audited_disused_nodes_stay_address_points_with_provenance(self):
        sources, raw_entities = disused_address_owner_sources()
        address_buildings = {
            'node/2430543958': 'way/197032921',
            'node/4616002891': 'way/197031552',
            'node/5924286686': 'way/172458093',
        }

        candidates, report = normalize_reviewed_entities(sources, raw_entities)

        building_features = candidates['buildings.geojson']['features']
        address_features = {
            item['properties']['entityId']: item
            for item in building_features
            if item['properties']['kind'] == 'address'
        }
        self.assertEqual(set(address_features), set(address_buildings))
        for entity_id, building_id in address_buildings.items():
            address = address_features[entity_id]
            source = raw_entities[entity_id]
            self.assertEqual(address['geometry'], source['geometry'])
            self.assertEqual(
                address['properties']['entityVersion'],
                source['entityVersion'],
            )
            self.assertEqual(
                address['properties']['addr:housenumber'],
                source['tags']['addr:housenumber'],
            )
            self.assertEqual(
                address['properties']['buildingEntityId'], building_id
            )
            self.assertEqual(
                address['properties']['sourceMemberships'],
                [{
                    'sourceEntityId': entity_id,
                    'sourceEntityVersion': source['entityVersion'],
                }],
            )
            self.assertNotIn('addr:street', address['properties'])
            self.assertFalse(any(
                key.startswith('disused:') for key in address['properties']
            ))

        place_features = {
            item['properties']['entityId']: item
            for item in candidates['places.geojson']['features']
        }
        self.assertEqual(
            place_features['node/12009177621']['properties']['addr:city'],
            'Podgorica',
        )
        self.assertEqual(
            place_features['node/12009177621']['properties']['addr:postcode'],
            '81000',
        )
        self.assertEqual(
            place_features['node/5485265732']['properties']['addr:city'],
            'Podgorica',
        )
        self.assertEqual(
            place_features['node/5485265732']['properties']['addr:postcode'],
            '81000',
        )

        unmapped_facts = {
            (fact['entityId'], fact['field'], fact['value'])
            for fact in report['unmappedSourceFacts']
        }
        self.assertTrue({
            ('node/2430543958', 'disused:shop', 'yes'),
            ('node/4616002891', 'disused:shop', 'bakery'),
            ('node/5924286686', 'disused:amenity', 'fast_food'),
        }.issubset(unmapped_facts))
        self.assertEqual(report['summary']['buildings']['addressPoints'], 3)
        self.assertEqual(report['conflicts'], [])

    def test_address_street_ids_require_explicit_bindings(self):
        sources, raw_entities = building_address_sources()

        candidates, report = normalize_reviewed_entities(
            sources,
            raw_entities,
            address_street_bindings={'node/5': 'way/90'},
        )

        address = next(
            item for item in candidates['buildings.geojson']['features']
            if item['properties']['entityId'] == 'node/5'
        )
        self.assertEqual(address['properties']['addr:streetEntityId'], 'way/90')
        unresolved_ids = {
            item['entityId'] for item in report['unresolvedAddressStreetNames']
        }
        self.assertEqual(
            unresolved_ids,
            {'node/2', 'node/4', 'node/10125015318'},
        )
        self.assertIn(
            {
                'entityId': 'node/5',
                'streetEntityId': 'way/90',
                'evidence': 'caller-reviewed keyed ID mapping; no street-text join',
            },
            report['addressStreetBindingAnnotations'],
        )
        self.assertNotIn(
            'node/5',
            {blocker['entityId'] for blocker in report['adoptionBlockers']},
        )

    def test_unnamed_role_places_keep_supported_address_and_localized_facts(self):
        sources, raw_entities = unnamed_poi_address_sources()

        candidates, report = normalize_reviewed_entities(sources, raw_entities)

        places_by_id = {
            item['properties']['entityId']: item
            for item in candidates['places.geojson']['features']
        }
        laundry = places_by_id['node/12888259962']
        self.assertEqual(laundry['properties']['shop'], 'laundry')
        self.assertEqual(laundry['properties']['addr:housenumber'], '24')
        self.assertEqual(
            laundry['properties']['opening_hours'], 'Mo-Su 08:00-20:00'
        )
        self.assertNotIn('name', laundry['properties'])

        dentist = places_by_id['node/5209068321']
        self.assertEqual(dentist['properties']['amenity'], 'dentist')
        self.assertEqual(dentist['properties']['healthcare'], 'dentist')
        self.assertEqual(dentist['properties']['addr:housenumber'], '21')
        self.assertEqual(dentist['properties']['addr:postcode'], '81000')
        self.assertNotIn('name', dentist['properties'])

        cafe = places_by_id['node/11445836869']
        self.assertEqual(cafe['properties']['amenity'], 'cafe')
        self.assertEqual(
            cafe['properties']['name:en'],
            'Gloria Jean’s Coffee Podgorica',
        )
        self.assertEqual(cafe['properties']['addr:housenumber'], '13')
        self.assertEqual(cafe['properties']['addr:postcode'], '81000')
        self.assertNotIn('name', cafe['properties'])

        apartment = places_by_id['node/6898846885']
        self.assertEqual(apartment['properties']['tourism'], 'apartment')
        self.assertEqual(apartment['properties']['addr:housenumber'], '13')
        self.assertNotIn('name', apartment['properties'])

        unresolved_street_ids = {
            item['entityId'] for item in report['unresolvedAddressStreetNames']
        }
        self.assertEqual(
            unresolved_street_ids,
            {
                'node/11445836869',
                'node/5209068321',
                'node/6898846885',
            },
        )
        self.assertEqual(len(report['adoptionBlockers']), 3)
        self.assertEqual(report['conflicts'], [])

    def test_blank_primary_name_is_reported_without_emitting_an_empty_fact(self):
        sources, raw_entities = unnamed_poi_address_sources()
        raw_entities['node/12888259962']['tags']['name'] = '   '

        candidates, report = normalize_reviewed_entities(sources, raw_entities)

        laundry = next(
            item for item in candidates['places.geojson']['features']
            if item['properties']['entityId'] == 'node/12888259962'
        )
        self.assertNotIn('name', laundry['properties'])
        self.assertTrue(any(
            conflict['entityId'] == 'node/12888259962'
            and conflict['category'] == 'fact'
            and conflict.get('field') == 'name'
            for conflict in report['conflicts']
        ))

    def test_missing_address_source_identity_refuses_candidate_write(self):
        sources, raw_entities = building_address_sources()
        del raw_entities['node/5']

        candidates, report = normalize_reviewed_entities(sources, raw_entities)

        self.assertTrue(any(
            conflict['entityId'] == 'node/5'
            and conflict['category'] == 'identity'
            for conflict in report['conflicts']
        ))
        self.assertFalse(any(
            item['properties']['entityId'] == 'node/5'
            for item in candidates['buildings.geojson']['features']
        ))
        with tempfile.TemporaryDirectory() as temporary_directory:
            destination = Path(temporary_directory) / 'candidate-stage'
            with self.assertRaises(EntityNormalizationError):
                write_entity_candidates(candidates, report, destination)
            self.assertFalse(destination.exists())

    def test_address_source_inventory_uses_raw_ids_and_geometry(self):
        sources, _ = building_address_sources()
        direct_building = building_owner_feature()
        direct_building['properties']['entityId'] = 'way/8'
        direct_building['properties']['addr:housenumber'] = '99'
        direct_label = building_label_feature()
        direct_label['properties']['entityId'] = 'way/8'
        direct_label['properties']['addr:housenumber'] = '99'
        direct_label['properties']['address_sources'] = ['node/8']
        sources['buildings.geojson']['features'].append(direct_building)
        sources['building-labels.geojson']['features'].append(direct_label)

        inventory = canonical_entities._pbf_inventory(sources)

        self.assertEqual(
            inventory['buildingAddressSources'],
            {'node/2', 'node/4', 'node/5', 'node/10125015318'},
        )
        with tempfile.TemporaryDirectory() as temporary_directory:
            pbf_path = Path(temporary_directory) / 'tiny.osm.pbf'
            write_tiny_pbf(pbf_path)
            raw_entities = collect_reviewed_pbf_inventory(
                pbf_path,
                {'buildingAddressSources': {'node/4'}},
                geometry_ids={'node/4'},
            )

        source = raw_entities['node/4']
        self.assertEqual(source['entityVersion'], 7)
        self.assertEqual(source['tags']['addr:housenumber'], '12')
        self.assertEqual(source['geometry']['coordinates'], [19.4, 42.4])

    def test_buildings_keep_stored_placement_and_dedupe_entrances(self):
        normalized, report = normalize_buildings(
            collection([building_owner_feature()]),
            collection([building_label_feature()]),
            building_entrance_sources(),
            building_raw_entities(),
        )

        by_id = {
            item['properties']['entityId']: item
            for item in normalized['features']
        }
        owner = by_id['way/1']['properties']
        self.assertEqual(owner['labelPoint'], [0.25, 0.75])
        self.assertNotIn('addr:housenumber', owner)
        self.assertNotIn('osm_id', owner)
        self.assertNotIn('addr:street', owner)
        self.assertNotIn('addr:streetEntityId', owner)
        self.assertNotIn('addr:streetEntityIds', owner)
        self.assertNotIn('footprintIndex', owner)
        self.assertEqual(len(normalized['features']), 3)
        self.assertEqual(by_id['node/2']['properties']['buildingEntityId'], 'way/1')
        self.assertEqual(by_id['node/3']['properties']['nohousenumber'], 'yes')
        self.assertEqual(
            by_id['node/2']['geometry']['coordinates'], [0.5, 0.5]
        )
        self.assertEqual(by_id['node/2']['properties']['sourceMemberships'], [{
            'sourceEntityId': 'node/2',
            'sourceEntityVersion': 1,
        }])
        self.assertEqual(report['entranceCopiesCollapsed'], 1)
        self.assertEqual(
            report['legacyPlacementProvenance']['labelPoint']['meaning'],
            'reviewed label placement annotation, not upstream OSM '
            'point geometry',
        )

    def test_building_number_is_deduplicated_only_for_matching_footprint_fact(self):
        building = building_owner_feature()
        building['properties']['addr:housenumber'] = '1'
        label = building_label_feature()
        label['properties']['addr:housenumber'] = '1'
        label['properties']['building_number'] = '1'
        raw_entities = building_raw_entities()
        raw_entities['way/1']['tags']['addr:housenumber'] = '1'
        entrances = building_entrance_sources()
        entrances['features'][0]['properties']['addr:housenumber'] = '2'
        raw_entities['node/2']['tags']['addr:housenumber'] = '2'

        normalized, report = normalize_buildings(
            collection([building]),
            collection([label]),
            entrances,
            raw_entities,
        )

        owner = next(
            item['properties']
            for item in normalized['features']
            if item['properties']['entityId'] == 'way/1'
        )
        self.assertEqual(owner['addr:housenumber'], '1')
        self.assertNotIn('building_number', owner)
        entrance = next(
            item['properties']
            for item in normalized['features']
            if item['properties']['entityId'] == 'node/2'
        )
        self.assertEqual(entrance['addr:housenumber'], '2')
        self.assertEqual(report['deduplicatedSourceFacts'], [{
            'sourceFile': 'building-labels.geojson',
            'entityId': 'way/1',
            'field': 'building_number',
            'targetField': 'addr:housenumber',
            'value': '1',
            'reason': (
                'same-ID footprint already owns the raw addr:housenumber'
            ),
        }])
        self.assertNotIn(
            'building_number',
            {fact['field'] for fact in report['unmappedSourceFacts']},
        )
        label['properties']['building_number'] = '2'
        _, mismatch_report = normalize_buildings(
            collection([building]),
            collection([label]),
            entrances,
            raw_entities,
        )
        mismatch = next(
            conflict for conflict in mismatch_report['conflicts']
            if conflict.get('field') == 'building_number'
        )
        self.assertEqual(mismatch['labelValue'], '2')
        self.assertEqual(mismatch['rawFootprintValue'], '1')
        self.assertEqual(mismatch['ownerValue'], '1')

    def test_audited_road_entrance_is_transferred_without_building_parent(self):
        entity_id = 'node/10963657727'
        position = [19.2690573, 42.4318549]
        entrance = feature(
            entity_id,
            {'type': 'Point', 'coordinates': position},
            {
                'kind': 'entrance',
                'buildingEntityId': 'way/211159790',
                'entrance': 'yes',
            },
            version=2,
        )
        raw_tags = {
            'entrance': 'yes',
            'highway': 'footway',
        }

        normalized, report = normalize_buildings(
            collection([]),
            collection([]),
            collection([entrance]),
            {
                entity_id: raw_entity(
                    entity_id,
                    raw_tags,
                    {'type': 'Point', 'coordinates': position},
                    version=2,
                ),
            },
        )

        self.assertEqual(normalized['features'], [])
        self.assertEqual(report['entranceCount'], 0)
        self.assertEqual(report['reviewedEntranceAssociationCount'], 1)
        transfer = report['roadNodeFactTransfers'][0]
        self.assertEqual(transfer['task'], '650')
        self.assertEqual(transfer['entityId'], entity_id)
        self.assertEqual(transfer['geometry']['coordinates'], position)
        self.assertEqual(transfer['sourceTags'], raw_tags)
        self.assertEqual(transfer['ownerProperties']['kind'], 'junction')
        self.assertEqual(transfer['ownerProperties']['entrance'], 'yes')
        self.assertNotIn('level', transfer['ownerProperties'])
        self.assertEqual(transfer['retiredBuildingEntityId'], 'way/211159790')
        self.assertEqual(transfer['sourceMemberships'], [{
            'sourceEntityId': entity_id,
            'sourceEntityVersion': 2,
        }])
        self.assertNotIn('buildingEntityId', transfer)
        self.assertEqual(report['conflicts'], [])

    def test_places_keep_raw_area_geometry_and_transfer_host_roles(self):
        polygon, multipolygon = place_geometry_pair()
        normalized, transfers, report = normalize_places(
            place_source_features(),
            place_raw_entities(multipolygon),
            place_owner_sources(polygon),
        )

        self.assertEqual(len(normalized['features']), 1)
        place = normalized['features'][0]
        self.assertEqual(place['geometry'], multipolygon)
        self.assertEqual(place['properties']['kind'], 'place')
        self.assertEqual(place['properties']['tourism'], 'attraction')
        self.assertEqual(place['properties']['phone'], '456')
        self.assertNotIn('addr:street', place['properties'])
        self.assertNotIn('operator', place['properties'])
        self.assertEqual(place['properties']['sourceMemberships'], [{
            'sourceEntityId': 'way/12',
            'sourceEntityVersion': 3,
        }])
        for retired_key in (
            'id', 'category', 'visibilityLevel', 'standalone',
            'buildingEntityId',
        ):
            self.assertNotIn(retired_key, place['properties'])
        self.assertEqual(
            transfers['buildings.geojson']['way/10']['tourism'], 'hotel'
        )
        self.assertEqual(
            transfers['buildings.geojson']['way/10']['iconPoint'],
            [19.123457, 42.234568],
        )
        self.assertEqual(
            transfers['buildings.geojson']['way/10']['phone'], '123'
        )
        self.assertNotIn(
            'addr:street', transfers['buildings.geojson']['way/10']
        )
        self.assertEqual(
            transfers['green-areas.geojson']['way/11'],
            {
                'amenity': 'fuel',
                'shop': 'convenience',
                'name': 'Fuel Playground',
                'iconPoint': [19.234568, 42.345679],
            },
        )
        self.assertEqual(
            place['properties']['iconPoint'], [19.345679, 42.456789]
        )
        self.assertEqual(place['geometry'], multipolygon)
        self.assertIn(
            {'sourceFile': 'places.geojson', 'entityId': 'way/10',
             'field': 'addr:street', 'value': 'Hotel Road'},
            report['unmappedSourceFacts'],
        )
        self.assertIn(
            {'sourceFile': 'pinned-pbf', 'entityId': 'way/12',
             'field': 'addr:street', 'value': 'Area Road'},
            report['unmappedSourceFacts'],
        )
        self.assertIn(
            {'sourceFile': 'pinned-pbf', 'entityId': 'way/12',
             'field': 'operator', 'value': 'Local Operator'},
            report['unmappedSourceFacts'],
        )
        self.assertEqual(report['hostOwnedPlaces'], 2)

    def test_poi_linked_inside_building_keeps_its_point_identity(self):
        entity_id = 'node/13'
        reviewed_point = {'type': 'Point', 'coordinates': [0.5, 0.5]}
        building_owner = building_owner_feature()
        place = feature(
            entity_id,
            reviewed_point,
            {
                'amenity': 'cafe',
                'name': 'Inside Cafe',
                'buildingEntityId': 'way/1',
            },
            version=5,
        )
        raw_entities = {
            entity_id: raw_entity(
                entity_id,
                {'amenity': 'cafe', 'name': 'Inside Cafe'},
                reviewed_point,
                version=5,
            ),
        }

        normalized, transfers, report = normalize_places(
            collection([place]),
            raw_entities,
            {'buildings.geojson': collection([building_owner])},
        )

        self.assertEqual(normalized['features'][0]['geometry'], reviewed_point)
        self.assertEqual(
            normalized['features'][0]['properties']['entityId'], entity_id
        )
        self.assertNotIn(
            'iconPoint', normalized['features'][0]['properties']
        )
        self.assertEqual(transfers, {})
        self.assertNotIn('iconPoint', building_owner['properties'])
        self.assertEqual(report['conflicts'], [])

    def test_settlements_keep_declared_areas_and_area_only_records(self):
        normalized, report = normalize_settlements(
            settlement_point_sources(),
            settlement_area_sources(),
            settlement_raw_entities(),
        )

        by_id = {
            item['properties']['entityId']: item
            for item in normalized['features']
        }
        point_properties = by_id['node/20']['properties']
        self.assertEqual(point_properties['population'], 22)
        self.assertEqual(point_properties['name:en'], 'English Point Name')
        self.assertEqual(point_properties['sourceMemberships'], [{
            'sourceEntityId': 'node/20',
            'sourceEntityVersion': 1,
        }, {
            'sourceEntityId': 'relation/30',
            'sourceEntityVersion': 2,
        }])
        self.assertNotIn('municipality', point_properties)
        self.assertNotIn('rank', point_properties)
        self.assertNotIn('population', by_id['node/21']['properties'])
        linked_properties = by_id['relation/30']['properties']
        self.assertEqual(linked_properties['kind'], 'settlement-area')
        self.assertEqual(linked_properties['settlementEntityId'], 'node/20')
        self.assertNotIn('name', linked_properties)
        self.assertNotIn('name:en', linked_properties)
        self.assertEqual(report['areaFactTransfers'], [{
            'areaEntityId': 'relation/30',
            'settlementEntityId': 'node/20',
            'properties': {'name:en': 'English Point Name'},
        }])
        self.assertEqual(report['untransferredAreaFacts'], [{
            'areaEntityId': 'relation/30',
            'settlementEntityId': 'node/20',
            'field': 'name',
            'value': 'Point Name',
            'reason': (
                'linked settlement point already owns this field; '
                'values were not compared'
            ),
        }, {
            'areaEntityId': 'relation/30',
            'settlementEntityId': 'node/20',
            'field': 'place',
            'value': 'village',
            'reason': (
                'linked settlement point already owns this field; '
                'values were not compared'
            ),
        }])
        orphan_properties = by_id['way/31']['properties']
        self.assertEqual(orphan_properties['kind'], 'settlement')
        self.assertEqual(orphan_properties['name'], 'Orphan Place')
        self.assertEqual(orphan_properties['place'], 'hamlet')
        self.assertNotIn('population', orphan_properties)
        self.assertEqual(report['areaOnlySettlements'], 1)

    def test_settlement_metadata_stays_with_explicit_settlement_owner(self):
        points, areas = settlement_metadata_documents()
        normalized, report = normalize_settlements(
            points, areas, settlement_metadata_raw_entities()
        )
        by_id = {
            item['properties']['entityId']: item['properties']
            for item in normalized['features']
        }
        expected_facts = {
            'node/40': {'capital': 'yes', 'admin_level': 6, 'wikidata': 'Q40'},
            'node/41': {'capital': 'yes', 'admin_level': 4, 'wikidata': 'Q51'},
            'way/52': {'capital': 'yes', 'admin_level': 6, 'wikidata': 'Q52'},
        }
        for entity_id, expected in expected_facts.items():
            actual = {field: by_id[entity_id][field] for field in expected}
            self.assertEqual(actual, expected)
        for area_id in ('relation/50', 'relation/51'):
            self.assertFalse(
                {'capital', 'admin_level', 'wikidata'} & by_id[area_id].keys()
            )
        self.assertEqual(report['areaFactTransfers'], [{
            'areaEntityId': 'relation/51',
            'settlementEntityId': 'node/41',
            'properties': {
                'capital': 'yes', 'admin_level': 4, 'wikidata': 'Q51',
            },
        }])
        self.assertEqual(report['conflicts'], [])

    def test_geometry_conflict_does_not_change_candidate_destination(self):
        place = feature(
            'way/40',
            {'type': 'Point', 'coordinates': [0.5, 0.5]},
            {'kind': 'cafe', 'name': 'Cafe'},
            version=2,
        )
        raw_entities = {
            'way/40': raw_entity(
                'way/40',
                {'amenity': 'cafe', 'name': 'Cafe'},
                {
                    'type': 'LineString',
                    'coordinates': [[0, 0], [1, 1]],
                },
                version=2,
            ),
        }
        normalized, _, report = normalize_places(
            collection([place]), raw_entities, {}
        )
        self.assertEqual(report['conflicts'][0]['category'], 'geometry')
        with tempfile.TemporaryDirectory() as temporary_directory:
            destination = Path(temporary_directory) / 'stage'
            destination.mkdir()
            marker = destination / 'preserve.txt'
            marker.write_text('leave unchanged', encoding='utf-8')

            with self.assertRaises(EntityNormalizationError):
                write_entity_candidates(
                    {'places.geojson': normalized}, report, destination
                )

            self.assertEqual(marker.read_text(encoding='utf-8'), 'leave unchanged')
            self.assertEqual(sorted(path.name for path in destination.iterdir()), [
                'preserve.txt',
            ])

    def test_candidate_writer_stages_documents_and_report_under_tmp(self):
        candidate = collection([])
        report = {'conflicts': []}
        with tempfile.TemporaryDirectory() as temporary_directory:
            destination = Path(temporary_directory) / 'stage'

            paths = write_entity_candidates(
                {'places.geojson': candidate}, report, destination
            )

            self.assertEqual(paths['documents'], [
                str(destination / 'places.geojson'),
            ])
            self.assertEqual(
                json.loads((destination / 'places.geojson').read_text()),
                candidate,
            )
            written_report = json.loads(
                (destination / 'entity-normalization-report.json').read_text()
            )
            self.assertEqual(written_report['conflicts'], [])

    def test_multiple_owner_identity_keeps_source_facts_in_conflict(self):
        place = feature(
            'way/41',
            {'type': 'Point', 'coordinates': [0.5, 0.5]},
            {'kind': 'fuel', 'name': 'Petrol'},
            version=6,
        )
        owner = feature(
            'way/41',
            {'type': 'Polygon', 'coordinates': []},
            {'kind': 'building'},
            version=6,
        )
        raw_tags = {
            'building': 'no',
            'leisure': 'playground',
            'amenity': 'fuel',
            'shop': 'convenience',
            'name': 'Petrol',
        }

        normalized, transfers, report = normalize_places(
            collection([place]),
            {
                'way/41': raw_entity(
                    'way/41',
                    raw_tags,
                    {'type': 'Point', 'coordinates': [0.5, 0.5]},
                    version=6,
                ),
            },
            {
                'buildings.geojson': {'way/41': owner},
                'green-areas.geojson': {'way/41': owner},
            },
        )

        conflict = report['conflicts'][0]
        self.assertEqual(conflict['category'], 'identity')
        self.assertEqual(conflict['ownerTargets'], [
            'buildings.geojson', 'green-areas.geojson',
        ])
        self.assertEqual(conflict['sourceTags'], raw_tags)
        self.assertEqual(conflict['candidateFacts']['amenity'], 'fuel')
        self.assertEqual(conflict['candidateFacts']['shop'], 'convenience')
        self.assertEqual(normalized['features'], [])
        self.assertEqual(transfers, {})

    def test_building_green_overlaps_keep_one_building_owner(self):
        sources, raw_entities, entity_id, second_entity_id = (
            known_green_owner_fixture()
        )

        candidates, report = normalize_reviewed_entities(sources, raw_entities)

        self.assertEqual(candidates['places.geojson']['features'], [])
        buildings_by_id = {
            feature_value['properties']['entityId']: feature_value
            for feature_value in candidates['buildings.geojson']['features']
        }
        self.assertEqual(set(buildings_by_id), {entity_id, second_entity_id})
        self.assertEqual(
            buildings_by_id[entity_id]['properties']['leisure'], 'playground'
        )
        self.assertEqual(
            buildings_by_id[entity_id]['properties']['amenity'], 'fuel'
        )
        self.assertEqual(
            buildings_by_id[entity_id]['properties']['iconPoint'],
            [19.251235, 42.401235],
        )
        self.assertEqual(
            buildings_by_id[entity_id]['properties']['shop'], 'convenience'
        )
        self.assertEqual(
            buildings_by_id[second_entity_id]['properties']['leisure'],
            'sports_centre',
        )
        self.assertNotIn(
            'iconPoint', buildings_by_id[second_entity_id]['properties']
        )
        transfer = report['ownerFactTransfers'][0]
        self.assertEqual(transfer['targetCollection'], 'buildings.geojson')
        self.assertEqual(transfer['entityId'], entity_id)
        self.assertEqual(transfer['properties']['amenity'], 'fuel')
        self.assertEqual(transfer['properties']['shop'], 'convenience')
        self.assertNotIn('addr:street', transfer['properties'])
        self.assertIn(
            {
                'sourceFile': 'places.geojson',
                'entityId': entity_id,
                'field': 'addr:street',
                'value': 'Bulevar Mitra Bakića',
            },
            report['unmappedSourceFacts'],
        )
        self.assertEqual(report['excludedBuildingOwnerIds'], [])
        self.assertEqual(
            report['excludedGreenOwnerIds'], [entity_id, second_entity_id]
        )
        resolutions = report['resolvedOwnerCollisions']
        self.assertEqual(len(resolutions), 2)
        self.assertEqual(
            {item['target'] for item in resolutions}, {'buildings.geojson'}
        )
        self.assertEqual(
            {item['entityId'] for item in resolutions},
            {entity_id, second_entity_id},
        )
        self.assertEqual(report['conflicts'], [])
        self.assertEqual(report['iconPointsFromReviewedPoints'], 1)
        self.assertEqual(report['ownersWithRolesButNoReviewedPoint'], 1)

    def test_non_osm_place_identity_is_preserved_without_fake_membership(self):
        version = 'sha256:' + 'a' * 64
        place = feature(
            'ne:reviewed-place',
            {'type': 'Point', 'coordinates': [19.25, 42.4]},
            {
                'kind': 'place',
                'name': 'Reviewed Place',
                'amenity': 'cafe',
            },
            version=version,
        )

        normalized, transfers, report = normalize_places(
            collection([place]), {}, {}
        )

        result = normalized['features'][0]
        self.assertEqual(result['properties']['entityId'], 'ne:reviewed-place')
        self.assertEqual(result['properties']['entityVersion'], version)
        self.assertEqual(result['properties']['sourceMemberships'], [])
        self.assertEqual(result['geometry'], place['geometry'])
        self.assertEqual(transfers, {})
        self.assertEqual(report['conflicts'], [])

    def test_pbf_inventory_uses_exact_ids_and_preserves_area_geometry(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            pbf_path = Path(temporary_directory) / 'tiny.osm.pbf'
            write_tiny_pbf(pbf_path)

            entities = collect_reviewed_pbf_inventory(
                pbf_path,
                {
                    'places': {'node/1', 'way/20'},
                    'buildings': {'node/10963657727'},
                    'roadNodeAudit': {
                        'way/1180463529', 'way/1180463531',
                    },
                },
                geometry_ids={
                    'node/1', 'node/10963657727', 'way/20',
                },
            )

        self.assertEqual(entities['node/1']['entityVersion'], 3)
        self.assertEqual(entities['node/1']['geometry']['type'], 'Point')
        self.assertEqual(entities['node/1']['tags']['amenity'], 'cafe')
        self.assertEqual(entities['way/20']['entityVersion'], 5)
        self.assertIn(
            entities['way/20']['geometry']['type'],
            ('Polygon', 'MultiPolygon'),
        )
        self.assertEqual(entities['way/20']['tags']['tourism'], 'attraction')
        self.assertEqual(
            entities['node/10963657727']['geometry']['coordinates'],
            [19.2690573, 42.4318549],
        )
        audited_way = entities['way/1180463529']
        self.assertEqual(audited_way['entityVersion'], 3)
        self.assertIn('node/10963657727', audited_way['nodeRefs'])
        self.assertEqual(
            audited_way['tags']['tunnel'], 'building_passage'
        )
        self.assertEqual(entities['way/1180463531']['entityVersion'], 2)

    def test_stage_collection_reconstructs_derived_label_from_source_node(self):
        building = feature(
            'way/20',
            {
                'type': 'Polygon',
                'coordinates': [[
                    [19.1, 42.1], [19.2, 42.1], [19.2, 42.2],
                    [19.1, 42.1],
                ]],
            },
            {'kind': 'building', 'building': 'yes'},
            version=5,
        )
        label = feature(
            'way/20',
            {'type': 'Point', 'coordinates': [19.15, 42.15]},
            {
                'kind': 'building',
                'addr:housenumber': '12',
                'address_sources': ['node/4'],
            },
            version=5,
        )
        reviewed_sources = reviewed_group_sources({
            'buildings.geojson': collection([building]),
            'building-labels.geojson': collection([label]),
        })

        with tempfile.TemporaryDirectory() as temporary_directory:
            pbf_path = Path(temporary_directory) / 'tiny.osm.pbf'
            write_tiny_pbf(pbf_path)
            raw_entities, _ = _collect_entity_raw_entities(
                pbf_path, reviewed_sources
            )

        _, report = normalize_buildings(
            collection([building]),
            collection([label]),
            collection([]),
            raw_entities,
        )

        self.assertEqual(report['conflicts'], [])
        self.assertEqual(
            report['retiredAddressAggregates'][0]['sourceAddresses'][0][
                'number'
            ],
            '12',
        )

    def test_stage_collection_reads_building_entrance_point_geometry(self):
        entity_id = 'node/10963657727'
        position = [19.2690573, 42.4318549]
        entrance = feature(
            entity_id,
            {'type': 'Point', 'coordinates': position},
            {
                'kind': 'entrance',
                'buildingEntityId': 'way/211159790',
                'entrance': 'yes',
            },
        )
        reviewed_sources = reviewed_group_sources({
            'building-entrances.geojson': collection([entrance]),
        })

        with tempfile.TemporaryDirectory() as temporary_directory:
            pbf_path = Path(temporary_directory) / 'tiny.osm.pbf'
            write_tiny_pbf(pbf_path)
            raw_entities, inventory_report = _collect_entity_raw_entities(
                pbf_path, reviewed_sources
            )

        self.assertEqual(
            raw_entities[entity_id].get('geometry'),
            {'type': 'Point', 'coordinates': position},
        )
        self.assertEqual(inventory_report['conflicts'], [])
        audited_road_way_ids = [
            record['entityId'] for record in inventory_report['roadNodeAudit']
        ]
        self.assertEqual(
            audited_road_way_ids,
            ['way/1180463529', 'way/1180463531'],
        )
        _, report = normalize_reviewed_entities(
            reviewed_sources, raw_entities
        )
        transfer = report['roadNodeFactTransfers'][0]
        self.assertEqual(
            transfer['roadWayMemberships'],
            [
                {'entityId': 'way/1180463529', 'entityVersion': 3},
                {'entityId': 'way/1180463531', 'entityVersion': 2},
            ],
        )

    def test_entity_collection_requires_reviewed_group_files_before_pbf_read(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            missing_pbf_path = Path(temporary_directory) / 'missing.osm.pbf'
            with self.assertRaisesRegex(
                ValueError, '^missing reviewed source files: '
            ):
                _collect_entity_raw_entities(
                    missing_pbf_path,
                    {'building-entrances.geojson': collection([])},
                )

    def test_entity_collection_applies_corrections_after_area_tag_merge(self):
        correction = {
            'sourceEntityId': 'way/20',
            'sourceVersion': 5,
            'tag': 'addr:street',
            'rawValue': 'Trg Od Brašna',
            'reviewedValue': 'Trg od Brašna',
            'reason': 'Regression fixture',
            'decidedBy': 'test owner',
            'decidedOn': '2026-12-04',
            'issue': '#696',
        }
        tracker = SourceCorrectionTracker({'corrections': [correction]})
        reviewed_sources = reviewed_group_sources({
            'places.geojson': collection([
                feature(
                    'way/20',
                    {'type': 'Point', 'coordinates': [19.15, 42.15]},
                    {'kind': 'place', 'name': 'Area POI'},
                    version=5,
                ),
            ]),
        })

        with tempfile.TemporaryDirectory() as temporary_directory:
            pbf_path = Path(temporary_directory) / 'corrected-entity.osm.pbf'
            write_tiny_pbf(
                pbf_path,
                way_tag_overrides={20: {'addr:street': 'Trg Od Brašna'}},
            )
            raw_entities, _ = _collect_entity_raw_entities(
                pbf_path, reviewed_sources, source_corrections=tracker
            )

        self.assertEqual(
            raw_entities['way/20']['tags']['addr:street'], 'Trg od Brašna'
        )
        lineage = canonical_entities._entity_source_correction_lineage(
            raw_entities
        )
        self.assertEqual(lineage[0]['entityId'], 'way/20')
        self.assertEqual(lineage[0]['where'], 'entities')
        self.assertEqual(
            lineage[0]['entry']['rawValue'], 'Trg Od Brašna'
        )
        self.assertEqual(
            lineage[0]['entry']['reviewedValue'], 'Trg od Brašna'
        )
        correction_report = tracker.finalize()
        self.assertEqual(correction_report['blockers'], [])
        self.assertEqual(correction_report['applied'][0]['where'], 'entities')


if __name__ == '__main__':
    unittest.main()