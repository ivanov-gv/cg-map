"""Behavioral tests for explicit remaining-domain normalization."""

import base64
import copy
import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from data.tools.osm_extract.identity import content_version
from data.tools.osm_extract.remaining_domains import (
    _build_feed_records,
    _group_feed_patterns,
    _feed_patterns,
    _feed_plan,
    _trip_source_entity_id,
    normalize_and_write,
    normalize_remaining_domains,
    plan_remaining_identity_allocations,
    recover_pinned_osm_source,
)


CONTENT_VERSION = 'sha256:' + 'a' * 64
FIXED_LOCAL_IDS = [
    'local:11111111-1111-4111-8111-111111111111',
    'local:22222222-2222-4222-8222-222222222222',
    'local:33333333-3333-4333-8333-333333333333',
    'local:44444444-4444-4444-8444-444444444444',
    'local:55555555-5555-4555-8555-555555555555',
    'local:66666666-6666-4666-8666-666666666666',
    'local:77777777-7777-4777-8777-777777777777',
    'local:88888888-8888-4888-8888-888888888888',
    'local:99999999-9999-4999-8999-999999999999',
    'local:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'local:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    'local:cccccccc-cccc-4ccc-8ccc-cccccccccccc',
]


def feature(geometry, properties):
    """Build a small GeoJSON feature without changing its supplied facts."""
    return {
        'type': 'Feature',
        'geometry': geometry,
        'properties': properties,
    }


def collection(features):
    """Build a versioned source collection for normalizer fixtures."""
    return {
        'type': 'FeatureCollection',
        'entitySchemaVersion': 1,
        'features': features,
    }


