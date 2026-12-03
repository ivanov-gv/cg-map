"""Owner normalization and exact-ID OSM inventory tests."""

import json
import tempfile
import unittest
from pathlib import Path

import osmium
from osmium.osm.mutable import Node, Way

from data.tools.osm_extract.canonical_entities import (
    EntityNormalizationError,
    collect_reviewed_pbf_inventory,
    normalize_buildings,
    normalize_places,
    normalize_reviewed_entities,
    normalize_settlements,
    write_entity_candidates,
)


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
            'addr:housenumber': '12',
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
            {'type': 'Point', 'coordinates': [0, 0]},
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
            {'type': 'Point', 'coordinates': [0, 0]},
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
            {'type': 'Point', 'coordinates': [0, 0]},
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
        {'type': 'Point', 'coordinates': [19.25, 42.4]},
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


def write_tiny_pbf(pbf_path):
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
            tags={'tourism': 'attraction', 'name': 'Area POI'},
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
        self.assertEqual(owner['addr:housenumber'], '12')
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
            },
        )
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
            buildings_by_id[entity_id]['properties']['shop'], 'convenience'
        )
        self.assertEqual(
            buildings_by_id[second_entity_id]['properties']['leisure'],
            'sports_centre',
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


if __name__ == '__main__':
    unittest.main()