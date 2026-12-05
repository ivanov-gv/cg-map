"""Raw road normalization tests using a locally generated tiny PBF."""

import copy
import hashlib
import tempfile
import unittest
from pathlib import Path

import osmium
from shapely.geometry import shape

from data.tools.osm_extract.identity import content_version, feature_content_version
from data.tools.osm_extract.canonical_road_pbf import collect_road_sources
from data.tools.osm_extract.source_corrections import SourceCorrectionTracker
from data.tools.osm_extract.canonical_roads import (
    RoadNormalizationError,
    _validate_road_records,
    _settlement_intersection_lengths,
    _split_assignment_key,
    build_street_resolver,
    inspect_road_inventory,
    make_road_source_report,
    normalize_roads,
    normalized_street_name,
    build_settlement_scope_index,
)
from data.tools.osm_extract.canonical_stage import (
    allocate_initial_street_identities,
    approved_street_mappings_from_roads,
)

DETAIL_BOUNDS = (0, 0, 10, 10)
REVIEWED_RESTRICTION_IDS = (
    'relation/900', 'relation/901', 'relation/902'
)
UNOWNED_NODE_FIXTURE = (
    (40, (1.0, 1.0), {'amenity': 'bar', 'level': '8'}, False),
    (41, (1.1, 1.1), {'office': 'diplomatic', 'level': '9'}, False),
    (42, (1.2, 1.2), {'office': 'diplomatic', 'level': '9'}, False),
    (43, (1.3, 1.3), {'entrance': 'main'}, False),
    (44, (1.4, 1.4), {'ref': 'POI-1'}, False),
    (45, (1.5, 1.5), {'layer': '1'}, False),
    (46, (1.6, 1.6), {'entrance': 'yes', 'level': '1'}, True),
)


def _street_identity(sources, way_ids):
    """Build a deterministic derived identity from exact raw source IDs."""
    roads_by_id = {
        road['identity']['entityId']: road for road in sources['roads']
    }
    memberships_by_id = {}
    for way_id in way_ids:
        road = roads_by_id[way_id]
        for membership in road['identity']['sourceMemberships']:
            memberships_by_id[membership['sourceEntityId']] = membership
    source_memberships = [
        memberships_by_id[source_id]
        for source_id in sorted(memberships_by_id)
    ]
    source_id_bytes = '\n'.join(sorted(memberships_by_id)).encode('utf-8')
    source_id_digest = hashlib.sha256(source_id_bytes).hexdigest()
    entity_id = f'derived:street-{source_id_digest}'
    return {
        'entityId': entity_id,
        'entityVersion': content_version({
            'entityId': entity_id,
            'kind': 'street',
            'sourceMemberships': source_memberships,
        }),
        'sourceMemberships': source_memberships,
    }


def _street_identity_assignments(sources):
    """Assign fixture IDs only to the named groups without source relations."""
    return {
        (None, ('way/104',)): _street_identity(
            sources, ['way/104']
        ),
        (None, ('way/106',)): _street_identity(
            sources, ['way/106']
        ),
        (None, ('way/108',)): _street_identity(
            sources, ['way/108']
        ),
        (None, ('way/111', 'way/113')): _street_identity(
            sources, ['way/111', 'way/113']
        ),
        (None, ('way/114',)): _street_identity(
            sources, ['way/114']
        ),
        (None, ('way/115', 'way/116')): _street_identity(
            sources, ['way/115', 'way/116']
        ),
    }


def _settlement_scope_feature(entity_id, kind, geometry, place=None, settlement_id=None):
    properties = {'entityId': entity_id, 'kind': kind}
    if place is not None:
        properties['place'] = place
    if settlement_id is not None:
        properties['settlementEntityId'] = settlement_id
    return {
        'type': 'Feature',
        'geometry': geometry,
        'properties': properties,
    }


def _scope_polygon(minimum_x, minimum_y, maximum_x, maximum_y):
    return {
        'type': 'Polygon',
        'coordinates': [[
            [minimum_x, minimum_y],
            [maximum_x, minimum_y],
            [maximum_x, maximum_y],
            [minimum_x, maximum_y],
            [minimum_x, minimum_y],
        ]],
    }


def _settlement_scope_document(
    shared_boundary=4.0, left_place='city', right_place='town'
):
    return {
        'type': 'FeatureCollection',
        'features': [
            _settlement_scope_feature(
                'node/300', 'settlement',
                _scope_polygon(0, 6, shared_boundary, 8), left_place,
            ),
            _settlement_scope_feature(
                'node/301', 'settlement',
                _scope_polygon(shared_boundary, 6, 10, 8), right_place,
            ),
            _settlement_scope_feature(
                'relation/302', 'settlement',
                _scope_polygon(4, 3, 7, 6), 'neighbourhood',
            ),
            _settlement_scope_feature(
                'node/304', 'settlement',
                {'type': 'Point', 'coordinates': [8, 1]}, 'hamlet',
            ),
            _settlement_scope_feature(
                'relation/305', 'settlement-area',
                _scope_polygon(7.8, 0.8, 8.3, 1.3),
                settlement_id='node/304',
            ),
        ],
    }


def _road_sources_with_way_ids(sources, way_ids):
    selected_sources = copy.deepcopy(sources)
    selected_sources['roads'] = [
        road for road in selected_sources['roads']
        if road['identity']['entityId'] in way_ids
    ]
    selected_sources['junction_nodes'] = []
    selected_sources['associated_streets'] = []
    selected_sources['restrictions'] = []
    return selected_sources


def _settlement_scope_road_sources(sources):
    selected_sources = _road_sources_with_way_ids(
        sources,
        {'way/100', 'way/102', 'way/104', 'way/111', 'way/113', 'way/114'},
    )
    roads_by_id = {
        road['identity']['entityId']: road
        for road in selected_sources['roads']
    }
    road_facts = {
        'way/100': ('Main Street', [[1, 7], [1.5, 7]]),
        'way/102': ('Main Street', [[2, 7], [8, 7]]),
        'way/104': ('Main Street', [[6.5, 7], [7.5, 7]]),
        'way/111': ('Remote Street', None),
        'way/113': ('Remote Street', None),
    }
    for way_id, (name, coordinates) in road_facts.items():
        roads_by_id[way_id]['tags']['name'] = name
        if coordinates is not None:
            roads_by_id[way_id]['geometry']['coordinates'] = coordinates
    return selected_sources


def _single_cross_settlement_road_sources(sources):
    road_sources = _settlement_scope_road_sources(sources)
    road_sources['roads'] = [
        road for road in road_sources['roads']
        if road['identity']['entityId'] == 'way/102'
    ]
    return road_sources


class CanonicalRoadsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary_directory = tempfile.TemporaryDirectory()
        cls.pbf_path = Path(cls.temporary_directory.name) / 'roads.osm.pbf'
        cls._write_pbf_fixture(cls.pbf_path)
        cls.expected_sha256 = hashlib.sha256(
            cls.pbf_path.read_bytes()
        ).hexdigest()
        cls.sources = collect_road_sources(
            cls.pbf_path,
            expected_sha256=cls.expected_sha256,
            reviewed_restriction_ids=REVIEWED_RESTRICTION_IDS,
            detail_bbox=DETAIL_BOUNDS,
        )
        cls.empty_scope_index = build_settlement_scope_index({
            'type': 'FeatureCollection',
            'features': [],
        })

    @classmethod
    def tearDownClass(cls):
        cls.temporary_directory.cleanup()

    def test_selected_bridge_relations_preserve_member_way_ids(self):
        road_sources = collect_road_sources(
            self.pbf_path,
            expected_sha256=self.expected_sha256,
            reviewed_restriction_ids=REVIEWED_RESTRICTION_IDS,
            detail_bbox=DETAIL_BOUNDS,
            bridge_relation_ids=['relation/500'],
        )

        self.assertEqual(
            road_sources['bridge_relations'],
            {'relation/500': ['way/100', 'way/101']},
        )

    def test_streets_are_grouped_by_name_and_settlement_scope(self):
        road_sources = _settlement_scope_road_sources(self.sources)
        settlement_document = _settlement_scope_document()
        scope_index = build_settlement_scope_index(settlement_document)
        assignments = allocate_initial_street_identities(
            road_sources, settlement_scope_index=scope_index
        )

        collection = normalize_roads(
            road_sources,
            street_identity_assignments=assignments,
            settlement_scope_index=scope_index,
        )
        inventory = inspect_road_inventory(
            road_sources,
            street_identity_assignments=assignments,
            settlement_scope_index=scope_index,
        )
        road_report = make_road_source_report(
            road_sources,
            inventory,
            settlement_scope_index=scope_index,
        )
        features_by_id = {
            feature['properties']['entityId']: feature
            for feature in collection['features']
        }
        street_features = [
            feature for feature in collection['features']
            if feature['properties']['kind'] == 'street'
        ]
        main_streets = {
            feature['properties']['settlementEntityId']: feature
            for feature in street_features
            if feature['properties'].get('name') == 'Main Street'
        }
        self.assertEqual(set(main_streets), {'node/300', 'node/301'})
        self.assertEqual(
            {
                member['sourceEntityId']
                for member in main_streets['node/300']['properties']['sourceMemberships']
                if member['sourceEntityId'].startswith('way/')
            },
            {'way/100', 'way/102'},
        )
        self.assertEqual(
            {
                member['sourceEntityId']
                for member in main_streets['node/301']['properties']['sourceMemberships']
                if member['sourceEntityId'].startswith('way/')
            },
            {'way/104'},
        )
        self.assertNotEqual(
            main_streets['node/300']['properties']['entityId'],
            main_streets['node/301']['properties']['entityId'],
        )
        self.assertEqual(
            features_by_id['way/102']['properties']['streetEntityId'],
            main_streets['node/300']['properties']['entityId'],
        )

        remote_street = next(
            feature for feature in street_features
            if feature['properties'].get('name') == 'Remote Street'
        )
        self.assertNotIn('settlementEntityId', remote_street['properties'])
        self.assertEqual(
            {
                member['sourceEntityId']
                for member in remote_street['properties']['sourceMemberships']
                if member['sourceEntityId'].startswith('way/')
            },
            {'way/111', 'way/113'},
        )
        area_scoped_street = next(
            feature for feature in street_features
            if feature['properties'].get('name') == 'Roundabout Circle'
        )
        self.assertEqual(
            area_scoped_street['properties']['settlementEntityId'], 'node/304'
        )

        counts = road_report['inventory']['counts']
        self.assertEqual(counts['scopedStreets'], 3)
        self.assertEqual(counts['unscopedStreets'], 1)
        self.assertEqual(counts['waysInSeveralScopes'], 1)
        self.assertEqual(counts['scopeTies'], 0)
        self.assertEqual(counts['waysResolvedByRank'], 1)

        approved_mappings = approved_street_mappings_from_roads(collection)
        reused_collection = normalize_roads(
            road_sources,
            approved_street_mappings=approved_mappings,
            settlement_scope_index=scope_index,
        )
        self.assertEqual(reused_collection, collection)

    def test_nested_hamlet_is_scoped_by_its_village(self):
        road_sources = _single_cross_settlement_road_sources(self.sources)
        settlement_document = {
            'type': 'FeatureCollection',
            'features': [
                _settlement_scope_feature(
                    'node/320', 'settlement',
                    _scope_polygon(0, 6, 10, 8), 'village',
                ),
                _settlement_scope_feature(
                    'node/321', 'settlement',
                    _scope_polygon(3, 6.5, 7, 7.5), 'hamlet',
                ),
            ],
        }
        scope_index = build_settlement_scope_index(settlement_document)
        assignments = allocate_initial_street_identities(
            road_sources, settlement_scope_index=scope_index
        )

        collection = normalize_roads(
            road_sources,
            street_identity_assignments=assignments,
            settlement_scope_index=scope_index,
        )
        inventory = inspect_road_inventory(
            road_sources,
            street_identity_assignments=assignments,
            settlement_scope_index=scope_index,
        )
        scoped_streets = [
            feature for feature in collection['features']
            if feature['properties'].get('kind') == 'street'
        ]

        self.assertEqual(
            [feature['properties']['settlementEntityId'] for feature in scoped_streets],
            ['node/320'],
        )
        self.assertEqual(
            next(
                feature['properties']['streetEntityId']
                for feature in collection['features']
                if feature['properties']['entityId'] == 'way/102'
            ),
            scoped_streets[0]['properties']['entityId'],
        )
        self.assertEqual(inventory['counts']['waysInSeveralScopes'], 1)
        self.assertEqual(inventory['counts']['waysResolvedByRank'], 1)
        self.assertEqual(inventory['counts']['scopeTies'], 0)

    def test_boundary_touch_does_not_override_lower_rank_settlement(self):
        road_sources = _single_cross_settlement_road_sources(self.sources)
        road_sources['roads'][0]['geometry']['coordinates'] = [
            [4, 7], [6, 7],
        ]
        scope_index = build_settlement_scope_index(
            _settlement_scope_document(left_place='city', right_place='town')
        )

        assignments = allocate_initial_street_identities(
            road_sources, settlement_scope_index=scope_index
        )
        collection = normalize_roads(
            road_sources,
            street_identity_assignments=assignments,
            settlement_scope_index=scope_index,
        )

        street_settlement_ids = [
            feature['properties'].get('settlementEntityId')
            for feature in collection['features']
            if feature['properties'].get('kind') == 'street'
        ]
        self.assertEqual(street_settlement_ids, ['node/301'])

    def test_boundary_touch_does_not_join_equal_rank_neighbour_street(self):
        road_sources = _single_cross_settlement_road_sources(self.sources)
        road_sources['roads'][0]['geometry']['coordinates'] = [
            [2, 7], [4, 7],
        ]
        scope_index = build_settlement_scope_index(
            _settlement_scope_document(left_place='city', right_place='city')
        )

        assignments = allocate_initial_street_identities(
            road_sources, settlement_scope_index=scope_index
        )
        collection = normalize_roads(
            road_sources,
            street_identity_assignments=assignments,
            settlement_scope_index=scope_index,
        )

        street_settlement_ids = [
            feature['properties'].get('settlementEntityId')
            for feature in collection['features']
            if feature['properties'].get('kind') == 'street'
        ]
        self.assertEqual(street_settlement_ids, ['node/300'])

    def test_settlement_scope_lengths_are_projected_to_metres(self):
        settlement_document = {
            'type': 'FeatureCollection',
            'features': [
                _settlement_scope_feature(
                    'node/330', 'settlement',
                    _scope_polygon(0, 59.999, 0.0249, 60.001), 'city',
                ),
                _settlement_scope_feature(
                    'node/331', 'settlement',
                    _scope_polygon(0.0249, 60, 0.0251, 60.02), 'city',
                ),
            ],
        }
        scope_index = build_settlement_scope_index(settlement_document)
        road = {
            'geometry': {
                'type': 'LineString',
                'coordinates': [[0, 60], [0.025, 60], [0.025, 60.02]],
            },
        }

        intersection_lengths = _settlement_intersection_lengths(
            road, scope_index
        )
        road_geometry = shape(road['geometry'])
        settlement_geometries = dict(zip(
            scope_index['settlementEntityIds'],
            scope_index['geometries'],
        ))
        intersection_lengths_degrees = {
            settlement_id: road_geometry.intersection(geometry).length
            for settlement_id, geometry in settlement_geometries.items()
        }

        self.assertGreater(
            intersection_lengths_degrees['node/330'],
            intersection_lengths_degrees['node/331'],
        )
        self.assertGreater(intersection_lengths['node/331'], 2_000)
        self.assertGreater(
            intersection_lengths['node/331'], intersection_lengths['node/330']
        )

    def test_eligible_settlement_requires_a_string_entity_id(self):
        settlement_document = {
            'type': 'FeatureCollection',
            'features': [{
                'type': 'Feature',
                'geometry': _scope_polygon(0, 0, 1, 1),
                'properties': {'kind': 'settlement', 'place': 'city'},
            }],
        }

        with self.assertRaisesRegex(ValueError, 'entityId'):
            build_settlement_scope_index(settlement_document)

    def test_settlement_area_requires_a_known_settlement_id(self):
        settlement_document = {
            'type': 'FeatureCollection',
            'features': [_settlement_scope_feature(
                'relation/332', 'settlement-area',
                _scope_polygon(0, 0, 1, 1), settlement_id='node/999',
            )],
        }

        with self.assertRaisesRegex(ValueError, 'node/999'):
            build_settlement_scope_index(settlement_document)

    def test_assignment_key_rejects_bare_way_id_tuple(self):
        with self.assertRaisesRegex(ValueError, 'assignment keys'):
            _split_assignment_key(('way/100',))

    def test_source_correction_is_applied_before_road_normalization(self):
        correction = {
            'sourceEntityId': 'way/100',
            'sourceVersion': 1,
            'tag': 'surface',
            'rawValue': 'asfaltww',
            'reviewedValue': 'asphalt',
            'reason': 'Regression fixture',
            'decidedBy': 'test owner',
            'decidedOn': '2026-12-04',
            'issue': '#696',
        }
        tracker = SourceCorrectionTracker({'corrections': [correction]})

        with tempfile.TemporaryDirectory() as temporary_directory:
            pbf_path = Path(temporary_directory) / 'corrected-roads.osm.pbf'
            self._write_pbf_fixture(
                pbf_path,
                way_tag_overrides={100: {'surface': 'asfaltww'}},
            )
            expected_sha256 = hashlib.sha256(pbf_path.read_bytes()).hexdigest()
            road_sources = collect_road_sources(
                pbf_path,
                expected_sha256=expected_sha256,
                reviewed_restriction_ids=REVIEWED_RESTRICTION_IDS,
                detail_bbox=DETAIL_BOUNDS,
                source_corrections=tracker,
            )

        selected_sources = _road_sources_with_way_ids(
            road_sources, {'way/100'}
        )
        assignments = allocate_initial_street_identities(
            selected_sources,
            settlement_scope_index=self.empty_scope_index,
        )
        normalized = normalize_roads(
            selected_sources,
            street_identity_assignments=assignments,
            settlement_scope_index=self.empty_scope_index,
        )
        road = next(
            feature for feature in normalized['features']
            if feature['properties']['entityId'] == 'way/100'
        )
        source_report = make_road_source_report(
            road_sources,
            settlement_scope_index=self.empty_scope_index,
        )
        reported_road = next(
            source for source in source_report['sources']['roads']
            if source['entityId'] == 'way/100'
        )

        self.assertEqual(road['properties']['surface'], 'asphalt')
        self.assertEqual(
            reported_road['sourceCorrections'][0]['entry']['rawValue'],
            'asfaltww',
        )
        self.assertEqual(
            reported_road['sourceCorrections'][0]['entry']['reviewedValue'],
            'asphalt',
        )
        self.assertEqual(
            reported_road['sourceCorrections'][0]['where'], 'roads'
        )
        self.assertEqual(tracker.finalize()['blockers'], [])

    def test_stand_alone_hamlet_scopes_its_own_street(self):
        road_sources = _single_cross_settlement_road_sources(self.sources)
        settlement_document = {
            'type': 'FeatureCollection',
            'features': [
                _settlement_scope_feature(
                    'node/322', 'settlement',
                    _scope_polygon(0, 6, 10, 8), 'hamlet',
                ),
            ],
        }
        scope_index = build_settlement_scope_index(settlement_document)
        assignments = allocate_initial_street_identities(
            road_sources, settlement_scope_index=scope_index
        )

        collection = normalize_roads(
            road_sources,
            street_identity_assignments=assignments,
            settlement_scope_index=scope_index,
        )
        inventory = inspect_road_inventory(
            road_sources,
            street_identity_assignments=assignments,
            settlement_scope_index=scope_index,
        )
        street = next(
            feature for feature in collection['features']
            if feature['properties'].get('kind') == 'street'
        )

        self.assertEqual(street['properties']['settlementEntityId'], 'node/322')
        self.assertEqual(inventory['counts']['waysResolvedByRank'], 0)
        self.assertEqual(inventory['counts']['scopeTies'], 0)

    def test_equal_rank_villages_keep_both_groups_and_choose_longer_share(self):
        road_sources = _single_cross_settlement_road_sources(self.sources)
        scope_index = build_settlement_scope_index(
            _settlement_scope_document(
                left_place='village', right_place='village'
            )
        )
        assignments = allocate_initial_street_identities(
            road_sources, settlement_scope_index=scope_index
        )

        collection = normalize_roads(
            road_sources,
            street_identity_assignments=assignments,
            settlement_scope_index=scope_index,
        )
        inventory = inspect_road_inventory(
            road_sources,
            street_identity_assignments=assignments,
            settlement_scope_index=scope_index,
        )
        streets_by_settlement = {
            feature['properties']['settlementEntityId']: feature
            for feature in collection['features']
            if feature['properties'].get('kind') == 'street'
        }
        road = next(
            feature for feature in collection['features']
            if feature['properties']['entityId'] == 'way/102'
        )

        self.assertEqual(set(streets_by_settlement), {'node/300', 'node/301'})
        for street in streets_by_settlement.values():
            way_members = {
                member['sourceEntityId']
                for member in street['properties']['sourceMemberships']
                if member['sourceEntityId'].startswith('way/')
            }
            self.assertEqual(way_members, {'way/102'})
        self.assertEqual(
            road['properties']['streetEntityId'],
            streets_by_settlement['node/301']['properties']['entityId'],
        )
        self.assertEqual(inventory['counts']['waysInSeveralScopes'], 1)
        self.assertEqual(inventory['counts']['waysResolvedByRank'], 0)
        self.assertEqual(inventory['counts']['scopeTies'], 0)

    def test_equal_cross_settlement_shares_are_reported_as_blockers(self):
        road_sources = _single_cross_settlement_road_sources(self.sources)
        scope_index = build_settlement_scope_index(
            _settlement_scope_document(
                shared_boundary=5.0,
                left_place='village',
                right_place='village',
            )
        )

        inventory = inspect_road_inventory(
            road_sources, settlement_scope_index=scope_index
        )
        self.assertEqual(inventory['counts']['scopeTies'], 1)
        self.assertEqual(inventory['counts']['waysResolvedByRank'], 0)
        self.assertEqual(inventory['scopeTies'][0]['wayId'], 'way/102')
        self.assertEqual(
            inventory['scopeTies'][0]['settlementEntityIds'],
            ['node/300', 'node/301'],
        )
        assignments = allocate_initial_street_identities(
            road_sources, settlement_scope_index=scope_index
        )
        with self.assertRaises(RoadNormalizationError) as error:
            normalize_roads(
                road_sources,
                street_identity_assignments=assignments,
                settlement_scope_index=scope_index,
            )
        self.assertEqual(error.exception.report['scopeTies'], inventory['scopeTies'])

    def test_associated_street_spanning_groups_is_a_blocker(self):
        road_sources = _road_sources_with_way_ids(
            self.sources, {'way/100', 'way/101'}
        )
        road_sources['associated_streets'] = [
            relation for relation in self.sources['associated_streets']
            if relation['identity']['entityId'] == 'relation/500'
        ]
        settlement_document = {
            'type': 'FeatureCollection',
            'features': [
                _settlement_scope_feature(
                    'node/310', 'settlement', _scope_polygon(0, 0, 1.9, 4), 'city'
                ),
                _settlement_scope_feature(
                    'node/311', 'settlement', _scope_polygon(2.1, 0, 4, 4), 'town'
                ),
            ],
        }
        scope_index = build_settlement_scope_index(settlement_document)

        inventory = inspect_road_inventory(
            road_sources, settlement_scope_index=scope_index
        )

        self.assertFalse(inventory['isComplete'])
        self.assertEqual(
            inventory['associatedStreetConflicts'][0]['entityId'], 'relation/500'
        )

    def test_conflicting_english_names_within_a_street_group_are_blockers(self):
        road_sources = _road_sources_with_way_ids(
            self.sources, {'way/100', 'way/101'}
        )
        roads_by_id = {
            road['identity']['entityId']: road
            for road in road_sources['roads']
        }
        roads_by_id['way/100']['tags']['name:en'] = 'Main Street East'
        roads_by_id['way/101']['tags']['name:en'] = 'Main Street West'

        inventory = inspect_road_inventory(
            road_sources, settlement_scope_index=self.empty_scope_index
        )

        self.assertFalse(inventory['isComplete'])
        self.assertEqual(
            inventory['sourceNameConflicts'][0]['sourceWayIds'],
            ['way/100', 'way/101'],
        )

    def test_name_folding_matches_javascript_lowercase_without_casefolding(self):
        self.assertNotEqual(
            normalized_street_name('Straße'),
            normalized_street_name('STRASSE'),
        )
        self.assertEqual(
            normalized_street_name('  Main\t Street  '), 'main street'
        )

    def test_collector_preserves_source_topology_and_detail_coverage(self):
        roads_by_id = {
            road['identity']['entityId']: road
            for road in self.sources['roads']
        }

        self.assertEqual(
            set(roads_by_id), {
                'way/100', 'way/101', 'way/102', 'way/103', 'way/104',
                'way/106', 'way/107', 'way/108', 'way/109', 'way/110',
                'way/111', 'way/112', 'way/113', 'way/114', 'way/115',
                'way/116',
            }
        )
        self.assertEqual(roads_by_id['way/101']['tags']['layer'], '1')
        self.assertEqual(roads_by_id['way/101']['nodeIds'], [2, 3])
        self.assertEqual(roads_by_id['way/103']['nodeIds'], [2, 17, 3])
        self.assertEqual(
            roads_by_id['way/106']['geometry']['coordinates'],
            [[-1.0, 7.0], [5.0, 7.0], [11.0, 7.0], [5.0, 8.0], [-1.0, 8.0]],
        )
        self.assertEqual(
            self.sources['associated_streets'][0]['wayIds'], [100, 101]
        )
        self.assertEqual(
            self.sources['associated_streets'][1]['wayIds'], [103]
        )
        restrictions_by_id = {
            restriction['identity']['entityId']: restriction
            for restriction in self.sources['restrictions']
        }
        self.assertEqual(restrictions_by_id['relation/900']['viaNodes'], [2])
        self.assertEqual(restrictions_by_id['relation/901']['viaWays'], [103])
        self.assertEqual(restrictions_by_id['relation/902']['viaNodes'], [3])
        self.assertEqual(
            [
                restriction['identity']['entityId']
                for restriction in self.sources['restrictions']
            ],
            list(REVIEWED_RESTRICTION_IDS),
        )
        self.assertEqual(self.sources['raw_restriction_count'], 4)
        self.assertEqual(
            [
                relation['identity']['entityId']
                for relation in self.sources['out_of_scope_restrictions']
            ],
            ['relation/903'],
        )
        self.assertEqual(
            self.sources['out_of_scope_restrictions'][0]['reason'],
            'outside_reviewed_restriction_id_inventory',
        )
        inventory = inspect_road_inventory(
            self.sources, settlement_scope_index=self.empty_scope_index
        )
        self.assertEqual(inventory['counts']['rawNamedSourceComponents'], 8)
        self.assertEqual(inventory['counts']['uniqueRawNameSets'], 8)
        self.assertEqual(inventory['counts']['rawAmbiguousSourceGroups'], 0)
        self.assertEqual(inventory['counts']['logicalStreets'], 8)
        self.assertEqual(inventory['counts']['initialStreetIdentityAllocations'], 6)
        self.assertEqual(inventory['counts']['ambiguousSourceGroups'], 0)
        self.assertEqual(inventory['counts']['junctionPointCandidates'], 4)
        self.assertEqual(inventory['counts']['outOfScopeRestrictionRelations'], 1)
        self.assertIn(2, {
            node['id'] for node in self.sources['junction_nodes']
        })
        source_report = make_road_source_report(
            self.sources, settlement_scope_index=self.empty_scope_index
        )
        roads_in_report = source_report['sources']['roads']
        self.assertEqual(roads_in_report[0]['tags']['name'], 'Main Street')
        self.assertTrue(roads_in_report[0]['nodeIds'])
        self.assertIn('node/1', source_report['roadNodeVersions'])
        self.assertEqual(
            source_report['roadNodeTags']['node/2']['level'], '0'
        )
        nodes_in_report = {
            node['entityId']: node
            for node in source_report['sources']['junctionNodes']
        }
        self.assertEqual(nodes_in_report['node/17']['coordinates'], [2.5, 2.5])
        self.assertEqual(nodes_in_report['node/17']['tags']['entrance'], 'yes')
        self.assertFalse(nodes_in_report['node/17']['buildingMember'])
        self.assertTrue(nodes_in_report['node/18']['buildingMember'])
        self.assertEqual(nodes_in_report['node/26']['tags']['level'], '7')
        standalone_crossing = nodes_in_report['node/30']
        self.assertEqual(standalone_crossing['tags']['crossing'], 'unmarked')
        self.assertEqual(
            source_report['sources']['outOfScopeRestrictions'][0]['entityId'],
            'relation/903',
        )

    def test_collector_excludes_unowned_generic_node_metadata(self):
        junction_node_ids = {
            node['id'] for node in self.sources['junction_nodes']
        }

        for node_id, _, _, _ in UNOWNED_NODE_FIXTURE:
            with self.subTest(node_id=node_id):
                self.assertNotIn(node_id, junction_node_ids)

        self.assertIn(26, junction_node_ids)
        self.assertIn(30, junction_node_ids)

    def test_empty_scope_index_keeps_named_streets_unscoped(self):
        inventory = inspect_road_inventory(
            self.sources, settlement_scope_index=self.empty_scope_index
        )

        self.assertEqual(inventory['counts']['scopedStreets'], 0)
        self.assertGreater(inventory['counts']['unscopedStreets'], 0)

    def test_collector_rejects_a_pbf_outside_the_pinned_digest(self):
        with self.assertRaisesRegex(ValueError, 'SHA-256'):
            collect_road_sources(
                self.pbf_path,
                expected_sha256='0' * 64,
                reviewed_restriction_ids=REVIEWED_RESTRICTION_IDS,
                detail_bbox=DETAIL_BOUNDS,
            )

    def test_normalizer_does_not_emit_unowned_generic_node_metadata(self):
        normalization_sources = copy.deepcopy(self.sources)
        unowned_node_ids = {
            node_id for node_id, _, _, _ in UNOWNED_NODE_FIXTURE
        }
        normalization_sources['junction_nodes'] = [
            node for node in normalization_sources['junction_nodes']
            if node['id'] not in unowned_node_ids
        ]
        for (
            node_id, coordinates, tags, building_member
        ) in UNOWNED_NODE_FIXTURE:
            entity_id = f'node/{node_id}'
            identity = {
                'entityId': entity_id,
                'entityVersion': 1,
                'sourceMemberships': [{
                    'sourceEntityId': entity_id,
                    'sourceEntityVersion': 1,
                }],
            }
            normalization_sources['junction_nodes'].append({
                'id': node_id,
                'identity': identity,
                'coordinates': list(coordinates),
                'tags': copy.deepcopy(tags),
                'buildingMember': building_member,
            })

        collection = normalize_roads(
            normalization_sources,
            street_identity_assignments=(
                _street_identity_assignments(self.sources)
            ),
            settlement_scope_index=self.empty_scope_index,
        )
        feature_ids = {
            feature['properties']['entityId']
            for feature in collection['features']
        }

        for node_id, _, _, _ in UNOWNED_NODE_FIXTURE:
            with self.subTest(node_id=node_id):
                self.assertNotIn(f'node/{node_id}', feature_ids)

    def test_missing_reviewed_restriction_id_blocks_normalization(self):
        invalid_sources = collect_road_sources(
            self.pbf_path,
            expected_sha256=self.expected_sha256,
            reviewed_restriction_ids=(
                *REVIEWED_RESTRICTION_IDS, 'relation/904'
            ),
            detail_bbox=DETAIL_BOUNDS,
        )
        invalid_sources_before_normalization = copy.deepcopy(invalid_sources)

        self.assertEqual(
            invalid_sources['source_problems'], [{
                'entityId': 'relation/904',
                'message': 'reviewed restriction ID is missing from pinned PBF',
            }],
        )
        with self.assertRaises(RoadNormalizationError) as error:
            normalize_roads(
                invalid_sources,
                street_identity_assignments=(
                    _street_identity_assignments(self.sources)
                ),
                settlement_scope_index=self.empty_scope_index,
            )
        self.assertEqual(
            error.exception.report['sourceProblems'],
            invalid_sources['source_problems'],
        )
        self.assertEqual(invalid_sources, invalid_sources_before_normalization)

    def test_normalization_keeps_street_graph_and_restriction_facts_separate(self):
        assignments = _street_identity_assignments(self.sources)
        roundabout_street_id = assignments[(None, ('way/114',))]['entityId']
        north_street_id = assignments[(None, ('way/115', 'way/116'))]['entityId']
        side_street_id = assignments[(None, ('way/108',))]['entityId']
        east_walk_street_id = assignments[(None, ('way/111', 'way/113'))]['entityId']
        raw_sources_before_normalization = copy.deepcopy(self.sources)
        collection = normalize_roads(
            self.sources,
            street_identity_assignments=assignments,
            settlement_scope_index=self.empty_scope_index,
        )
        features_by_id = {}
        for feature in collection['features']:
            properties = feature['properties']
            features_by_id.setdefault(properties['entityId'], []).append(feature)

        first_road = features_by_id['way/100'][0]
        bridge_road = features_by_id['way/101'][0]
        disconnected_road = features_by_id['way/102'][0]
        relation_owned_road = features_by_id['way/103'][0]
        building_entrance_road = features_by_id['way/107'][0]
        language_collision_road = features_by_id['way/108'][0]
        link_road = features_by_id['way/109'][0]
        linked_main_road = features_by_id['way/110'][0]
        crossing_road = features_by_id['way/112'][0]
        roundabout_road = features_by_id['way/114'][0]
        north_road = features_by_id['way/115'][0]
        other_north_road = features_by_id['way/116'][0]
        street = features_by_id['relation/500'][0]
        relation_street = features_by_id['relation/501'][0]

        self.assertEqual(first_road['properties']['streetEntityId'], 'relation/500')
        self.assertEqual(bridge_road['properties']['streetEntityId'], 'relation/500')
        self.assertEqual(first_road['properties']['kind'], 'residential')
        self.assertEqual(bridge_road['properties']['layer'], '1')
        self.assertEqual(first_road['properties']['startNode'], 'node/1')
        self.assertEqual(first_road['properties']['endNode'], 'node/2')
        first_road_members = {
            member['sourceEntityId']
            for member in first_road['properties']['sourceMemberships']
        }
        self.assertEqual(
            first_road_members, {'way/100', 'node/1', 'node/2'}
        )
        self.assertNotIn('startLevel', bridge_road['properties'])
        self.assertNotIn('endLevel', bridge_road['properties'])
        self.assertNotIn('name', first_road['properties'])
        self.assertNotIn('name:en', bridge_road['properties'])
        self.assertEqual(first_road['properties']['ref'], 'R-1')
        self.assertEqual(
            disconnected_road['properties']['streetEntityId'], 'relation/500'
        )
        self.assertEqual(
            linked_main_road['properties']['streetEntityId'], 'relation/500'
        )
        self.assertNotIn('streetEntityId', link_road['properties'])
        self.assertNotIn('streetEntityId', crossing_road['properties'])
        self.assertEqual(
            roundabout_road['properties']['streetEntityId'],
            roundabout_street_id,
        )
        self.assertEqual(
            north_road['properties']['streetEntityId'], north_street_id
        )
        self.assertEqual(
            other_north_road['properties']['streetEntityId'],
            north_street_id,
        )
        self.assertEqual(
            relation_owned_road['properties']['streetEntityId'], 'relation/501'
        )
        self.assertNotIn('name', relation_owned_road['properties'])
        self.assertEqual(relation_street['properties']['name'], 'Footway Road')
        self.assertEqual(
            building_entrance_road['properties']['startNode'], 'node/18'
        )
        self.assertNotIn('streetEntityId', building_entrance_road['properties'])
        self.assertEqual(
            language_collision_road['properties']['streetEntityId'],
            side_street_id,
        )
        self.assertNotIn('name', language_collision_road['properties'])
        self.assertNotIn('name:en', language_collision_road['properties'])
        relation_owned_road_members = {
            member['sourceEntityId']
            for member in relation_owned_road['properties']['sourceMemberships']
        }
        self.assertEqual(
            relation_owned_road_members,
            {'way/103', 'node/2', 'node/17', 'node/3'},
        )
        self.assertNotIn('streetEntityId', building_entrance_road['properties'])
        self.assertIsNone(street['geometry'])
        self.assertEqual(street['properties']['name'], 'Main Street')
        self.assertEqual(street['properties']['name:en'], 'Main Street EN')
        street_members = {
            member['sourceEntityId']
            for member in street['properties']['sourceMemberships']
        }
        self.assertEqual(
            street_members, {
                'relation/500', 'way/100', 'way/101', 'way/102', 'way/110',
            }
        )
        self.assertNotIn(
            'way/109', street_members,
            'connector ways must not become street members',
        )
        self.assertEqual(
            features_by_id[east_walk_street_id][0]['properties']['name'],
            'East Walk',
        )
        self.assertEqual(
            features_by_id[roundabout_street_id][0]['properties']['name'],
            'Roundabout Circle',
        )
        north_street_members = {
            member['sourceEntityId']
            for member in features_by_id[north_street_id][0]
            ['properties']['sourceMemberships']
        }
        self.assertNotIn('way/114', north_street_members)
        self.assertEqual(self.sources, raw_sources_before_normalization)

        junction = features_by_id['node/2'][0]
        self.assertEqual(junction['geometry']['coordinates'], [2.0, 2.0])
        self.assertEqual(junction['properties']['level'], 0)
        self.assertNotIn('name', junction['properties'])
        junction_members = {
            member['sourceEntityId']
            for member in junction['properties']['sourceMemberships']
        }
        self.assertEqual(
            junction_members, {
                'node/2', 'way/100', 'way/101', 'way/103', 'way/108',
            }
        )
        self.assertNotIn('node/1', features_by_id)
        self.assertNotIn('node/3', features_by_id)
        self.assertNotIn('node/18', features_by_id)
        level_node = features_by_id['node/26'][0]
        self.assertEqual(level_node['properties']['level'], 7)
        level_node_memberships = {
            member['sourceEntityId']
            for member in level_node['properties']['sourceMemberships']
        }
        self.assertEqual(level_node_memberships, {'node/26', 'way/107'})
        entrance = features_by_id['node/17'][0]
        self.assertEqual(entrance['properties']['entrance'], 'yes')
        self.assertEqual(entrance['geometry']['coordinates'], [2.5, 2.5])
        self.assertNotIn('buildingEntityId', entrance['properties'])
        entrance_memberships = {
            member['sourceEntityId']
            for member in entrance['properties']['sourceMemberships']
        }
        self.assertEqual(entrance_memberships, {'node/17', 'way/103'})
        standalone_crossing = features_by_id['node/30'][0]
        self.assertEqual(
            standalone_crossing['geometry']['coordinates'], [9.0, 9.0]
        )
        self.assertEqual(standalone_crossing['properties']['junctionKind'], 'crossing')
        self.assertEqual(standalone_crossing['properties']['crossing'], 'unmarked')
        self.assertEqual(
            [
                member['sourceEntityId']
                for member in standalone_crossing['properties']['sourceMemberships']
            ],
            ['node/30'],
        )

        restrictions = {
            feature['properties']['entityId']: feature
            for feature in collection['features']
            if feature['properties']['kind'] == 'restriction'
        }
        node_restriction = restrictions['relation/900']
        way_restriction = restrictions['relation/901']
        self.assertEqual(
            node_restriction['geometry'],
            None,
        )
        self.assertEqual(node_restriction['properties']['from'], 'way/100')
        self.assertEqual(node_restriction['properties']['to'], 'way/101')
        self.assertEqual(node_restriction['properties']['viaNodes'], ['node/2'])
        self.assertEqual(way_restriction['properties']['viaWays'], ['way/103'])
        restriction_members = {
            member['sourceEntityId']
            for member in node_restriction['properties']['sourceMemberships']
        }
        self.assertEqual(
            restriction_members, {
                'relation/900', 'way/100', 'way/101',
                'node/1', 'node/2', 'node/3',
            }
        )
        implicit_via_restriction = restrictions['relation/902']
        self.assertEqual(
            implicit_via_restriction['properties']['viaNodes'], ['node/3']
        )

        clipped_parts = features_by_id['way/106']
        self.assertEqual(
            [part['properties']['entityPart'] for part in clipped_parts],
            [0, 1],
        )
        self.assertEqual(
            {part['properties']['entityId'] for part in clipped_parts},
            {'way/106'},
        )
        expected_split_members = {
            'way/106', 'node/12', 'node/13', 'node/14', 'node/15', 'node/16',
        }
        self.assertEqual(
            {
                frozenset(
                    member['sourceEntityId']
                    for member in part['properties']['sourceMemberships']
                )
                for part in clipped_parts
            },
            {frozenset(expected_split_members)},
        )
        self.assertEqual(
            {part['properties']['entityVersion'] for part in clipped_parts},
            {1},
        )

    def test_disconnected_same_name_ways_share_a_group_without_connectors(self):
        inventory = inspect_road_inventory(
            self.sources, settlement_scope_index=self.empty_scope_index
        )

        main_street = next(
            group for group in inventory['streetGroups']
            if group['sourceNames'].get('name') == ['Main Street']
        )
        self.assertEqual(
            main_street['sourceWayIds'],
            ['way/100', 'way/101', 'way/102', 'way/110'],
        )
        self.assertEqual(main_street['entityId'], 'relation/500')
        self.assertEqual(inventory['ambiguousSourceGroups'], [])
        with self.assertRaises(RoadNormalizationError) as error:
            normalize_roads(
                self.sources, settlement_scope_index=self.empty_scope_index
            )
        self.assertIn(
            {'settlementEntityId': None, 'sourceWayIds': ['way/104']},
            error.exception.report['requiredStreetIdentities'],
        )

    def test_street_resolver_uses_relation_or_unique_raw_name_only(self):
        assignments = _street_identity_assignments(self.sources)
        major_street_id = assignments[(None, ('way/104',))]['entityId']
        side_street_id = assignments[(None, ('way/108',))]['entityId']
        east_walk_street_id = assignments[(None, ('way/111', 'way/113'))]['entityId']
        roundabout_street_id = assignments[(None, ('way/114',))]['entityId']
        north_street_id = assignments[(None, ('way/115', 'way/116'))]['entityId']
        collection = normalize_roads(
            self.sources,
            street_identity_assignments=assignments,
            settlement_scope_index=self.empty_scope_index,
        )
        reversed_sources = copy.deepcopy(self.sources)
        reversed_sources['roads'].reverse()
        reordered_collection = normalize_roads(
            reversed_sources,
            street_identity_assignments=assignments,
            settlement_scope_index=self.empty_scope_index,
        )
        self.assertEqual(collection, reordered_collection)
        resolver = build_street_resolver(collection, self.sources)

        self.assertEqual(
            resolver.resolve(address_relation_id=500),
            {'streetEntityId': 'relation/500'},
        )
        self.assertEqual(
            resolver.resolve(address_relation_id='relation/501'),
            {'streetEntityId': 'relation/501'},
        )
        self.assertEqual(
            resolver.resolve(address_name='National Road'),
            {'streetEntityId': major_street_id},
        )
        self.assertEqual(
            resolver.resolve(address_name='East Walk'),
            {'streetEntityId': east_walk_street_id},
        )
        self.assertEqual(
            resolver.resolve(address_name='North Avenue'),
            {'streetEntityId': north_street_id},
        )
        self.assertEqual(
            resolver.resolve(address_name='Roundabout Circle'),
            {'streetEntityId': roundabout_street_id},
        )
        self.assertEqual(
            resolver.resolve(address_name='Main Street'),
            {
                'conflict': 'ambiguous_source_name',
                'sourceName': 'Main Street',
                'candidateStreetEntityIds': sorted([
                    side_street_id,
                    'relation/500',
                ]),
            },
        )
        self.assertEqual(
            resolver.resolve(address_name='Unmatched Street'),
            {
                'conflict': 'unresolved_source_name',
                'sourceName': 'Unmatched Street',
                'candidateStreetEntityIds': [],
            },
        )

    def test_approved_street_identity_requires_exact_source_memberships(self):
        approved_mapping = _street_identity(self.sources, ['way/104'])
        assignments = _street_identity_assignments(self.sources)
        assignments.pop((None, ('way/104',)))
        collection = normalize_roads(
            self.sources,
            street_identity_assignments=assignments,
            approved_street_mappings=[approved_mapping],
            settlement_scope_index=self.empty_scope_index,
        )
        roads_by_id = {
            feature['properties']['entityId']: feature
            for feature in collection['features']
            if feature['properties']['entityId'].startswith('way/')
        }
        self.assertEqual(
            roads_by_id['way/104']['properties']['streetEntityId'],
            approved_mapping['entityId'],
        )

        wrong_membership = _street_identity(
            self.sources, ['way/104']
        )
        wrong_membership['entityId'] = 'derived:street-' + 'f' * 64
        wrong_membership['entityVersion'] = content_version({
            'entityId': wrong_membership['entityId'],
            'kind': 'street',
            'sourceMemberships': wrong_membership['sourceMemberships'],
        })
        assignments = _street_identity_assignments(self.sources)
        assignments[(None, ('way/104',))] = _street_identity(
            self.sources, ['way/104']
        )
        with self.assertRaises(RoadNormalizationError) as error:
            normalize_roads(
                self.sources,
                street_identity_assignments=assignments,
                approved_street_mappings=[wrong_membership],
                settlement_scope_index=self.empty_scope_index,
            )
        conflicts = error.exception.report['identityConflicts']
        self.assertEqual(
            conflicts[0]['reason'],
            'caller_identity_conflicts_with_approved_mapping',
        )

    def test_street_identity_rejects_a_fabricated_current_source_version(self):
        assignments = _street_identity_assignments(self.sources)
        identity = copy.deepcopy(assignments[(None, ('way/104',))])
        identity['sourceMemberships'][0]['sourceEntityVersion'] += 1
        assignments[(None, ('way/104',))] = identity

        with self.assertRaisesRegex(
            ValueError, 'street source memberships do not match'
        ):
            normalize_roads(
                self.sources,
                street_identity_assignments=assignments,
                settlement_scope_index=self.empty_scope_index,
            )

    def test_street_identity_rejects_duplicate_source_memberships(self):
        for has_conflicting_version in (False, True):
            with self.subTest(
                has_conflicting_version=has_conflicting_version
            ):
                assignments = _street_identity_assignments(self.sources)
                identity = copy.deepcopy(assignments[(None, ('way/104',))])
                duplicate = copy.deepcopy(identity['sourceMemberships'][0])
                if has_conflicting_version:
                    duplicate['sourceEntityVersion'] += 1
                identity['sourceMemberships'].append(duplicate)
                assignments[(None, ('way/104',))] = identity

                with self.assertRaisesRegex(
                    ValueError, 'street source memberships do not match'
                ):
                    normalize_roads(
                        self.sources,
                        street_identity_assignments=assignments,
                        settlement_scope_index=self.empty_scope_index,
                    )

    def test_approved_street_identity_uses_current_source_versions(self):
        approved_mapping = _street_identity(self.sources, ['way/104'])
        updated_sources = copy.deepcopy(self.sources)
        approved_source_ids = {
            membership['sourceEntityId']
            for membership in approved_mapping['sourceMemberships']
        }
        source_records = [
            *updated_sources['roads'],
            *updated_sources['road_node_identities'],
            *updated_sources['junction_nodes'],
        ]
        source_identities = {
            record['identity']['entityId']: record['identity']
            for record in source_records
        }
        for source_id in approved_source_ids:
            source_identity = source_identities[source_id]
            updated_version = source_identity['entityVersion'] + 1
            source_identity['entityVersion'] = updated_version
            source_identity['sourceMemberships'][0][
                'sourceEntityVersion'
            ] = updated_version

        assignments = _street_identity_assignments(updated_sources)
        assignments.pop((None, ('way/104',)))
        collection = normalize_roads(
            updated_sources,
            street_identity_assignments=assignments,
            approved_street_mappings=[approved_mapping],
            settlement_scope_index=self.empty_scope_index,
        )
        expected_identity = _street_identity(
            updated_sources, ['way/104']
        )
        street_feature = next(
            feature for feature in collection['features']
            if feature['properties'].get('kind') == 'street'
            and feature['properties']['entityId']
            == approved_mapping['entityId']
        )

        self.assertNotEqual(
            approved_mapping['sourceMemberships'],
            expected_identity['sourceMemberships'],
        )
        self.assertEqual(
            street_feature['properties']['entityId'],
            approved_mapping['entityId'],
        )
        self.assertEqual(
            street_feature['properties']['sourceMemberships'],
            expected_identity['sourceMemberships'],
        )
        self.assertNotEqual(
            street_feature['properties']['entityVersion'],
            approved_mapping['entityVersion'],
        )
        self.assertEqual(
            street_feature['properties']['entityVersion'],
            feature_content_version(street_feature),
        )

    def test_street_version_tracks_name_with_unchanged_memberships(self):
        initial_assignments = _street_identity_assignments(self.sources)
        initial_collection = normalize_roads(
            self.sources,
            street_identity_assignments=initial_assignments,
            settlement_scope_index=self.empty_scope_index,
        )
        initial_street = next(
            feature for feature in initial_collection['features']
            if feature['properties'].get('kind') == 'street'
            and 'way/104' in {
                membership['sourceEntityId']
                for membership in feature['properties']['sourceMemberships']
            }
        )
        renamed_sources = copy.deepcopy(self.sources)
        renamed_road = next(
            road for road in renamed_sources['roads']
            if road['identity']['entityId'] == 'way/104'
        )
        renamed_road['tags']['name'] = 'Renamed National Road'
        renamed_assignments = _street_identity_assignments(renamed_sources)
        renamed_collection = normalize_roads(
            renamed_sources,
            street_identity_assignments=renamed_assignments,
            settlement_scope_index=self.empty_scope_index,
        )
        renamed_street = next(
            feature for feature in renamed_collection['features']
            if feature['properties'].get('kind') == 'street'
            and feature['properties']['entityId']
            == initial_street['properties']['entityId']
        )
        repeated_collection = normalize_roads(
            renamed_sources,
            street_identity_assignments=renamed_assignments,
            settlement_scope_index=self.empty_scope_index,
        )
        repeated_street = next(
            feature for feature in repeated_collection['features']
            if feature['properties'].get('kind') == 'street'
            and feature['properties']['entityId']
            == initial_street['properties']['entityId']
        )

        self.assertEqual(
            renamed_street['properties']['sourceMemberships'],
            initial_street['properties']['sourceMemberships'],
        )
        self.assertNotEqual(
            renamed_street['properties']['entityVersion'],
            initial_street['properties']['entityVersion'],
        )
        self.assertEqual(
            repeated_street['properties']['entityVersion'],
            renamed_street['properties']['entityVersion'],
        )

    def test_approved_membership_mappings_report_change_and_merge_conflicts(self):
        previously_joined = _street_identity(
            self.sources, ['way/102', 'way/110']
        )
        split_sources = copy.deepcopy(self.sources)
        split_sources['roads'] = [
            road for road in split_sources['roads']
            if road['identity']['entityId'] != 'way/109'
        ]
        split_report = inspect_road_inventory(
            split_sources,
            approved_street_mappings=[previously_joined],
            settlement_scope_index=self.empty_scope_index,
        )
        split_conflict = next(
            conflict
            for conflict in split_report['approvedStreetMappingConflicts']
            if conflict['entityId'] == previously_joined['entityId']
        )
        self.assertEqual(
            split_conflict['reason'],
            'approved_identity_source_membership_changed',
        )

        previously_separate = [
            _street_identity(
                self.sources, ['way/102']
            ),
            _street_identity(
                self.sources, ['way/110']
            ),
        ]
        merge_report = inspect_road_inventory(
            self.sources,
            approved_street_mappings=previously_separate,
            settlement_scope_index=self.empty_scope_index,
        )
        merge_reasons = {
            conflict['reason']
            for conflict in merge_report['approvedStreetMappingConflicts']
        }
        self.assertIn(
            'approved_identities_merge_into_current_street_group',
            merge_reasons,
        )

    def test_missing_restriction_targets_are_reported_and_refused(self):
        invalid_sources = copy.deepcopy(self.sources)
        invalid_sources['restrictions'][0]['toWays'] = [9999]
        invalid_sources_before_normalization = copy.deepcopy(invalid_sources)

        inventory = inspect_road_inventory(
            invalid_sources, settlement_scope_index=self.empty_scope_index
        )
        self.assertEqual(
            inventory['unresolvedRestrictionReferences'][0]['missingWayIds'],
            [9999],
        )
        with self.assertRaises(RoadNormalizationError) as error:
            normalize_roads(
                invalid_sources,
                street_identity_assignments=(
                    _street_identity_assignments(self.sources)
                ),
                settlement_scope_index=self.empty_scope_index,
            )
        self.assertIn(
            'unresolvedRestrictionReferences', error.exception.report
        )
        self.assertEqual(invalid_sources, invalid_sources_before_normalization)

    def test_unconnected_restriction_via_node_is_reported_and_refused(self):
        invalid_sources = copy.deepcopy(self.sources)
        restriction = next(
            source for source in invalid_sources['restrictions']
            if source['identity']['entityId'] == 'relation/900'
        )
        restriction['viaNodes'] = [3]
        invalid_sources_before_normalization = copy.deepcopy(invalid_sources)

        inventory = inspect_road_inventory(
            invalid_sources, settlement_scope_index=self.empty_scope_index
        )
        self.assertEqual(
            inventory['impossibleRestrictionReferences'], [{
                'entityId': 'relation/900',
                'unconnectedViaNodeIds': [3],
                'disconnectedWayTransitions': [],
            }],
        )
        with self.assertRaises(RoadNormalizationError) as error:
            normalize_roads(
                invalid_sources,
                street_identity_assignments=(
                    _street_identity_assignments(self.sources)
                ),
                settlement_scope_index=self.empty_scope_index,
            )
        self.assertIn(
            'impossibleRestrictionReferences', error.exception.report
        )
        self.assertEqual(invalid_sources, invalid_sources_before_normalization)

    def test_inconsistent_source_node_position_is_refused_without_mutation(self):
        invalid_sources = copy.deepcopy(self.sources)
        node = next(
            source for source in invalid_sources['junction_nodes']
            if source['identity']['entityId'] == 'node/2'
        )
        node['coordinates'] = [0.0, 0.0]
        invalid_sources_before_normalization = copy.deepcopy(invalid_sources)

        with self.assertRaisesRegex(ValueError, 'position disagrees'):
            normalize_roads(
                invalid_sources,
                street_identity_assignments=(
                    _street_identity_assignments(self.sources)
                ),
                settlement_scope_index=self.empty_scope_index,
            )
        self.assertEqual(invalid_sources, invalid_sources_before_normalization)

    def test_selected_road_without_a_line_part_fails_without_partial_collection(self):
        invalid_sources = copy.deepcopy(self.sources)
        road = next(
            source for source in invalid_sources['roads']
            if source['identity']['entityId'] == 'way/107'
        )
        road['nodeIds'] = [18, 18]
        road['geometry']['coordinates'] = [[4.0, 4.0], [4.0, 4.0]]
        invalid_sources_before_normalization = copy.deepcopy(invalid_sources)

        with self.assertRaises(RoadNormalizationError) as error:
            normalize_roads(
                invalid_sources,
                street_identity_assignments=(
                    _street_identity_assignments(self.sources)
                ),
                settlement_scope_index=self.empty_scope_index,
            )
        self.assertEqual(error.exception.report['unemittedRoadGeometry'], ['way/107'])
        self.assertEqual(invalid_sources, invalid_sources_before_normalization)

    def test_validate_road_records_checks_membership_without_global_scan(self):
        roads = {
            'way/1': {
                'tags': {'highway': 'residential'},
                'geometry': {
                    'type': 'LineString',
                    'coordinates': [[0.0, 0.0], [1.0, 1.0]],
                },
                'nodeIds': [1, 2],
            },
        }

        class NoScanMapping:
            def __init__(self, present):
                self._present = set(present)

            def __contains__(self, key):
                return key in self._present

            def __iter__(self):
                raise AssertionError('road node membership must not scan all nodes')

            def keys(self):
                raise AssertionError('road node membership must not scan all nodes')

            def items(self):
                raise AssertionError('road node membership must not scan all nodes')

            def values(self):
                raise AssertionError('road node membership must not scan all nodes')

        _validate_road_records(roads, NoScanMapping(['node/1', 'node/2']))

        with self.assertRaisesRegex(
            ValueError, 'node memberships do not match raw way nodes'
        ):
            _validate_road_records(roads, NoScanMapping(['node/1']))

    def test_street_memberships_are_contributing_sources_only(self):
        """A street built from two named ways lists exactly those two ways;
        the road ways still list their nodes."""
        road_sources = _road_sources_with_way_ids(
            self.sources, {'way/100', 'way/101'}
        )
        roads_by_id = {
            road['identity']['entityId']: road
            for road in road_sources['roads']
        }
        roads_by_id['way/100']['tags']['name'] = 'Main Street'
        roads_by_id['way/101']['tags']['name'] = 'Main Street'
        road_sources['roads'][0]['geometry']['coordinates'] = [[1, 1], [2, 2]]
        road_sources['roads'][1]['geometry']['coordinates'] = [[2, 2], [3, 3]]

        assignments = allocate_initial_street_identities(
            road_sources, settlement_scope_index=self.empty_scope_index
        )
        collection = normalize_roads(
            road_sources,
            street_identity_assignments=assignments,
            settlement_scope_index=self.empty_scope_index,
        )

        street = next(
            feature for feature in collection['features']
            if feature['properties'].get('kind') == 'street'
        )
        street_members = {
            member['sourceEntityId']
            for member in street['properties']['sourceMemberships']
        }
        self.assertEqual(
            street_members,
            {'way/100', 'way/101'},
            'street memberships must be the contributing ways only'
        )
        self.assertNotIn('node/1', street_members)
        self.assertNotIn('node/2', street_members)

        # Road ways still list their nodes in the normalized collection
        features_by_id = {
            feature['properties']['entityId']: feature
            for feature in collection['features']
        }
        way100_normalized = features_by_id['way/100']
        way101_normalized = features_by_id['way/101']
        way100_members = {
            member['sourceEntityId']
            for member in way100_normalized['properties']['sourceMemberships']
        }
        way101_members = {
            member['sourceEntityId']
            for member in way101_normalized['properties']['sourceMemberships']
        }
        self.assertIn('node/1', way100_members)
        self.assertIn('node/2', way100_members)
        self.assertIn('node/2', way101_members)
        self.assertIn('node/3', way101_members)

    @staticmethod
    def _write_pbf_fixture(path, way_tag_overrides=None):
        writer = osmium.SimpleWriter(str(path))
        way_tag_overrides = way_tag_overrides or {}
        nodes = [
            (1, (1, 1), {}),
            (2, (2, 2), {'highway': 'traffic_signals', 'level': '0'}),
            (3, (3, 3), {}),
            (4, (4, 4), {}),
            (5, (5, 5), {}),
            (6, (6, 6), {}),
            (7, (7, 7), {}),
            (8, (20, 20), {}),
            (9, (21, 21), {}),
            (12, (-1, 7), {}),
            (13, (5, 7), {}),
            (14, (11, 7), {}),
            (15, (5, 8), {}),
            (16, (-1, 8), {}),
            (17, (2.5, 2.5), {'entrance': 'yes'}),
            (18, (4, 4), {'entrance': 'yes'}),
            (19, (4, 4.2), {}),
            (20, (4.2, 4.2), {}),
            (21, (4.2, 4), {}),
            (22, (5, 4), {}),
            (23, (5.5, 4), {}),
            (24, (5.5, 4.5), {}),
            (25, (5.5, 5), {}),
            (26, (4.5, 4), {'level': '7'}),
            (30, (9, 9), {
                'highway': 'crossing', 'crossing': 'unmarked',
                'crossing:markings': 'no',
            }),
            (31, (8, 1), {}),
            (32, (8.1, 1), {}),
            (33, (8.1, 1.1), {}),
            (34, (8, 1.1), {}),
            (35, (7.9, 1), {}),
            (36, (8.2, 1), {}),
            (47, (1.7, 1.6), {}),
            (48, (1.7, 1.7), {}),
            (49, (1.6, 1.7), {}),
        ]
        nodes.extend(
            (node_id, position, tags)
            for node_id, position, tags, _ in UNOWNED_NODE_FIXTURE
        )
        for node_id, position, tags in nodes:
            writer.add_node(osmium.osm.mutable.Node(
                id=node_id, version=1, location=position, tags=tags
            ))

        ways = [
            (100, [1, 2], {'highway': 'residential', 'name': 'Main Street', 'ref': 'R-1'}),
            (101, [2, 3], {'highway': 'residential', 'name': 'Main Street', 'bridge': 'yes', 'layer': '1'}),
            (102, [4, 5], {'highway': 'residential', 'name': 'Main Street'}),
            (103, [2, 17, 3], {'highway': 'path', 'name': 'Footway Road'}),
            (104, [8, 9], {'highway': 'primary', 'name': 'National Road'}),
            (105, [8, 9], {'highway': 'residential', 'name': 'Outside Road'}),
            (106, [12, 13, 14, 15, 16], {'highway': 'residential', 'name': 'Cut Road'}),
            (107, [18, 26, 22], {'highway': 'residential'}),
            (108, [2, 4], {
                'highway': 'residential', 'name': 'Side Avenue',
                'name:en': 'Main Street',
            }),
            (109, [5, 6], {'highway': 'primary_link'}),
            (110, [6, 7], {
                'highway': 'residential', 'name': 'Main Street',
            }),
            (111, [22, 23], {'highway': 'footway', 'name': 'East Walk'}),
            (112, [23, 24], {
                'highway': 'footway', 'footway': 'crossing',
            }),
            (113, [24, 25], {'highway': 'footway', 'name': 'East Walk'}),
            (114, [31, 32, 33, 34, 31], {
                'highway': 'residential', 'junction': 'roundabout',
                'name': 'Roundabout Circle',
            }),
            (115, [35, 31], {
                'highway': 'residential', 'name': 'North Avenue',
            }),
            (116, [33, 36], {
                'highway': 'residential', 'name': 'North Avenue',
            }),
            (2000, [18, 19, 20, 21, 18], {'building': 'yes'}),
            (2001, [46, 47, 48, 49, 46], {'building': 'yes'}),
        ]
        for way_id, node_ids, tags in ways:
            corrected_fixture_tags = {
                **tags,
                **way_tag_overrides.get(way_id, {}),
            }
            writer.add_way(osmium.osm.mutable.Way(
                id=way_id, version=1, nodes=node_ids,
                tags=corrected_fixture_tags,
            ))

        relations = [
            osmium.osm.mutable.Relation(
                id=500,
                version=1,
                members=[('w', 100, 'street'), ('w', 101, 'street')],
                tags={
                    'type': 'associatedStreet', 'name': 'Main Street',
                    'name:en': 'Main Street EN',
                },
            ),
            osmium.osm.mutable.Relation(
                id=501,
                version=1,
                members=[('w', 103, 'street')],
                tags={'type': 'street', 'name': 'Footway Road'},
            ),
            osmium.osm.mutable.Relation(
                id=900,
                version=1,
                members=[('w', 100, 'from'), ('n', 2, 'via'), ('w', 101, 'to')],
                tags={'type': 'restriction', 'restriction': 'no_u_turn'},
            ),
            osmium.osm.mutable.Relation(
                id=901,
                version=1,
                members=[('w', 100, 'from'), ('w', 103, 'via'), ('w', 101, 'to')],
                tags={'type': 'restriction', 'restriction': 'no_left_turn'},
            ),
            osmium.osm.mutable.Relation(
                id=902,
                version=1,
                members=[('w', 101, 'from'), ('n', 3, 'via'), ('w', 103, 'to')],
                tags={'type': 'restriction', 'restriction': 'no_u_turn'},
            ),
            osmium.osm.mutable.Relation(
                id=903,
                version=1,
                members=[('w', 100, 'from'), ('n', 999, 'via'), ('w', 9999, 'to')],
                tags={'type': 'restriction', 'restriction': 'no_left_turn'},
            ),
        ]
        for relation in relations:
            writer.add_relation(relation)
        writer.close()


if __name__ == '__main__':
    unittest.main()