def make_sources():
    """Return independent tiny source inputs with legacy-only fields."""
    return {
        'contours': collection([
            feature(
                {'type': 'LineString', 'coordinates': [[19.0, 42.0], [19.1, 42.1]]},
                {
                    'entityId': 'derived:contour-test',
                    'entityVersion': CONTENT_VERSION,
                    'kind': 'contour',
                    'elevation': 100,
                    'index': True,
                },
            ),
        ]),
        'summits': collection([
            feature(
                {'type': 'Point', 'coordinates': [19.2, 42.2]},
                {
                    'entityId': 'node/10',
                    'entityVersion': 3,
                    'kind': 'summit',
                    'natural': 'peak',
                    'name': 'Test summit',
                    'ele': 125,
                    'demElevation': 120.5,
                    'heightCheck': 'ok',
                    'mismatch': False,
                    'mismatchReasons': [],
                    'enclosingContourElevation': None,
                    'surroundingDemElevation': 120.2,
                },
            ),
        ]),
        'canyonRims': collection([
            feature(
                {'type': 'LineString', 'coordinates': [[19.0, 42.0], [19.1, 42.1]]},
                {
                    'entityId': 'derived:canyon-rim-alpha',
                    'entityVersion': CONTENT_VERSION,
                    'entityPart': 0,
                    'kind': 'canyon-rim',
                    'method': 'dem-canyon-bank',
                    'bank': 'left',
                    'height': 25,
                    'river': 'Old river-name copy',
                    'lengthMetres': 500,
                },
            ),
            feature(
                {'type': 'LineString', 'coordinates': [[19.2, 42.0], [19.3, 42.1]]},
                {
                    'entityId': 'way/201',
                    'entityVersion': 7,
                    'kind': 'canyon-rim',
                    'method': 'osm-cliff',
                    'bank': 'right',
                    'height': 12,
                    'river': 'No required river',
                    'lengthMetres': 90,
                },
            ),
        ]),
        'bridges': collection([
            feature(
                {'type': 'Polygon', 'coordinates': [[[19.0, 42.0], [19.1, 42.0], [19.1, 42.1], [19.0, 42.0]]]},
                {
                    'entityId': 'derived:bridge-traced-test',
                    'entityVersion': CONTENT_VERSION,
                    'kind': 'bridge',
                    'method': 'traced',
                    'sourceRoadIds': ['way/900'],
                },
            ),
            feature(
                {'type': 'Polygon', 'coordinates': [[[19.2, 42.0], [19.3, 42.0], [19.3, 42.1], [19.2, 42.0]]]},
                {
                    'entityId': 'way/202',
                    'entityVersion': 4,
                    'kind': 'bridge',
                    'method': 'osm',
                    'osmTag': 'man_made=bridge',
                    'name': 'Mapped bridge',
                },
            ),
        ]),
        'railways': collection([
            feature(
                {'type': 'LineString', 'coordinates': [[19.0, 42.0], [19.1, 42.1]]},
                {
                    'entityId': 'way/203',
                    'entityVersion': 6,
                    'kind': 'rail',
                    'osmTag': 'railway=rail',
                    'name': 'Test railway',
                    'gauge': '1435',
                    'bridge': 'viaduct',
                    'tunnel': 'no',
                    'layer': '1',
                },
            ),
        ]),
        'transportStops': collection([
            feature(
                {'type': 'Point', 'coordinates': [19.25, 42.45]},
                {
                    'entityId': 'epodgorica:7',
                    'entityVersion': CONTENT_VERSION,
                    'name': 'Feed stop seven',
                    'stopId': '7',
                    'lines': ['R'],
                    'side': 'left',
                },
            ),
            feature(
                {'type': 'Point', 'coordinates': [19.26, 42.46]},
                {
                    'entityId': 'epodgorica:8',
                    'entityVersion': CONTENT_VERSION,
                    'name': 'Feed stop eight',
                    'stopId': '8',
                },
            ),
        ]),
        'transitRoutes': {
            'version': 1,
            'retrievedAt': '2026-10-18T19:54:19.226051+00:00',
            'source': 'https://example.test/osm-routes',
            'routes': [{
                'number': 'X',
                'name': 'Route X',
                'network': 'intercity',
                'directions': [{
                    'entityId': 'relation/100',
                    'entityVersion': 4,
                    'fromMunicipality': 'ME-01',
                    'toMunicipality': 'ME-02',
                    'headsign': 'North to south',
                    'stops': [
                        {'id': 'node/1', 'name': 'Must not be copied', 'coordinates': [19.1, 42.1]},
                        {'turn': [19.15, 42.15]},
                        {'id': 'node/2', 'name': '', 'coordinates': [19.2, 42.2]},
                    ],
                }],
            }],
        },
        'transitNetwork': {
            'version': 1,
            'retrievedAt': '2026-10-18T19:54:19.226051+00:00',
            'source': 'https://example.test/feed',
            'stops': {
                '7': {'name': 'Feed stop seven', 'coordinates': [19.25, 42.45]},
                '8': {'name': 'Feed stop eight', 'coordinates': [19.26, 42.46]},
            },
            'patterns': [
                {
                    'route': 'R',
                    'name': 'Test route',
                    'headsign': 'Seven to eight',
                    'sampleTrip': 'R_AB_trip_one',
                    'stops': ['7', '8', '7'],
                    'offsets': [0, 10, 20],
                },
                {
                    'route': 'R',
                    'name': 'Test route',
                    'headsign': 'Seven to eight',
                    'sampleTrip': 'R_AB_trip_two',
                    'stops': ['7', '8', '7'],
                    'offsets': [0, 12, 24],
                },
                {
                    'route': 'R',
                    'name': 'Test route',
                    'headsign': 'Seven to eight',
                    'sampleTrip': 'R_AB_trip_three',
                    'stops': ['7', '8'],
                    'offsets': [0, 9],
                },
                {
                    'route': 'R',
                    'name': 'Test route',
                    'headsign': 'Eight to seven',
                    'sampleTrip': 'R_BA_trip_one',
                    'stops': ['8', '7'],
                    'offsets': [0, 8],
                },
            ],
        },
    }


def make_osm_source():
    """Return pinned-source facts required by the small route fixture."""
    return {
        'replicationTimestamp': '2026-11-20T21:21:21Z',
        'sha256': '70de54274bad52be8452852995f34280b5cbf37f2bbb207dcf56cb90410a3a5b',
        'nodes': {
            'node/1': {
                'version': 5,
                'coordinates': [19.11, 42.11],
                'tags': {'name': 'Pinned stop one'},
            },
            'node/2': {
                'version': 8,
                'coordinates': [19.22, 42.22],
                'tags': {},
            },
        },
        'relations': {
            'relation/100': {
                'version': 4,
                'tags': {'type': 'route', 'route': 'bus'},
                'routeMasterIds': ['relation/200'],
            },
        },
        'routeMasters': {
            'relation/200': {
                'version': 2,
                'memberRelationIds': ['relation/100'],
            },
        },
    }


def allocate_planned_ids(plan):
    """Supply explicit stable IDs for each unresolved logical transit record."""
    allocations = {}
    next_id = 0
    for allocation_type, entries in plan.items():
        allocations[allocation_type] = {}
        for entry in entries:
            allocations[allocation_type][entry['key']] = FIXED_LOCAL_IDS[next_id]
            next_id += 1
    return allocations


def allocate_feed_ids(plan):
    """Supply caller-owned IDs so reviewed feed records can be built in tests."""
    allocations = {}
    next_id = 1
    for record_type in ('lines', 'directions', 'variants', 'timingProfiles'):
        allocations[record_type] = {}
        for key in sorted(plan[record_type]):
            allocations[record_type][key] = (
                f'local:{next_id:08x}-0000-4000-8000-000000000000'
            )
            next_id += 1
    return allocations


class TestRemainingDomainNormalization(unittest.TestCase):
    """Test source facts, lineage, and retirement behavior."""

    def setUp(self):
        self.sources = make_sources()
        self.osm_source = make_osm_source()
        self.plan = plan_remaining_identity_allocations(
            self.sources,
            self.osm_source,
        )
        self.allocations = allocate_planned_ids(self.plan)

    def normalize(self, **overrides):
        options = {
            'identity_allocations': self.allocations,
            'osm_source': self.osm_source,
            'river_associations': {
                'derived:canyon-rim-alpha': 'way/300',
            },
            'owner_fact_transfers': {
                'node/10': {
                    'facts': {
                        'amenity': 'viewpoint',
                        'tourism': 'attraction',
                    },
                    'sourceMemberships': [
                        {
                            'sourceEntityId': 'node/10',
                            'sourceEntityVersion': 3,
                        },
                    ],
                },
            },
        }
        options.update(overrides)
        return normalize_remaining_domains(self.sources, **options)

    def normalize_without_explicit_ids(self, sources=None, **overrides):
        normalization_sources = self.sources if sources is None else sources
        options = {
            'osm_source': self.osm_source,
            'river_associations': {
                'derived:canyon-rim-alpha': 'way/300',
            },
            'owner_fact_transfers': {
                'node/10': {
                    'facts': {
                        'amenity': 'viewpoint',
                        'tourism': 'attraction',
                    },
                    'sourceMemberships': [
                        {
                            'sourceEntityId': 'node/10',
                            'sourceEntityVersion': 3,
                        },
                    ],
                },
            },
        }
        options.update(overrides)
        return normalize_remaining_domains(normalization_sources, **options)

    def test_owner_features_keep_geometry_and_known_facts_only(self):
        result = self.normalize()
        documents = result['documents']

        relief = documents['relief.geojson']['features']
        contour = next(item for item in relief if item['properties']['kind'] == 'contour')
        summit = next(item for item in relief if item['properties']['kind'] == 'summit')
        self.assertEqual(contour['geometry'], self.sources['contours']['features'][0]['geometry'])
        self.assertEqual(contour['properties']['elevation'], 100)
        self.assertNotIn('index', contour['properties'])
        self.assertEqual(summit['geometry'], self.sources['summits']['features'][0]['geometry'])
        self.assertEqual(summit['properties']['ele'], 125)
        self.assertNotIn('natural', summit['properties'])
        self.assertNotIn('demElevation', summit['properties'])
        self.assertNotIn('heightCheck', summit['properties'])
        self.assertNotIn('mismatchReasons', summit['properties'])
        self.assertEqual(summit['properties']['amenity'], 'viewpoint')
        self.assertEqual(summit['properties']['tourism'], 'attraction')
        self.assertEqual(len(summit['properties']['sourceMemberships']), 1)

        rims = documents['canyon-rims.geojson']['features']
        linked_rim = next(item for item in rims if item['properties']['entityId'] == 'derived:canyon-rim-alpha')
        unlinked_rim = next(item for item in rims if item['properties']['entityId'] == 'way/201')
        self.assertEqual(linked_rim['properties']['riverEntityId'], 'way/300')
        self.assertNotIn('river', linked_rim['properties'])
        self.assertNotIn('lengthMetres', linked_rim['properties'])
        self.assertNotIn('riverEntityId', unlinked_rim['properties'])
        self.assertEqual(unlinked_rim['properties']['height'], 12)
        self.assertEqual(result['report']['unresolved']['riverAssociations'], [])
        self.assertEqual(result['report']['retired']['rimRiverNames'], 2)
        self.assertEqual(
            result['report']['retired']['rimRiverNameValues'],
            [
                {
                    'rimEntityId': 'derived:canyon-rim-alpha',
                    'legacyRiverName': 'Old river-name copy',
                    'entityPart': 0,
                },
                {
                    'rimEntityId': 'way/201',
                    'legacyRiverName': 'No required river',
                },
            ],
        )
        self.assertTrue(result['report']['complete'])

        bridges = documents['bridges.geojson']['features']
        self.assertEqual(len(bridges), 1)
        self.assertEqual(bridges[0]['properties']['entityId'], 'way/202')
        self.assertEqual(bridges[0]['geometry'], self.sources['bridges']['features'][1]['geometry'])
        self.assertEqual(result['report']['retired']['tracedBridgeCount'], 1)

        rail = documents['railways.geojson']['features'][0]
        self.assertEqual(rail['geometry'], self.sources['railways']['features'][0]['geometry'])
        self.assertNotIn('osmTag', rail['properties'])
        self.assertEqual(rail['properties']['bridge'], 'viaduct')
        self.assertEqual(rail['properties']['tunnel'], 'no')
        self.assertEqual(rail['properties']['layer'], '1')
        self.assertEqual(
            result['report']['retired']['railwaySourceTags'],
            [{'entityId': 'way/203', 'tag': 'railway=rail'}],
        )

    def test_stop_union_and_transit_records_use_one_source_fact_owner(self):
        documents = self.normalize()['documents']
        stops = documents['transport-stops.geojson']['features']
        stop_by_id = {item['properties']['entityId']: item for item in stops}
        self.assertEqual(set(stop_by_id), {'epodgorica:7', 'epodgorica:8', 'node/1', 'node/2'})
        self.assertEqual(stop_by_id['node/1']['geometry']['coordinates'], [19.11, 42.11])
        self.assertEqual(stop_by_id['node/1']['properties']['name'], 'Pinned stop one')
        self.assertNotIn('name', stop_by_id['node/2']['properties'])
        self.assertNotIn('stopId', stop_by_id['epodgorica:7']['properties'])
        self.assertNotIn('lines', stop_by_id['epodgorica:7']['properties'])
        self.assertNotIn('side', stop_by_id['epodgorica:7']['properties'])

        routes = documents['transit-routes.json']
        feed_route = next(
            line for line in routes['lines']
            if line['entityId'] in {
                allocation
                for allocation in self.allocations['lines'].values()
            }
        )
        feed_directions = [
            direction for direction in routes['directions']
            if direction['lineEntityId'] == feed_route['entityId']
        ]
        self.assertEqual({item['headsign'] for item in feed_directions}, {'Seven to eight', 'Eight to seven'})
        repeated_variant = next(
            variant for variant in routes['variants']
            if variant['stops'] == ['epodgorica:7', 'epodgorica:8', 'epodgorica:7']
        )
        self.assertEqual(
            [profile['offsets'] for profile in routes['timingProfiles']
             if profile['variantEntityId'] == repeated_variant['entityId']],
            [[0, 10, 20], [0, 12, 24]],
        )
        alternate_sequence_variant = next(
            variant for variant in routes['variants']
            if variant['stops'] == ['epodgorica:7', 'epodgorica:8']
        )
        self.assertNotEqual(alternate_sequence_variant['entityId'], repeated_variant['entityId'])
        directions_by_id = {
            direction['entityId']: direction
            for direction in routes['directions']
        }
        self.assertEqual(
            directions_by_id[alternate_sequence_variant['directionEntityId']]['headsign'],
            'Seven to eight',
        )
        self.assertNotIn('headsign', alternate_sequence_variant)
        self.assertEqual(
            {profile['provenance']['sampleTrip'] for profile in routes['timingProfiles']},
            {
                'R_AB_trip_one',
                'R_AB_trip_two',
                'R_AB_trip_three',
                'R_BA_trip_one',
            },
        )
        direct_profile = next(
            profile for profile in routes['timingProfiles']
            if profile['provenance']['sampleTrip'] == 'R_AB_trip_one'
        )
        trip_entity_id = _trip_source_entity_id('R_AB_trip_one')
        self.assertEqual(direct_profile['entityId'], trip_entity_id)
        self.assertEqual(
            direct_profile['sourceMemberships'],
            [{
                'sourceEntityId': trip_entity_id,
                'sourceEntityVersion': direct_profile['entityVersion'],
            }],
        )
        osm_variant = next(
            variant for variant in routes['variants']
            if variant['directionEntityId'] == 'relation/100'
        )
        self.assertEqual(
            osm_variant['stops'],
            ['node/1', {'turn': [19.15, 42.15]}, 'node/2'],
        )
        self.assertFalse(any(
            profile['variantEntityId'] == osm_variant['entityId']
            for profile in routes['timingProfiles']
        ))
        self.assertFalse(any(
            'coordinates' in occurrence or 'name' in occurrence
            for variant in routes['variants']
            for occurrence in variant['stops']
            if isinstance(occurrence, dict)
        ))
        self.assertFalse(any(
            'fromMunicipality' in direction or 'toMunicipality' in direction
            for direction in routes['directions']
        ))
        allocated_line = next(
            entry for entry in self.normalize()['report']['identityAllocationPlan']['lines']
            if entry['entityId'] == feed_route['entityId']
        )
        self.assertIn('R_AB_trip_one', allocated_line['sourceKeys'])
        feed_membership_ids = {
            membership['sourceEntityId']
            for membership in feed_route['sourceMemberships']
        }
        self.assertIn(trip_entity_id, feed_membership_ids)

    def test_opaque_trip_key_stays_raw_and_has_content_version_membership(self):
        sources = copy.deepcopy(self.sources)
        raw_trip_id = '15/7_AB_trip_one'
        sources['transitNetwork']['patterns'][0]['sampleTrip'] = raw_trip_id
        plan = plan_remaining_identity_allocations(sources, self.osm_source)
        allocations = allocate_planned_ids(plan)

        result = normalize_remaining_domains(
            sources,
            identity_allocations=allocations,
            osm_source=self.osm_source,
        )
        routes = result['documents']['transit-routes.json']
        profile = next(
            item for item in routes['timingProfiles']
            if item['provenance']['sampleTrip'] == raw_trip_id
        )
        trip_entity_id = _trip_source_entity_id(raw_trip_id)
        source_pattern = sources['transitNetwork']['patterns'][0]
        trip_version = content_version(source_pattern)
        self.assertEqual(profile['entityId'], trip_entity_id)
        self.assertEqual(profile['entityVersion'], trip_version)
        self.assertEqual(
            profile['sourceMemberships'],
            [{
                'sourceEntityId': trip_entity_id,
                'sourceEntityVersion': trip_version,
            }],
        )
        self.assertEqual(profile['provenance']['sampleTrip'], raw_trip_id)
        self.assertEqual(result['report']['identityAllocationPlan']['timingProfiles'], [])
        self.assertEqual(result['report']['sourceMembershipLimitations'], [])
        self.assertTrue(result['report']['complete'])

    def test_trip_identity_encoding_is_uniform_reversible_and_deterministic(self):
        raw_trip_ids = (
            'R_AB_trip_one',
            '15/7_AB_sub_T01',
            'Ž/š_Маршрут_AB',
        )
        identity_prefix = 'epodgorica:trip-'

        for raw_trip_id in raw_trip_ids:
            with self.subTest(raw_trip_id=raw_trip_id):
                trip_entity_id = _trip_source_entity_id(raw_trip_id)
                self.assertEqual(
                    trip_entity_id,
                    _trip_source_entity_id(raw_trip_id),
                )
                self.assertIsInstance(trip_entity_id, str)
                self.assertTrue(trip_entity_id.startswith(identity_prefix))
                encoded_key = trip_entity_id[len(identity_prefix):]
                self.assertNotIn('=', encoded_key)
                padding = '=' * (-len(encoded_key) % 4)
                decoded_trip_id = base64.urlsafe_b64decode(
                    encoded_key + padding
                ).decode('utf-8')
                self.assertEqual(decoded_trip_id, raw_trip_id)

    def test_all_reviewed_feed_profiles_have_source_memberships(self):
        data_directory = Path(__file__).resolve().parents[1]
        source_path = data_directory / 'sources' / 'transit-network.json'
        source_bytes = source_path.read_bytes()
        feed_document = json.loads(source_bytes)
        source_provenance = json.loads(
            (data_directory / 'sources' / 'transit-network.provenance.json')
            .read_text(encoding='utf-8')
        )
        self.assertEqual(
            hashlib.sha256(source_bytes).hexdigest(),
            source_provenance['sha256'],
        )
        self.assertEqual(
            len(feed_document['patterns']),
            source_provenance['patterns'],
        )

        feed_groups = _group_feed_patterns(_feed_patterns(feed_document))
        feed_plan = _feed_plan(feed_groups)
        allocations = allocate_feed_ids(feed_plan)
        lines, directions, variants, profiles = _build_feed_records(
            feed_document,
            allocations,
            feed_groups,
        )
        expected_patterns = {
            pattern['sampleTrip']: pattern
            for pattern in feed_document['patterns']
        }
        profiles_by_trip = {
            profile['provenance']['sampleTrip']: profile
            for profile in profiles
        }
        feed_stop_ids = {
            f"epodgorica:{stop_id}"
            for stop_id in feed_document['stops']
        }
        logical_entity_ids = {
            record['entityId']
            for record in lines + directions + variants
        }
        profile_entity_ids = {
            profile['entityId']
            for profile in profiles
        }

        self.assertEqual(len(profiles), source_provenance['patterns'])
        self.assertEqual(set(profiles_by_trip), set(expected_patterns))
        self.assertEqual(len(profile_entity_ids), len(profiles))
        self.assertTrue(profile_entity_ids.isdisjoint(feed_stop_ids))
        self.assertTrue(profile_entity_ids.isdisjoint(logical_entity_ids))
        for raw_trip_id, source_pattern in expected_patterns.items():
            profile = profiles_by_trip[raw_trip_id]
            trip_entity_id = _trip_source_entity_id(raw_trip_id)
            trip_version = content_version(source_pattern)
            self.assertEqual(profile['entityId'], trip_entity_id)
            self.assertEqual(profile['entityVersion'], trip_version)
            self.assertEqual(
                profile['sourceMemberships'],
                [{
                    'sourceEntityId': trip_entity_id,
                    'sourceEntityVersion': trip_version,
                }],
            )

    def test_missing_allocation_uses_deterministic_source_membership_ids(self):
        result = self.normalize_without_explicit_ids()
        route_document = result['documents']['transit-routes.json']

        self.assertTrue(result['report']['complete'])
        self.assertEqual(result['report']['unresolved']['identityAllocations'], [])
        self.assertNotIn('transit-routes.json', result['report']['missingDocuments'])
        for record_type in ('lines', 'directions', 'variants'):
            local_records = [
                record
                for record in route_document[record_type]
                if record['entityId'].startswith('local:')
            ]
            self.assertTrue(local_records)
            for record in local_records:
                self.assertTrue(record['sourceMemberships'])

    def test_incomplete_explicit_allocations_block_transit_document(self):
        result = normalize_remaining_domains(
            self.sources,
            identity_allocations={},
            osm_source=self.osm_source,
        )

        self.assertNotIn('transit-routes.json', result['documents'])
        self.assertIn('transit-routes.json', result['report']['missingDocuments'])
        self.assertTrue(result['report']['unresolved']['identityAllocations'])
        self.assertFalse(result['report']['complete'])

    def test_prior_identity_conflict_with_explicit_allocation_blocks_transit(self):
        prior_routes = self.normalize_without_explicit_ids()['documents'][
            'transit-routes.json'
        ]
        result = normalize_remaining_domains(
            self.sources,
            identity_allocations=self.allocations,
            osm_source=self.osm_source,
            prior_transit_document=prior_routes,
        )
        allocation_conflicts = result['report']['unresolved'][
            'identityAllocations'
        ]

        self.assertNotIn('transit-routes.json', result['documents'])
        self.assertTrue(any(
            conflict['reason']
            == 'explicit identity allocation conflicts with prior membership identity'
            for conflict in allocation_conflicts
        ))
        self.assertFalse(result['report']['complete'])

    def test_local_transit_ids_are_reproducible_across_runs(self):
        first_routes = self.normalize_without_explicit_ids()['documents'][
            'transit-routes.json'
        ]
        second_routes = self.normalize_without_explicit_ids()['documents'][
            'transit-routes.json'
        ]

        for record_type in ('lines', 'directions', 'variants'):
            first_memberships = {
                record['entityId']: record['sourceMemberships']
                for record in first_routes[record_type]
                if record['entityId'].startswith('local:')
            }
            second_memberships = {
                record['entityId']: record['sourceMemberships']
                for record in second_routes[record_type]
                if record['entityId'].startswith('local:')
            }
            self.assertEqual(first_memberships, second_memberships)

    def test_local_transit_ids_ignore_display_facts_and_input_order(self):
        original_routes = self.normalize_without_explicit_ids()['documents'][
            'transit-routes.json'
        ]
        changed_sources = copy.deepcopy(self.sources)
        changed_sources['transitNetwork']['patterns'].reverse()
        for pattern in changed_sources['transitNetwork']['patterns']:
            pattern['name'] = 'Renamed route'
            if '_AB_' in pattern['sampleTrip']:
                pattern['headsign'] = 'Renamed outbound'
            else:
                pattern['headsign'] = 'Renamed inbound'
        changed_sources['transitNetwork']['stops']['7']['coordinates'] = [
            19.3,
            42.3,
        ]

        changed_routes = self.normalize_without_explicit_ids(
            changed_sources,
        )['documents']['transit-routes.json']

        for record_type in ('lines', 'directions', 'variants'):
            original_ids_by_memberships = {
                tuple(sorted(
                    membership['sourceEntityId']
                    for membership in record['sourceMemberships']
                )): record['entityId']
                for record in original_routes[record_type]
                if record['entityId'].startswith('local:')
            }
            changed_ids_by_memberships = {
                tuple(sorted(
                    membership['sourceEntityId']
                    for membership in record['sourceMemberships']
                )): record['entityId']
                for record in changed_routes[record_type]
                if record['entityId'].startswith('local:')
            }
            self.assertEqual(
                original_ids_by_memberships,
                changed_ids_by_memberships,
            )

    def test_prior_transit_ids_win_for_matching_source_memberships(self):
        original_routes = self.normalize_without_explicit_ids()['documents'][
            'transit-routes.json'
        ]
        prior_routes = copy.deepcopy(original_routes)
        prior_ids_by_memberships = {}
        replaced_ids = {}
        prior_id_number = 1
        for record_type in ('lines', 'directions', 'variants'):
            for record in prior_routes[record_type]:
                if not record['entityId'].startswith('local:'):
                    continue
                membership_ids = tuple(sorted(
                    membership['sourceEntityId']
                    for membership in record['sourceMemberships']
                ))
                prior_entity_id = (
                    'local:00000000-0000-4000-8000-'
                    f'{prior_id_number:012x}'
                )
                prior_id_number += 1
                prior_ids_by_memberships[(record_type, membership_ids)] = prior_entity_id
                replaced_ids[record['entityId']] = prior_entity_id
                record['entityId'] = prior_entity_id

        for direction in prior_routes['directions']:
            direction['lineEntityId'] = replaced_ids.get(
                direction['lineEntityId'],
                direction['lineEntityId'],
            )
        for variant in prior_routes['variants']:
            variant['directionEntityId'] = replaced_ids.get(
                variant['directionEntityId'],
                variant['directionEntityId'],
            )
        for profile in prior_routes['timingProfiles']:
            profile['variantEntityId'] = replaced_ids.get(
                profile['variantEntityId'],
                profile['variantEntityId'],
            )

        result = self.normalize_without_explicit_ids(
            prior_transit_document=prior_routes,
        )
        normalized_routes = result['documents']['transit-routes.json']
        reused_memberships = {}
        for record_type in ('lines', 'directions', 'variants'):
            for record in normalized_routes[record_type]:
                membership_ids = tuple(sorted(
                    membership['sourceEntityId']
                    for membership in record['sourceMemberships']
                ))
                key = (record_type, membership_ids)
                if key in prior_ids_by_memberships:
                    reused_memberships[key] = record['entityId']

        self.assertEqual(reused_memberships, prior_ids_by_memberships)
        self.assertEqual(
            result['report']['identityMembershipChanges'],
            {'added': [], 'removed': []},
        )

    def test_changed_transit_membership_gets_new_id_and_is_reported(self):
        prior_routes = self.normalize_without_explicit_ids()['documents'][
            'transit-routes.json'
        ]
        changed_sources = copy.deepcopy(self.sources)
        changed_sources['transitNetwork']['patterns'][0][
            'sampleTrip'
        ] = 'R_AB_replacement_trip'

        result = self.normalize_without_explicit_ids(
            changed_sources,
            prior_transit_document=prior_routes,
        )
        updated_routes = result['documents']['transit-routes.json']
        previous_line = next(
            line for line in prior_routes['lines']
            if line.get('number') == 'R'
        )
        updated_line = next(
            line for line in updated_routes['lines']
            if line.get('number') == 'R'
        )
        self.assertNotEqual(previous_line['entityId'], updated_line['entityId'])

        changed_memberships = result['report']['identityMembershipChanges']
        previous_source_ids = {
            membership['sourceEntityId']
            for membership in previous_line['sourceMemberships']
        }
        updated_source_ids = {
            membership['sourceEntityId']
            for membership in updated_line['sourceMemberships']
        }
        self.assertTrue(any(
            change['recordType'] == 'line'
            and set(change['sourceEntityIds']) == previous_source_ids
            for change in changed_memberships['removed']
        ))
        self.assertTrue(any(
            change['recordType'] == 'line'
            and set(change['sourceEntityIds']) == updated_source_ids
            for change in changed_memberships['added']
        ))

    def test_split_source_parts_keep_parent_identity_and_distinct_parts(self):
        sources = copy.deepcopy(self.sources)
        second_part = copy.deepcopy(sources['canyonRims']['features'][1])
        second_part['properties']['entityPart'] = 1
        sources['canyonRims']['features'].append(second_part)

        result = normalize_remaining_domains(
            sources,
            identity_allocations=self.allocations,
            osm_source=self.osm_source,
        )

        source_parts = [
            item['properties']
            for item in result['documents']['canyon-rims.geojson']['features']
            if item['properties']['entityId'] == 'way/201'
        ]
        self.assertEqual(len(source_parts), 2)
        self.assertEqual(
            {item.get('entityPart') for item in source_parts},
            {None, 1},
        )

    def test_bad_timing_profile_is_rejected_before_output_is_touched(self):
        bad_sources = copy.deepcopy(self.sources)
        bad_sources['transitNetwork']['patterns'][0]['offsets'] = [1, 0, 20]

        with tempfile.TemporaryDirectory() as temporary_directory:
            output_directory = Path(temporary_directory) / 'normalized'
            output_directory.mkdir()
            sentinel_path = output_directory / 'sentinel.txt'
            sentinel_path.write_text('reviewed output stays intact', encoding='utf-8')

            with self.assertRaisesRegex(ValueError, 'offset'):
                normalize_and_write(
                    bad_sources,
                    output_directory,
                    identity_allocations=self.allocations,
                    osm_source=self.osm_source,
                )

            self.assertEqual(
                sentinel_path.read_text(encoding='utf-8'),
                'reviewed output stays intact',
            )

    def test_duplicate_identity_allocations_are_rejected(self):
        duplicate_allocations = copy.deepcopy(self.allocations)
        direction_key = self.plan['directions'][0]['key']
        line_id = next(iter(duplicate_allocations['lines'].values()))
        duplicate_allocations['directions'][direction_key] = line_id

        with tempfile.TemporaryDirectory() as temporary_directory:
            output_directory = Path(temporary_directory) / 'normalized'
            output_directory.mkdir()
            sentinel_path = output_directory / 'sentinel.txt'
            sentinel_path.write_text('reviewed output stays intact', encoding='utf-8')

            with self.assertRaisesRegex(ValueError, 'duplicate identity allocation'):
                normalize_and_write(
                    self.sources,
                    output_directory,
                    identity_allocations=duplicate_allocations,
                    osm_source=self.osm_source,
                )

            self.assertEqual(
                sentinel_path.read_text(encoding='utf-8'),
                'reviewed output stays intact',
            )

    def test_pinned_pbf_recovers_actual_osm_stop_identity_and_position(self):
        import osmium

        with tempfile.TemporaryDirectory() as temporary_directory:
            pbf_path = Path(temporary_directory) / 'tiny.osm.pbf'
            header = osmium.io.Header()
            header.add_box(osmium.osm.Box(19.0, 42.0, 20.0, 43.0))
            header.set('osmosis_replication_timestamp', '2026-11-20T21:21:21Z')
            with osmium.SimpleWriter(str(pbf_path), header=header, overwrite=True) as writer:
                writer.add_node(osmium.osm.mutable.Node(
                    id=1,
                    version=9,
                    location=(19.3, 42.4),
                    tags={'name': 'Pinned node'},
                ))
                writer.add_relation(osmium.osm.mutable.Relation(
                    id=100,
                    version=4,
                    members=[('n', 1, 'stop')],
                    tags={'type': 'route', 'route': 'bus'},
                ))
                writer.add_relation(osmium.osm.mutable.Relation(
                    id=200,
                    version=2,
                    members=[('r', 100, '')],
                    tags={'type': 'route_master', 'route_master': 'bus'},
                ))

            expected_hash = hashlib.sha256(pbf_path.read_bytes()).hexdigest()
            recovered = recover_pinned_osm_source(
                pbf_path,
                expected_sha256=expected_hash,
                expected_replication_timestamp='2026-11-20T21:21:21Z',
                needed_node_ids={'node/1'},
                needed_route_ids={'relation/100'},
            )

        self.assertEqual(recovered['nodes']['node/1']['version'], 9)
        self.assertEqual(recovered['nodes']['node/1']['coordinates'], [19.3, 42.4])
        self.assertEqual(recovered['nodes']['node/1']['tags']['name'], 'Pinned node')
        self.assertEqual(recovered['relations']['relation/100']['version'], 4)
        self.assertEqual(
            recovered['relations']['relation/100']['routeMasterIds'],
            ['relation/200'],
        )
        self.assertEqual(
            recovered['routeMasters']['relation/200']['memberRelationIds'],
            ['relation/100'],
        )

    def test_pinned_pbf_hash_mismatch_is_rejected_before_recovery(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            pbf_path = Path(temporary_directory) / 'not-a-pbf'
            pbf_path.write_bytes(b'not the reviewed source')

            with self.assertRaisesRegex(ValueError, 'SHA-256'):
                recover_pinned_osm_source(
                    pbf_path,
                    expected_sha256='0' * 64,
                    expected_replication_timestamp='2026-11-20T21:21:21Z',
                    needed_node_ids=set(),
                    needed_route_ids=set(),
                )


if __name__ == '__main__':
    unittest.main()