"""Focused tests for full canonical candidate staging orchestration."""

import contextlib
import hashlib
import importlib.util
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from data.tools.build_transit_routes import DEFAULT_PBF
from data.tools.osm_extract import (
    canonical_import,
    canonical_stage,
    remaining_domains,
)
from data.tools.osm_extract.address_bindings import (
    _road_streets_by_scoped_name,
    _settlement_scope_for_address,
    apply_address_bindings,
    build_address_binding_report,
)
from data.tools.osm_extract.canonical_stage import (
    CANONICAL_FILE_NAMES,
    CanonicalStageError,
    assemble_candidate_documents,
    deterministic_local_street_id,
    run_stage,
    stage_full_candidate,
)
from data.tools.osm_extract.canonical_pbf import SOURCE_COLLECTIONS
from data.tools.osm_extract.canonical_roads import build_settlement_scope_index
from data.tools.osm_extract.identity import feature_content_version


def minimal_collection(features=None):
    return {
        'type': 'FeatureCollection',
        'entitySchemaVersion': 2,
        'features': features or [],
    }


def load_stage_cli():
    cli_path = (
        Path(__file__).resolve().parents[1]
        / 'tools'
        / 'stage-canonical-candidate.py'
    )
    specification = importlib.util.spec_from_file_location(
        'stage_canonical_candidate', cli_path
    )
    cli = importlib.util.module_from_spec(specification)
    specification.loader.exec_module(cli)
    return cli, cli_path


def street_feature(
    entity_id, source_way_ids, name='Test Street', settlement_entity_id=None
):
    properties = {
        'kind': 'street',
        'entityId': entity_id,
        'entityVersion': 'sha256:' + '1' * 64,
        'sourceMemberships': [
            {'sourceEntityId': way_id, 'sourceEntityVersion': 1}
            for way_id in source_way_ids
        ],
        'name': name,
    }
    if settlement_entity_id is not None:
        properties['settlementEntityId'] = settlement_entity_id
    return {
        'type': 'Feature',
        'geometry': None,
        'properties': properties,
    }


def building_feature(entity_id):
    return {
        'type': 'Feature',
        'geometry': {'type': 'Polygon', 'coordinates': [[[0, 0], [1, 0], [1, 1], [0, 0]]]},
        'properties': {
            'kind': 'building',
            'building': 'yes',
            'entityId': entity_id,
            'entityVersion': 1,
            'sourceMemberships': [
                {'sourceEntityId': entity_id, 'sourceEntityVersion': 1}
            ],
        },
    }


def address_owner_feature(entity_id, coordinates, city=None):
    properties = {
        'kind': 'address',
        'entityId': entity_id,
        'entityVersion': 1,
        'sourceMemberships': [
            {'sourceEntityId': entity_id, 'sourceEntityVersion': 1}
        ],
    }
    if city is not None:
        properties['addr:city'] = city
    return {
        'type': 'Feature',
        'geometry': {'type': 'Point', 'coordinates': coordinates},
        'properties': properties,
    }


def address_source_feature(entity_id, street_name, city=None, street_id=None):
    properties = {
        'entityId': entity_id,
        'addr:street': street_name,
    }
    if city is not None:
        properties['addr:city'] = city
    if street_id is not None:
        properties['addr:streetEntityId'] = street_id
    return {
        'type': 'Feature',
        'geometry': {'type': 'Point', 'coordinates': [0, 0]},
        'properties': properties,
    }


def settlement_document(settlements):
    features = []
    for entity_id, name, place, bounds in settlements:
        features.append({
            'type': 'Feature',
            'geometry': {'type': 'Point', 'coordinates': [0, 0]},
            'properties': {
                'entityId': entity_id,
                'kind': 'settlement',
                'name': name,
                'place': place,
            },
        })
        if bounds is None:
            continue
        minimum_x, minimum_y, maximum_x, maximum_y = bounds
        features.append({
            'type': 'Feature',
            'geometry': {
                'type': 'Polygon',
                'coordinates': [[
                    [minimum_x, minimum_y],
                    [maximum_x, minimum_y],
                    [maximum_x, maximum_y],
                    [minimum_x, maximum_y],
                    [minimum_x, minimum_y],
                ]],
            },
            'properties': {
                'kind': 'settlement-area',
                'settlementEntityId': entity_id,
            },
        })
    return minimal_collection(features)


def address_binding_inputs(addresses, settlements, streets):
    candidate_addresses = [
        address_owner_feature(entity_id, coordinates, city)
        for entity_id, coordinates, street_name, city, street_id in addresses
    ]
    reviewed_addresses = [
        address_source_feature(entity_id, street_name, city, street_id)
        for entity_id, coordinates, street_name, city, street_id in addresses
    ]
    candidate_documents = {
        'buildings.geojson': minimal_collection(candidate_addresses),
        'places.geojson': minimal_collection(),
        'settlements.geojson': settlement_document(settlements),
    }
    reviewed_sources = {
        'buildings.geojson': minimal_collection(reviewed_addresses),
    }
    road_collection = minimal_collection(streets)
    return candidate_documents, reviewed_sources, road_collection


def empty_candidate_documents():
    documents = {
        name: minimal_collection()
        for name in CANONICAL_FILE_NAMES
        if name.endswith('.geojson')
    }
    documents['transit-routes.json'] = {
        'lines': [],
        'directions': [],
        'variants': [],
        'timingProfiles': [],
    }
    return documents


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value), encoding='utf-8')


def empty_source_corrections_file(root):
    return source_corrections_file(root, [])


def source_corrections_file(root, corrections):
    corrections_path = root / 'source-corrections.json'
    write_json(
        corrections_path,
        {'version': 1, 'corrections': corrections},
    )
    return corrections_path


def create_staged_inputs(root, include_roads=True):
    stage_directories = {
        'surfaces': root / 'surfaces',
        'entities': root / 'entities',
        'remaining': root / 'remaining',
    }
    if include_roads:
        stage_directories['roads'] = root / 'roads'

    stage_documents = {
        'surfaces': (
            'administrative.geojson', 'surface.geojson', 'green-areas.geojson',
        ),
        'entities': ('buildings.geojson', 'settlements.geojson', 'places.geojson'),
        'remaining': (
            'relief.geojson', 'canyon-rims.geojson', 'bridges.geojson',
            'railways.geojson', 'transport-stops.geojson', 'transit-routes.json',
        ),
    }
    stage_reports = {
        'surfaces': ('acquisition-report.json', {'classificationProblems': []}),
        'entities': (
            'entity-normalization-report.json',
            {
                'adoptionBlockers': [],
                'unresolvedAddressStreetNames': [],
                'conflicts': [],
            },
        ),
        'remaining': (
            'inventory-report.json',
            {'complete': True, 'unresolved': {}, 'missingDocuments': []},
        ),
    }
    if include_roads:
        stage_documents['roads'] = ('roads.geojson',)
        stage_reports['roads'] = (
            'acquisition-report.json',
            {'inventory': {'isComplete': True, 'requiredStreetIdentities': []}},
        )

    empty_documents = empty_candidate_documents()
    for stage_name, filenames in stage_documents.items():
        directory = stage_directories[stage_name]
        for filename in filenames:
            document = empty_documents.get(filename, minimal_collection())
            write_json(directory / filename, document)

    for stage_name, (report_filename, report) in stage_reports.items():
        write_json(stage_directories[stage_name] / report_filename, report)

    return stage_directories


def candidate_document_groups(documents):
    return {
        'surface_documents': {
            name: documents[name]
            for name in ('administrative.geojson', 'surface.geojson', 'green-areas.geojson')
        },
        'entity_documents': {
            name: documents[name]
            for name in ('buildings.geojson', 'settlements.geojson', 'places.geojson')
        },
        'road_document': documents['roads.geojson'],
        'remaining_documents': {
            name: documents[name]
            for name in (
                'relief.geojson', 'canyon-rims.geojson', 'bridges.geojson',
                'railways.geojson', 'transport-stops.geojson', 'transit-routes.json',
            )
        },
    }


class CanonicalStageTest(unittest.TestCase):
    def test_green_area_label_seed_requires_rule_and_stage_hash(self):
        seed = {
            'format': 'cg-map/green-area-label-lines/v1',
            'derivedFrom': {
                'rule': 'greenAreaLabelLines from data/tools/green-area-labels.mjs',
                'greenKinds': list(canonical_import.GREEN_KINDS),
                'stageDocument': {
                    'file': 'green-areas.geojson',
                    'sha256': 'a' * 64,
                },
            },
            'ownerPlacements': [],
        }

        with tempfile.TemporaryDirectory() as temporary_directory:
            seed_path = Path(temporary_directory) / 'green-area-label-lines.json'
            seed_path.write_text(json.dumps(seed), encoding='utf-8')
            self.assertEqual(
                canonical_import.read_green_area_label_line_seed(seed_path),
                [],
            )
            seed['derivedFrom']['stageDocument']['sha256'] = 'invalid'
            seed_path.write_text(json.dumps(seed), encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'invalid stage document provenance'):
                canonical_import.read_green_area_label_line_seed(seed_path)

    def test_prior_transit_document_file_is_hashed(self):
        prior_document = {
            'version': 2,
            'lines': [],
            'directions': [],
            'variants': [],
            'timingProfiles': [],
        }
        prior_bytes = json.dumps(prior_document).encode('utf-8')

        with tempfile.TemporaryDirectory() as temporary_directory:
            prior_path = Path(temporary_directory) / 'transit-routes.json'
            prior_path.write_bytes(prior_bytes)
            loaded_document, provenance = (
                canonical_stage._load_prior_transit_document(prior_path)
            )

        self.assertEqual(loaded_document, prior_document)
        self.assertEqual(provenance['source'], 'prior_transit_document')
        self.assertEqual(
            provenance['sha256'],
            hashlib.sha256(prior_bytes).hexdigest(),
        )

    def test_missing_remaining_stage_normalizes_explicit_sources_and_pinned_pbf(self):
        prior_transit_document = {
            'version': 2,
            'lines': [],
            'directions': [],
            'variants': [],
            'timingProfiles': [],
        }
        remaining_documents = {
            name: minimal_collection()
            for name in canonical_stage.REMAINING_DOCUMENTS
            if name.endswith('.geojson')
        }
        remaining_documents['transit-routes.json'] = prior_transit_document
        producer_report = {
            'complete': True,
            'unresolved': {},
            'missingDocuments': [],
        }
        result = {
            'documents': remaining_documents,
            'report': producer_report,
        }
        sources_directory = Path('/reviewed/data/sources')
        source_filenames = {
            'contours': 'contours.geojson',
            'summits': 'summits.geojson',
            'canyonRims': 'canyon-rims.geojson',
            'bridges': 'bridges.geojson',
            'railways': 'railways.geojson',
            'transportStops': 'transport-stops.geojson',
            'transitRoutes': 'transit-routes.json',
            'transitNetwork': 'transit-network.json',
        }
        expected_source_paths = {
            name: sources_directory / filename
            for name, filename in source_filenames.items()
        }
        expected_provenance_paths = {
            name: sources_directory / f'{filename}.provenance.json'
            for name, filename in (
                ('transportStops', 'transport-stops'),
                ('transitRoutes', 'transit-routes'),
                ('transitNetwork', 'transit-network'),
            )
        }

        with mock.patch.object(
            remaining_domains,
            'load_sources_and_normalize',
            return_value=result,
        ) as normalize_sources:
            (
                documents,
                report,
                input_hashes,
                prior_transit_report,
            ) = canonical_stage.load_remaining_documents(
                staged_remaining_directory=None,
                pbf_path='/pinned/montenegro.osm.pbf',
                expected_sha256=canonical_stage.PINNED_PBF_SHA256,
                reviewed_sources_directory=sources_directory,
                prior_transit_document=prior_transit_document,
            )

        self.assertEqual(documents, remaining_documents)
        self.assertEqual(report, producer_report)
        self.assertEqual(input_hashes, {})
        self.assertEqual(prior_transit_report, {'source': 'provided_document'})
        normalization_call = normalize_sources.call_args
        self.assertEqual(normalization_call.args[0], expected_source_paths)
        self.assertEqual(
            normalization_call.kwargs['pbf_path'],
            '/pinned/montenegro.osm.pbf',
        )
        self.assertEqual(
            normalization_call.kwargs['expected_pbf_sha256'],
            canonical_stage.PINNED_PBF_SHA256,
        )
        self.assertEqual(
            normalization_call.kwargs['expected_pbf_replication_timestamp'],
            remaining_domains.PINNED_OSM_TIMESTAMP,
        )
        self.assertEqual(
            normalization_call.kwargs['provenance_paths'],
            expected_provenance_paths,
        )
        self.assertIs(
            normalization_call.kwargs['prior_transit_document'],
            prior_transit_document,
        )

    def test_missing_remaining_stage_is_recorded_as_a_pbf_reader(self):
        pbf_path = Path('/pinned/montenegro.osm.pbf')
        expected_sha256 = canonical_stage.PINNED_PBF_SHA256

        with mock.patch.object(
            canonical_stage,
            '_pbf_input_report',
            return_value={'verified': True, 'readBy': ['remaining']},
        ) as pbf_input_report:
            report = canonical_stage._verify_stage_pbf_input(
                pbf_path=pbf_path,
                expected_sha256=expected_sha256,
                staged_surface_directory='staged-surfaces',
                staged_roads_directory='staged-roads',
                staged_entity_directory='staged-entities',
                staged_remaining_directory=None,
                reviewed_restriction_ids=[],
            )

        self.assertEqual(report['readBy'], ['remaining'])
        pbf_input_report.assert_called_once_with(
            pbf_path,
            expected_sha256,
            ['remaining'],
        )

    def test_scoped_road_street_index_rejects_duplicate_name_keys(self):
        road_collection = minimal_collection([
            street_feature(
                'local:street-a', [], name='Main Street',
                settlement_entity_id='node/100',
            ),
            street_feature(
                'local:street-b', [], name=' main street ',
                settlement_entity_id='node/100',
            ),
        ])

        with self.assertRaisesRegex(ValueError, 'duplicate'):
            _road_streets_by_scoped_name(road_collection)

    def test_address_scope_rejects_missing_or_non_object_geometry(self):
        invalid_features = ({}, {'geometry': None}, {'geometry': 'invalid'})
        empty_scope_index = build_settlement_scope_index({
            'type': 'FeatureCollection',
            'features': [],
        })

        for feature in invalid_features:
            with self.subTest(feature=feature):
                with self.assertRaisesRegex(ValueError, 'geometry'):
                    _settlement_scope_for_address(
                        feature, None, empty_scope_index
                    )

    def test_deterministic_local_street_id_is_stable_and_local(self):
        first = deterministic_local_street_id(['way/10', 'way/20'])
        second = deterministic_local_street_id(['way/20', 'way/10'])
        other = deterministic_local_street_id(['way/10', 'way/21'])
        scoped_to_city = deterministic_local_street_id(
            ['way/10'], 'node/100'
        )
        scoped_to_town = deterministic_local_street_id(
            ['way/10'], 'node/101'
        )
        self.assertEqual(first, second)
        self.assertTrue(first.startswith('local:'))
        self.assertNotEqual(first, other)
        self.assertNotEqual(scoped_to_city, scoped_to_town)

    def test_address_binding_uses_reviewed_link_through_exact_membership(self):
        road_collection = minimal_collection([
            street_feature('local:street-a', ['way/100', 'way/101']),
        ])
        reviewed_sources = {
            'buildings.geojson': {
                'type': 'FeatureCollection',
                'features': [{
                    'type': 'Feature',
                    'geometry': {'type': 'Polygon', 'coordinates': [[[0, 0], [1, 0], [1, 1], [0, 0]]]},
                    'properties': {
                        'entityId': 'way/1',
                        'addr:street': 'Main',
                        'addr:streetEntityId': 'way/100',
                    },
                }],
            },
        }
        candidates = {
            'buildings.geojson': minimal_collection([building_feature('way/1')]),
            'places.geojson': minimal_collection(),
            'settlements.geojson': minimal_collection(),
        }
        report = apply_address_bindings(
            candidates, road_collection, reviewed_sources, entity_report={}
        )
        address_report = build_address_binding_report(
            candidates, reviewed_sources, report, road_collection
        )
        self.assertEqual(report['summary']['applied'], 1)
        self.assertEqual(report['summary']['conflicts'], 0)
        self.assertEqual(address_report['summary']['boundByReviewedLink'], 1)
        props = candidates['buildings.geojson']['features'][0]['properties']
        self.assertEqual(props['addr:streetEntityId'], 'local:street-a')
        self.assertNotIn('addr:street', props)

    def test_address_binding_reports_ambiguous_reviewed_link(self):
        road_collection = minimal_collection([
            street_feature('local:street-a', ['way/100'], name='Street A'),
            street_feature(
                'local:street-b', ['way/100', 'way/200'], name='Street B'
            ),
        ])
        reviewed_sources = {
            'buildings.geojson': {
                'type': 'FeatureCollection',
                'features': [{
                    'type': 'Feature',
                    'geometry': {'type': 'Polygon', 'coordinates': [[[0, 0], [1, 0], [1, 1], [0, 0]]]},
                    'properties': {
                        'entityId': 'way/1',
                        'addr:street': 'Main',
                        'addr:streetEntityId': 'way/100',
                    },
                }],
            },
        }
        candidates = {
            'buildings.geojson': minimal_collection([building_feature('way/1')]),
            'places.geojson': minimal_collection(),
            'settlements.geojson': minimal_collection(),
        }
        report = apply_address_bindings(
            candidates, road_collection, reviewed_sources, entity_report={}
        )
        self.assertEqual(report['summary']['applied'], 0)
        self.assertEqual(report['summary']['conflicts'], 1)
        self.assertEqual(report['conflicts'][0]['conflict'], 'reviewed_link_ambiguous')
        self.assertNotIn(
            'addr:streetEntityId',
            candidates['buildings.geojson']['features'][0]['properties'],
        )

    def test_scoped_address_uses_road_or_creates_settlement_street(self):
        candidate_documents, reviewed_sources, road_collection = (
            address_binding_inputs(
                [
                    ('way/1', [5, 5], 'Main Street', None, None),
                    ('node/2', [25, 5], 'Main Street', None, None),
                ],
                [
                    ('node/100', 'First', 'town', (0, 0, 10, 10)),
                    ('node/101', 'Second', 'town', (20, 0, 30, 10)),
                ],
                [street_feature(
                    'local:main-first', ['way/100'], 'Main Street', 'node/100'
                )],
            )
        )
        candidate_documents['buildings.geojson']['features'][1]['properties'][
            'sourceMemberships'
        ] = [{
            'sourceEntityId': 'node/200',
            'sourceEntityVersion': 5,
        }]

        binding_report = apply_address_bindings(
            candidate_documents, road_collection, reviewed_sources,
            entity_report={},
        )
        address_report = build_address_binding_report(
            candidate_documents, reviewed_sources, binding_report,
            road_collection,
        )
        address_ids = {
            feature['properties']['entityId']: feature['properties']
            for feature in candidate_documents['buildings.geojson']['features']
        }
        address_only_streets = [
            feature for feature in road_collection['features']
            if feature['properties'].get('settlementEntityId') == 'node/101'
        ]
        self.assertEqual(len(address_only_streets), 1)
        address_only_street = address_only_streets[0]

        self.assertEqual(
            address_ids['way/1']['addr:streetEntityId'], 'local:main-first'
        )
        self.assertEqual(
            address_ids['node/2']['addr:streetEntityId'],
            address_only_street['properties']['entityId'],
        )
        self.assertEqual(address_only_street['geometry'], None)
        self.assertEqual(address_only_street['properties']['name'], 'Main Street')
        self.assertEqual(
            address_only_street['properties']['sourceMemberships'],
            [{
                'sourceEntityId': 'node/2',
                'sourceEntityVersion': 1,
            }],
        )
        self.assertEqual(address_report['summary']['boundByScope'], 2)
        self.assertEqual(
            address_report['summary']['addressOnlyStreetsCreated'], 1
        )

    def test_address_outside_polygons_uses_unique_exact_city_name(self):
        candidate_documents, reviewed_sources, road_collection = (
            address_binding_inputs(
                [('node/1', [50, 50], 'Main Street', 'Podgorica', None)],
                [('node/100', 'Podgorica', 'city', None)],
                [],
            )
        )

        binding_report = apply_address_bindings(
            candidate_documents, road_collection, reviewed_sources,
            entity_report={},
        )
        address_report = build_address_binding_report(
            candidate_documents, reviewed_sources, binding_report,
            road_collection,
        )
        address = candidate_documents['buildings.geojson']['features'][0]
        street = road_collection['features'][0]

        self.assertEqual(
            address['properties']['addr:streetEntityId'],
            street['properties']['entityId'],
        )
        self.assertEqual(street['properties']['settlementEntityId'], 'node/100')
        self.assertEqual(address_report['summary']['boundByScope'], 1)

    def test_entity_report_supplies_raw_street_name_without_copying_it(self):
        candidate_documents, reviewed_sources, road_collection = (
            address_binding_inputs(
                [('node/1', [5, 5], 'Main Street', None, None)],
                [('node/100', 'First', 'town', (0, 0, 10, 10))],
                [],
            )
        )
        reviewed_properties = reviewed_sources['buildings.geojson']['features'][0][
            'properties'
        ]
        del reviewed_properties['addr:street']
        entity_report = {
            'unresolvedAddressStreetNames': [{
                'entityId': 'node/1',
                'streetName': 'Main Street',
            }],
        }

        binding_report = apply_address_bindings(
            candidate_documents,
            road_collection,
            reviewed_sources,
            entity_report=entity_report,
        )
        address = candidate_documents['buildings.geojson']['features'][0]

        self.assertIn('addr:streetEntityId', address['properties'])
        self.assertNotIn('addr:street', address['properties'])
        self.assertEqual(binding_report['summary']['boundByScope'], 1)

    def test_outside_address_requires_one_exact_city_match(self):
        candidate_documents, reviewed_sources, road_collection = (
            address_binding_inputs(
                [
                    ('node/1', [50, 50], 'Main Street', 'Twin', None),
                    ('node/2', [55, 50], 'Other Street', 'Podogrica', None),
                ],
                [
                    ('node/100', 'Twin', 'town', None),
                    ('node/101', 'Twin', 'town', None),
                    ('node/102', 'Podgorica', 'city', None),
                ],
                [],
            )
        )

        binding_report = apply_address_bindings(
            candidate_documents, road_collection, reviewed_sources,
            entity_report={},
        )
        address_report = build_address_binding_report(
            candidate_documents, reviewed_sources, binding_report,
            road_collection,
        )

        self.assertEqual(road_collection['features'], [])
        self.assertEqual(
            [item['reason'] for item in address_report['unresolvedAddressBindings']],
            ['no-settlement', 'no-settlement'],
        )
        self.assertEqual(
            address_report['summary']['unresolvedByReason'],
            {'no-settlement': 2},
        )

    def test_equal_rank_settlements_use_only_a_unique_addr_city(self):
        candidate_documents, reviewed_sources, road_collection = (
            address_binding_inputs(
                [
                    ('node/1', [5, 5], 'Main Street', 'Second', None),
                    ('node/2', [6, 5], 'Main Street', 'Unknown', None),
                ],
                [
                    ('node/100', 'First', 'village', (0, 0, 10, 10)),
                    ('node/101', 'Second', 'village', (0, 0, 10, 10)),
                ],
                [street_feature(
                    'local:main-second', ['way/100'], 'Main Street', 'node/101'
                )],
            )
        )

        binding_report = apply_address_bindings(
            candidate_documents, road_collection, reviewed_sources,
            entity_report={},
        )
        address_report = build_address_binding_report(
            candidate_documents, reviewed_sources, binding_report,
            road_collection,
        )
        address_properties = [
            feature['properties']
            for feature in candidate_documents['buildings.geojson']['features']
        ]

        self.assertEqual(
            address_properties[0]['addr:streetEntityId'], 'local:main-second'
        )
        self.assertNotIn('addr:streetEntityId', address_properties[1])
        self.assertEqual(
            address_report['unresolvedAddressBindings'][0]['reason'],
            'ambiguous-settlement',
        )

    def test_reviewed_link_has_priority_over_a_different_scoped_road(self):
        candidate_documents, reviewed_sources, road_collection = (
            address_binding_inputs(
                [('node/1', [25, 5], 'Main Street', None, 'way/100')],
                [
                    ('node/100', 'First', 'town', (0, 0, 10, 10)),
                    ('node/101', 'Second', 'town', (20, 0, 30, 10)),
                ],
                [
                    street_feature(
                        'local:main-first', ['way/100'], 'Main Street', 'node/100'
                    ),
                    street_feature(
                        'local:main-second', ['way/200'], 'Main Street', 'node/101'
                    ),
                ],
            )
        )

        binding_report = apply_address_bindings(
            candidate_documents, road_collection, reviewed_sources,
            entity_report={},
        )
        address = candidate_documents['buildings.geojson']['features'][0]

        self.assertEqual(
            address['properties']['addr:streetEntityId'], 'local:main-first'
        )
        self.assertEqual(
            binding_report['conflicts'][0]['conflict'],
            'reviewed-binding-differs',
        )

    def test_address_only_street_uses_the_most_frequent_exact_spelling(self):
        candidate_documents, reviewed_sources, road_collection = (
            address_binding_inputs(
                [
                    ('node/1', [5, 5], 'Main Street', None, None),
                    ('node/2', [6, 5], 'main street', None, None),
                    ('node/3', [7, 5], 'Main Street', None, None),
                ],
                [('node/100', 'First', 'town', (0, 0, 10, 10))],
                [],
            )
        )

        binding_report = apply_address_bindings(
            candidate_documents, road_collection, reviewed_sources,
            entity_report={},
        )
        street = road_collection['features'][0]

        self.assertEqual(street['properties']['name'], 'Main Street')
        self.assertEqual(
            len(street['properties']['sourceMemberships']), 3
        )
        self.assertEqual(binding_report['summary']['addressOnlyStreetsCreated'], 1)

    def test_completed_address_only_street_reuses_its_identity_on_next_import(self):
        candidate_documents, reviewed_sources, road_collection = (
            address_binding_inputs(
                [('node/1', [5, 5], 'Main Street', None, None)],
                [('node/100', 'First', 'town', (0, 0, 10, 10))],
                [],
            )
        )
        initial_report = apply_address_bindings(
            candidate_documents, road_collection, reviewed_sources,
            entity_report={},
        )
        completed_roads = minimal_collection(road_collection['features'])
        self.assertEqual(
            completed_roads['features'][0]['properties']['entityVersion'],
            feature_content_version(completed_roads['features'][0]),
        )
        with tempfile.TemporaryDirectory() as temporary_directory:
            prior_roads_path = Path(temporary_directory) / 'prior-roads.geojson'
            write_json(prior_roads_path, completed_roads)
            road_mappings, address_mappings, _ = (
                canonical_stage._load_prior_roads_mappings(
                    prior_roads_path
                )
            )

            next_documents, next_sources, next_roads = address_binding_inputs(
                [('node/1', [5, 5], 'Renamed Street', None, None)],
                [('node/100', 'First', 'town', (0, 0, 10, 10))],
                [],
            )
            next_report = apply_address_bindings(
                next_documents,
                next_roads,
                next_sources,
                entity_report={},
                approved_address_only_mappings=address_mappings,
            )
            next_street = next_roads['features'][0]

            self.assertEqual(road_mappings, [])
            self.assertEqual(
                initial_report['addressOnlyStreets'][0]['entityId'],
                next_street['properties']['entityId'],
            )
            self.assertEqual(next_street['properties']['name'], 'Renamed Street')
            self.assertNotEqual(
                completed_roads['features'][0]['properties']['entityVersion'],
                next_street['properties']['entityVersion'],
            )
            self.assertEqual(
                next_report['summary']['addressOnlyStreetsCreated'], 1
            )

    def test_address_only_spelling_tie_is_a_blocker(self):
        candidate_documents, reviewed_sources, road_collection = (
            address_binding_inputs(
                [
                    ('node/1', [5, 5], 'Main Street', None, None),
                    ('node/2', [6, 5], 'main street', None, None),
                ],
                [('node/100', 'First', 'town', (0, 0, 10, 10))],
                [],
            )
        )

        binding_report = apply_address_bindings(
            candidate_documents, road_collection, reviewed_sources,
            entity_report={},
        )
        address_report = build_address_binding_report(
            candidate_documents, reviewed_sources, binding_report,
            road_collection,
        )

        self.assertEqual(road_collection['features'], [])
        self.assertEqual(
            binding_report['conflicts'][0]['conflict'],
            'address-only-street-spelling-tie',
        )
        self.assertEqual(
            address_report['summary']['unresolvedByReason'],
            {'address-only-street-spelling-tie': 2},
        )

    def test_address_in_nested_hamlet_uses_village_street(self):
        candidate_documents, reviewed_sources, road_collection = (
            address_binding_inputs(
                [('node/1', [5, 5], 'Main Street', None, None)],
                [
                    ('node/100', 'Village', 'village', (0, 0, 10, 10)),
                    ('node/101', 'Hamlet', 'hamlet', (4, 4, 6, 6)),
                ],
                [street_feature(
                    'local:main-village', ['way/100'], 'Main Street', 'node/100'
                )],
            )
        )

        binding_report = apply_address_bindings(
            candidate_documents, road_collection, reviewed_sources,
            entity_report={},
        )
        address = candidate_documents['buildings.geojson']['features'][0]

        self.assertEqual(
            address['properties']['addr:streetEntityId'], 'local:main-village'
        )
        self.assertEqual(binding_report['summary']['unresolved'], 0)

    def test_assemble_candidate_documents_requires_all_thirteen_files(self):
        docs = {name: minimal_collection() for name in CANONICAL_FILE_NAMES if name.endswith('.geojson')}
        docs['transit-routes.json'] = {'lines': [], 'directions': [], 'variants': [], 'timingProfiles': []}
        assembled = assemble_candidate_documents(
            {k: docs[k] for k in ('administrative.geojson', 'surface.geojson', 'green-areas.geojson')},
            {k: docs[k] for k in ('buildings.geojson', 'settlements.geojson', 'places.geojson')},
            docs['roads.geojson'],
            {k: docs[k] for k in (
                'relief.geojson', 'canyon-rims.geojson', 'bridges.geojson',
                'railways.geojson', 'transport-stops.geojson', 'transit-routes.json'
            )},
        )
        self.assertEqual(tuple(assembled.keys()), CANONICAL_FILE_NAMES)

    def test_candidate_applies_reviewed_icon_point_to_same_id_area_owner(self):
        documents = empty_candidate_documents()
        entity_id = 'way/42'
        area_geometry = {
            'type': 'Polygon',
            'coordinates': [[
                [19.2, 42.4], [19.3, 42.4], [19.3, 42.5],
                [19.2, 42.5], [19.2, 42.4],
            ]],
        }
        documents['surface.geojson']['features'] = [{
            'type': 'Feature',
            'geometry': area_geometry,
            'properties': {
                'kind': 'lake',
                'entityId': entity_id,
                'entityVersion': 5,
                'sourceMemberships': [{
                    'sourceEntityId': entity_id,
                    'sourceEntityVersion': 5,
                }],
            },
        }]
        independent_entity_id = 'way/43'
        independent_icon_point = [19.25, 42.45]
        documents['places.geojson']['features'] = [{
            'type': 'Feature',
            'geometry': area_geometry,
            'properties': {
                'kind': 'place',
                'entityId': independent_entity_id,
                'entityVersion': 5,
                'sourceMemberships': [{
                    'sourceEntityId': independent_entity_id,
                    'sourceEntityVersion': 5,
                }],
                'tourism': 'attraction',
                'iconPoint': independent_icon_point,
            },
        }]
        reviewed_sources = {
            'places.geojson': minimal_collection([{
                'type': 'Feature',
                'geometry': {
                    'type': 'Point',
                    'coordinates': independent_icon_point,
                },
                'properties': {'entityId': independent_entity_id},
            }]),
        }
        report = {
            'producerReports': {
                'surfaces': {'classificationProblems': []},
                'roads': {'inventory': {'isComplete': True}},
                'entities': {
                    'adoptionBlockers': [],
                    'unresolvedAddressStreetNames': [],
                    'conflicts': [],
                    'ownerFactTransfers': [{
                        'targetCollection': 'surface.geojson',
                        'entityId': entity_id,
                        'properties': {
                            'iconPoint': [19.251235, 42.401235],
                        },
                    }],
                },
                'remaining': {'complete': True, 'unresolved': {}},
            },
        }

        with tempfile.TemporaryDirectory() as temporary_directory:
            output_directory = Path(temporary_directory) / 'candidate'
            with mock.patch.object(
                canonical_stage,
                'validate_full_candidate',
                return_value={'passed': True},
            ):
                stage_full_candidate(
                    output_directory=output_directory,
                    report=report,
                    reviewed_sources=reviewed_sources,
                    **candidate_document_groups(documents),
                )

            surface_candidate = json.loads(
                (output_directory / 'surface.geojson').read_text()
            )
            owner = surface_candidate['features'][0]
            entity_report = report['producerReports']['entities']
            self.assertEqual(owner['geometry'], area_geometry)
            self.assertEqual(
                owner['properties']['iconPoint'], [19.251235, 42.401235]
            )
            self.assertEqual(
                entity_report['iconPointsFromReviewedPoints'], 2
            )
            self.assertEqual(
                entity_report['ownerIconPointTransfers']['applied'],
                [{
                    'targetCollection': 'surface.geojson',
                    'entityId': entity_id,
                }],
            )
            place_candidate = json.loads(
                (output_directory / 'places.geojson').read_text()
            )['features'][0]
            self.assertEqual(
                place_candidate['properties']['iconPoint'],
                independent_icon_point,
            )
            self.assertEqual(place_candidate['geometry'], area_geometry)
            self.assertEqual(entity_report['conflicts'], [])

    def test_candidate_blocks_missing_and_misrouted_icon_point_transfers(self):
        documents = empty_candidate_documents()
        entity_id = 'way/42'
        misrouted_entity_id = 'way/43'
        documents['places.geojson']['features'] = [{
            'type': 'Feature',
            'geometry': {
                'type': 'Polygon',
                'coordinates': [[
                    [19.2, 42.4], [19.3, 42.4], [19.3, 42.5],
                    [19.2, 42.4],
                ]],
            },
            'properties': {'entityId': misrouted_entity_id},
        }]
        report = {
            'producerReports': {
                'surfaces': {'classificationProblems': []},
                'roads': {'inventory': {'isComplete': True}},
                'entities': {
                    'adoptionBlockers': [],
                    'unresolvedAddressStreetNames': [],
                    'conflicts': [],
                    'ownerFactTransfers': [{
                        'targetCollection': 'surface.geojson',
                        'entityId': entity_id,
                        'properties': {'iconPoint': [19.25, 42.45]},
                    }, {
                        'targetCollection': 'places.geojson',
                        'entityId': misrouted_entity_id,
                        'properties': {'iconPoint': [19.25, 42.45]},
                    }],
                },
                'remaining': {'complete': True, 'unresolved': {}},
            },
        }

        with tempfile.TemporaryDirectory() as temporary_directory:
            output_directory = Path(temporary_directory) / 'candidate'
            with mock.patch.object(
                canonical_stage,
                'validate_full_candidate',
                return_value={'passed': True},
            ):
                with self.assertRaises(CanonicalStageError) as raised:
                    stage_full_candidate(
                        output_directory=output_directory,
                        report=report,
                        **candidate_document_groups(documents),
                    )

        self.assertFalse(output_directory.exists())
        self.assertEqual(
            raised.exception.report['producerReports']['entities'][
                'iconPointsFromReviewedPoints'
            ],
            0,
        )
        self.assertEqual(
            raised.exception.report['blockers'][0]['source'],
            'entities.conflicts',
        )
        entity_conflicts = raised.exception.report['producerReports'][
            'entities'
        ]['conflicts']
        self.assertEqual(
            {
                (conflict['entityId'], conflict['targetCollection'])
                for conflict in entity_conflicts
            },
            {
                (entity_id, 'surface.geojson'),
                (misrouted_entity_id, 'places.geojson'),
            },
        )

    def test_stage_full_candidate_writes_nothing_when_validation_fails(self):
        docs = {name: minimal_collection() for name in CANONICAL_FILE_NAMES if name.endswith('.geojson')}
        docs['transit-routes.json'] = {'lines': [], 'directions': [], 'variants': [], 'timingProfiles': []}
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / 'stage'
            report = {}
            with mock.patch.object(
                canonical_stage,
                'validate_full_candidate',
                return_value={'passed': False, 'error': {'message': 'invalid fixture'}},
            ):
                with self.assertRaises(CanonicalStageError):
                    stage_full_candidate(
                        output_directory=output,
                        surface_documents={k: docs[k] for k in ('administrative.geojson', 'surface.geojson', 'green-areas.geojson')},
                        entity_documents={k: docs[k] for k in ('buildings.geojson', 'settlements.geojson', 'places.geojson')},
                        road_document=docs['roads.geojson'],
                        remaining_documents={k: docs[k] for k in (
                            'relief.geojson', 'canyon-rims.geojson', 'bridges.geojson',
                            'railways.geojson', 'transport-stops.geojson', 'transit-routes.json'
                        )},
                        report=report,
                        contracts_directory=str(Path(__file__).resolve().parents[2] / 'packages/contracts'),
                    )
            self.assertFalse(output.exists())
            self.assertIn('validation', report)
            self.assertFalse(report['validation'].get('passed', True))

    def test_address_binding_conflicts_are_not_double_reported_as_unresolved(self):
        road_collection = minimal_collection([
            street_feature('local:street-a', ['way/100'], name='Street A'),
            street_feature(
                'local:street-b', ['way/100', 'way/200'], name='Street B'
            ),
        ])
        reviewed_sources = {
            'buildings.geojson': {
                'type': 'FeatureCollection',
                'features': [{
                    'type': 'Feature',
                    'geometry': {'type': 'Polygon', 'coordinates': [[[0, 0], [1, 0], [1, 1], [0, 0]]]},
                    'properties': {
                        'entityId': 'way/1',
                        'addr:street': 'Main',
                        'addr:streetEntityId': 'way/100',
                    },
                }],
            },
        }
        candidates = {
            'buildings.geojson': minimal_collection([building_feature('way/1')]),
            'places.geojson': minimal_collection(),
            'settlements.geojson': minimal_collection(),
        }
        binding_report = apply_address_bindings(
            candidates, road_collection, reviewed_sources, entity_report={}
        )
        address_report = build_address_binding_report(
            candidates, reviewed_sources, binding_report, road_collection
        )
        self.assertEqual(address_report['summary']['bindingConflicts'], 1)
        self.assertEqual(address_report['summary']['unresolvedAddressBindings'], 0)
        self.assertEqual(address_report['unresolvedAddressBindings'], [])

    def test_explicit_binding_applies_without_name_or_geometry_guessing(self):
        road_collection = minimal_collection([street_feature('local:street-z', ['way/999'])])
        reviewed_sources = {
            'buildings.geojson': {
                'type': 'FeatureCollection',
                'features': [{
                    'type': 'Feature',
                    'geometry': {'type': 'Polygon', 'coordinates': [[[0, 0], [1, 0], [1, 1], [0, 0]]]},
                    'properties': {'entityId': 'way/1', 'addr:street': 'Unknown'},
                }],
            },
        }
        candidates = {
            'buildings.geojson': minimal_collection([building_feature('way/1')]),
            'places.geojson': minimal_collection(),
            'settlements.geojson': minimal_collection(),
        }
        with tempfile.TemporaryDirectory() as tmp:
            bindings_path = Path(tmp) / 'bindings.json'
            bindings_path.write_text(json.dumps({'way/1': 'local:street-z'}), encoding='utf-8')
            report = apply_address_bindings(
                candidates,
                road_collection,
                reviewed_sources,
                explicit_bindings_path=bindings_path,
                entity_report={},
            )
        self.assertEqual(report['summary']['applied'], 1)
        self.assertEqual(
            candidates['buildings.geojson']['features'][0]['properties']['addr:streetEntityId'],
            'local:street-z',
        )

    def test_reviewed_link_accepts_canonical_street_entity_id(self):
        road_collection = minimal_collection([street_feature('local:street-a', ['way/100'])])
        reviewed_sources = {
            'places.geojson': {
                'type': 'FeatureCollection',
                'features': [{
                    'type': 'Feature',
                    'geometry': {'type': 'Point', 'coordinates': [0, 0]},
                    'properties': {
                        'entityId': 'node/1',
                        'addr:street': 'Main',
                        'addr:streetEntityId': 'local:street-a',
                    },
                }],
            },
        }
        candidates = {
            'buildings.geojson': minimal_collection(),
            'places.geojson': minimal_collection([{
                'type': 'Feature',
                'geometry': {'type': 'Point', 'coordinates': [0, 0]},
                'properties': {
                    'kind': 'place', 'place': 'shop', 'entityId': 'node/1',
                    'entityVersion': 1,
                    'sourceMemberships': [{'sourceEntityId': 'node/1', 'sourceEntityVersion': 1}],
                },
            }]),
            'settlements.geojson': minimal_collection(),
        }
        report = apply_address_bindings(
            candidates, road_collection, reviewed_sources, entity_report={}
        )
        self.assertEqual(report['summary']['applied'], 1)
        self.assertEqual(
            candidates['places.geojson']['features'][0]['properties']['addr:streetEntityId'],
            'local:street-a',
        )

    def test_address_report_indexes_reviewed_features_once(self):
        class CountingFeatures(list):
            def __init__(self, features):
                super().__init__(features)
                self.iterations = 0

            def __iter__(self):
                self.iterations += 1
                return super().__iter__()

        reviewed_features = CountingFeatures([
            {
                'type': 'Feature',
                'properties': {
                    'entityId': 'way/1',
                    'addr:street': 'Main',
                },
            },
            {
                'type': 'Feature',
                'properties': {
                    'entityId': 'way/2',
                    'addr:street': 'Other',
                },
            },
        ])
        reviewed_sources = {
            'buildings.geojson': {'features': reviewed_features},
        }
        candidates = {
            'buildings.geojson': minimal_collection([
                building_feature('way/1'),
                building_feature('way/2'),
            ]),
            'places.geojson': minimal_collection(),
        }

        report = build_address_binding_report(
            candidates,
            reviewed_sources,
            {'applied': [], 'conflicts': []},
            minimal_collection(),
        )

        self.assertEqual(report['summary']['unresolvedAddressBindings'], 2)
        self.assertEqual(reviewed_features.iterations, 1)

    def test_stage_refuses_adoption_and_remaining_domain_blockers(self):
        documents = empty_candidate_documents()
        groups = candidate_document_groups(documents)
        entity_blocker = {
            'code': 'unresolved_address_street',
            'entityId': 'way/1',
            'streetName': 'Main',
        }
        report = {
            'producerReports': {
                'surfaces': {'classificationProblems': []},
                'roads': {'inventory': {'isComplete': True}},
                'entities': {
                    'adoptionBlockers': [entity_blocker],
                    'unresolvedAddressStreetNames': [
                        {'entityId': 'way/1', 'streetName': 'Main'},
                    ],
                    'conflicts': [],
                },
                'remaining': {
                    'complete': False,
                    'unresolved': {'transportStops': [{'entityId': 'node/2'}]},
                },
            },
        }

        with tempfile.TemporaryDirectory() as temporary_directory:
            output_directory = Path(temporary_directory) / 'candidate'
            with mock.patch.object(
                canonical_stage,
                'validate_full_candidate',
                return_value={'passed': True},
            ):
                with self.assertRaises(CanonicalStageError) as raised:
                    stage_full_candidate(
                        output_directory=output_directory,
                        report=report,
                        **groups,
                    )

            self.assertFalse(output_directory.exists())
            self.assertFalse(raised.exception.report['isComplete'])
            self.assertTrue(raised.exception.report['blockers'])
            self.assertIn(entity_blocker, report['producerReports']['entities']['adoptionBlockers'])

    def test_address_scope_gaps_are_reported_without_blocking_stage(self):
        unresolved_streets = [
            {'entityId': 'node/1', 'streetName': 'First Street'},
            {'entityId': 'node/2', 'streetName': 'Second Street'},
        ]
        entity_report = {
            'adoptionBlockers': [
                {'code': 'unresolved_address_street', **row}
                for row in unresolved_streets
            ],
            'unresolvedAddressStreetNames': unresolved_streets,
            'conflicts': [],
        }
        producer_reports = {
            'surfaces': {'classificationProblems': []},
            'entities': entity_report,
            'roads': {'inventory': {'isComplete': True}},
            'remaining': {'complete': True, 'unresolved': {}},
        }
        unresolved_bindings = [
            {'entityId': 'node/1', 'reason': 'no-settlement'},
            {'entityId': 'node/2', 'reason': 'ambiguous-settlement'},
        ]
        address_report = {
            'bindingConflicts': [],
            'unresolvedAddressBindings': unresolved_bindings,
        }

        blockers = canonical_stage._collect_stage_blockers(
            producer_reports,
            address_report,
            {},
            minimal_collection(),
        )

        self.assertEqual(blockers, [])
        self.assertEqual(
            address_report['unresolvedAddressBindings'], unresolved_bindings
        )
        self.assertEqual(
            entity_report['unresolvedAddressStreetNames'], unresolved_streets
        )

    def test_address_spelling_ties_and_conflicts_still_block_stage(self):
        producer_reports = {
            'surfaces': {'classificationProblems': []},
            'entities': {
                'adoptionBlockers': [],
                'unresolvedAddressStreetNames': [],
                'conflicts': [],
            },
            'roads': {'inventory': {'isComplete': True}},
            'remaining': {'complete': True, 'unresolved': {}},
        }
        address_conflict = {'conflict': 'reviewed_link_unresolved'}
        spelling_tie = {
            'entityId': 'node/1',
            'reason': 'address-only-street-spelling-tie',
        }
        address_report = {
            'bindingConflicts': [address_conflict],
            'unresolvedAddressBindings': [
                {'entityId': 'node/2', 'reason': 'no-settlement'},
                spelling_tie,
            ],
        }

        blockers = canonical_stage._collect_stage_blockers(
            producer_reports,
            address_report,
            {},
            minimal_collection(),
        )

        self.assertIn(
            {
                'source': 'addressBindings.bindingConflicts',
                'details': address_conflict,
            },
            blockers,
        )
        self.assertIn(
            {
                'source': 'addressBindings.unresolvedAddressBindings',
                'details': spelling_tie,
            },
            blockers,
        )
        self.assertNotIn(
            {
                'source': 'addressBindings.unresolvedAddressBindings',
                'details': address_report['unresolvedAddressBindings'][0],
            },
            blockers,
        )

    def assert_surface_report_blocks_candidate_write(
        self,
        output_root,
        groups,
        producer_reports,
        case_name,
        surface_report,
        blocker_detail,
    ):
        """Assert surface evidence blocks candidate writes and reports the cause."""
        with self.subTest(case_name=case_name):
            report = {
                'producerReports': {
                    **producer_reports,
                    'surfaces': surface_report,
                },
            }
            output_directory = output_root / case_name

            with self.assertRaises(CanonicalStageError) as raised:
                stage_full_candidate(
                    output_directory=output_directory,
                    report=report,
                    **groups,
                )

            stage_report = raised.exception.report
            self.assertFalse(output_directory.exists())
            self.assertFalse(stage_report['isComplete'])
            surface_blockers = [
                blocker
                for blocker in stage_report['blockers']
                if blocker['source'] == 'surfaces.classificationProblems'
            ]
            self.assertEqual(len(surface_blockers), 1)
            self.assertIn(blocker_detail, surface_blockers[0])

    def test_surface_classification_report_gates_candidate_writes(self):
        documents = empty_candidate_documents()
        groups = candidate_document_groups(documents)
        producer_reports = {
            'roads': {'inventory': {'isComplete': True}},
            'entities': {
                'adoptionBlockers': [],
                'unresolvedAddressStreetNames': [],
                'conflicts': [],
            },
            'remaining': {'complete': True, 'unresolved': {}},
        }
        blocked_surface_reports = (
            ('missing', {'sources': []}, 'reason'),
            ('null', {'classificationProblems': None}, 'reason'),
            ('string', {'classificationProblems': 'invalid'}, 'reason'),
            ('object', {'classificationProblems': {'problem': 'invalid'}}, 'reason'),
            ('findings', {'classificationProblems': [{'kind': 'unclassified'}]}, 'details'),
        )

        with tempfile.TemporaryDirectory() as temporary_directory:
            output_root = Path(temporary_directory)
            with mock.patch.object(
                canonical_stage,
                'validate_full_candidate',
                return_value={'passed': True},
            ):
                for case_name, surface_report, blocker_detail in blocked_surface_reports:
                    self.assert_surface_report_blocks_candidate_write(
                        output_root,
                        groups,
                        producer_reports,
                        case_name,
                        surface_report,
                        blocker_detail,
                    )

                report = {
                    'producerReports': {
                        **producer_reports,
                        'surfaces': {'classificationProblems': []},
                    },
                }
                output_directory = output_root / 'explicit-empty'
                written_files = stage_full_candidate(
                    output_directory=output_directory,
                    report=report,
                    **groups,
                )

                self.assertTrue(report['isComplete'])
                self.assertEqual(report['blockers'], [])
                self.assertTrue(output_directory.is_dir())
                self.assertEqual(len(written_files), len(CANONICAL_FILE_NAMES) + 1)
                saved_report = json.loads((output_directory / 'stage-report.json').read_text())
                expected_hashes = {
                    filename: hashlib.sha256((output_directory / filename).read_bytes()).hexdigest()
                    for filename in CANONICAL_FILE_NAMES
                }
                self.assertEqual(saved_report['documentHashes'], expected_hashes)

    def test_valid_explicit_binding_resolves_only_its_stale_producer_blocker(self):
        documents = empty_candidate_documents()
        documents['roads.geojson'] = minimal_collection([
            street_feature('local:street-a', ['way/100']),
        ])
        documents['buildings.geojson'] = minimal_collection([building_feature('way/1')])
        groups = candidate_document_groups(documents)
        source_blocker = {
            'code': 'unresolved_address_street',
            'entityId': 'way/1',
            'streetName': 'Main',
        }
        producer_report = {
            'adoptionBlockers': [source_blocker],
            'unresolvedAddressStreetNames': [
                {'entityId': 'way/1', 'streetName': 'Main'},
            ],
            'conflicts': [],
        }
        report = {
            'producerReports': {
                'surfaces': {'classificationProblems': []},
                'roads': {'inventory': {'isComplete': True}},
                'entities': producer_report,
                'remaining': {'complete': True, 'unresolved': {}},
            },
        }
        reviewed_sources = {
            'buildings.geojson': {
                'features': [{
                    'properties': {'entityId': 'way/1', 'addr:street': 'Main'},
                }],
            },
        }

        with tempfile.TemporaryDirectory() as temporary_directory:
            temporary_path = Path(temporary_directory)
            bindings_path = temporary_path / 'bindings.json'
            write_json(bindings_path, {'way/1': 'local:street-a'})
            output_directory = temporary_path / 'candidate'
            with mock.patch.object(
                canonical_stage,
                'validate_full_candidate',
                return_value={'passed': True},
            ):
                written = stage_full_candidate(
                    output_directory=output_directory,
                    report=report,
                    reviewed_sources=reviewed_sources,
                    road_collection_for_bindings=documents['roads.geojson'],
                    explicit_address_bindings_path=bindings_path,
                    **groups,
                )

            self.assertTrue(report['isComplete'])
            self.assertEqual(report['blockers'], [])
            self.assertEqual(producer_report['adoptionBlockers'], [source_blocker])
            saved_report = json.loads((output_directory / 'stage-report.json').read_text())
            self.assertEqual(saved_report['writtenFiles'], written)

    def test_run_stage_records_hashes_for_reused_inputs_without_claiming_pbf_verification(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            stage_directories = create_staged_inputs(root)
            reviewed_sources_directory = root / 'reviewed-sources'
            reviewed_sources_directory.mkdir()
            pbf_path = root / 'unused.osm.pbf'
            pbf_path.write_bytes(b'not read when every stage is reused')
            source_corrections_path = empty_source_corrections_file(root)

            with mock.patch.object(
                canonical_stage,
                'write_candidate',
                side_effect=lambda **kwargs: ['candidate-written'],
                create=True,
            ):
                written, report = run_stage(
                    output_directory=root / 'candidate',
                    pbf_path=pbf_path,
                    expected_sha256='0' * 64,
                    reviewed_sources_directory=reviewed_sources_directory,
                    staged_surface_directory=stage_directories['surfaces'],
                    staged_entity_directory=stage_directories['entities'],
                    staged_remaining_directory=stage_directories['remaining'],
                    staged_roads_directory=stage_directories['roads'],
                    source_corrections_path=source_corrections_path,
                )

            self.assertEqual(written, ['candidate-written'])
            self.assertFalse(report['pbfInput']['verified'])
            self.assertIsNone(report['pbfInput']['actualSha256'])
            self.assertEqual(report['sourceCorrections']['applied'], [])
            self.assertEqual(report['sourceCorrections']['blockers'], [])
            self.assertEqual(
                report['producerReports']['entities']['adoptionBlockers'],
                [],
            )
            for stage_name, directory in stage_directories.items():
                for filename in directory.iterdir():
                    expected_hash = hashlib.sha256(filename.read_bytes()).hexdigest()
                    self.assertEqual(
                        report['stagedInputHashes'][stage_name]['files'][filename.name],
                        expected_hash,
                    )

    def test_run_stage_reports_missing_source_correction_as_blocker(self):
        correction = {
            'sourceEntityId': 'way/1',
            'sourceVersion': 1,
            'tag': 'surface',
            'rawValue': 'asfaltww',
            'reviewedValue': 'asphalt',
            'reason': 'Regression fixture',
            'decidedBy': 'test owner',
            'decidedOn': '2026-12-04',
            'issue': '#696',
        }
        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            stage_directories = create_staged_inputs(root)
            reviewed_sources_directory = root / 'reviewed-sources'
            reviewed_sources_directory.mkdir()
            pbf_path = root / 'unused.osm.pbf'
            pbf_path.write_bytes(b'not read when every stage is reused')
            corrections_path = source_corrections_file(root, [correction])

            with self.assertRaisesRegex(
                ValueError, 'stale-source-correction'
            ) as raised:
                run_stage(
                    output_directory=root / 'candidate',
                    pbf_path=pbf_path,
                    expected_sha256='0' * 64,
                    reviewed_sources_directory=reviewed_sources_directory,
                    staged_surface_directory=stage_directories['surfaces'],
                    staged_entity_directory=stage_directories['entities'],
                    staged_remaining_directory=stage_directories['remaining'],
                    staged_roads_directory=stage_directories['roads'],
                    source_corrections_path=corrections_path,
                )

        correction_blocker = raised.exception.report['blockers'][0]
        self.assertEqual(correction_blocker['source'], 'sourceCorrections')
        self.assertEqual(
            correction_blocker['details']['entry']['sourceEntityId'],
            'way/1',
        )
        self.assertEqual(
            correction_blocker['details']['reason'],
            'source-object-missing',
        )

    def test_run_stage_restores_committed_correction_evidence_from_reused_stages(self):
        committed_ledger = (
            Path(__file__).resolve().parents[1]
            / 'sources'
            / 'source-corrections.json'
        )
        ledger = json.loads(committed_ledger.read_text(encoding='utf-8'))
        evidence = {
            'sha256': hashlib.sha256(committed_ledger.read_bytes()).hexdigest(),
            'applied': [
                {'entry': correction, 'where': 'entities'}
                for correction in ledger['corrections']
            ],
        }
        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            stage_directories = create_staged_inputs(root)
            for stage_name in ('entities', 'roads'):
                report_path = next(stage_directories[stage_name].glob('*report.json'))
                producer_report = json.loads(report_path.read_text(encoding='utf-8'))
                producer_report['sourceCorrections'] = evidence
                write_json(report_path, producer_report)
            reviewed_sources_directory = root / 'reviewed-sources'
            reviewed_sources_directory.mkdir()
            pbf_path = root / 'unused.osm.pbf'
            pbf_path.write_bytes(b'not read when every stage is reused')

            with mock.patch.object(
                canonical_stage,
                'write_candidate',
                side_effect=lambda **kwargs: ['candidate-written'],
                create=True,
            ):
                written, report = run_stage(
                    output_directory=root / 'candidate',
                    pbf_path=pbf_path,
                    expected_sha256='0' * 64,
                    reviewed_sources_directory=reviewed_sources_directory,
                    staged_surface_directory=stage_directories['surfaces'],
                    staged_entity_directory=stage_directories['entities'],
                    staged_remaining_directory=stage_directories['remaining'],
                    staged_roads_directory=stage_directories['roads'],
                    source_corrections_path=committed_ledger,
                )

        self.assertEqual(written, ['candidate-written'])
        self.assertEqual(report['sourceCorrections']['blockers'], [])
        self.assertEqual(
            report['sourceCorrections']['applied'],
            evidence['applied'],
        )

    def test_run_stage_rejects_wrong_pbf_digest_before_surface_reader(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            stage_directories = create_staged_inputs(root)
            reviewed_sources_directory = root / 'reviewed-sources'
            reviewed_sources_directory.mkdir()
            pbf_path = root / 'wrong.osm.pbf'
            pbf_path.write_bytes(b'wrong input bytes')

            with (
                mock.patch.object(
                    canonical_import,
                    'collect_pbf_sources',
                    side_effect=AssertionError('surface reader ran before digest verification'),
                ) as collect_sources,
                mock.patch.object(
                    canonical_import,
                    'pbf_coverage_extent',
                    side_effect=AssertionError('coverage reader ran before digest verification'),
                ) as coverage_reader,
            ):
                with self.assertRaisesRegex(ValueError, 'SHA-256 mismatch') as raised:
                    run_stage(
                        output_directory=root / 'candidate',
                        pbf_path=pbf_path,
                        expected_sha256='0' * 64,
                        reviewed_sources_directory=reviewed_sources_directory,
                        staged_entity_directory=stage_directories['entities'],
                        staged_remaining_directory=stage_directories['remaining'],
                        staged_roads_directory=stage_directories['roads'],
                    )

            collect_sources.assert_not_called()
            coverage_reader.assert_not_called()
            self.assertEqual(
                raised.exception.report['pbfInput']['actualSha256'],
                hashlib.sha256(pbf_path.read_bytes()).hexdigest(),
            )
            self.assertFalse(raised.exception.report['pbfInput']['verified'])

    def test_run_stage_requires_reviewed_restriction_inventory_for_pbf_roads(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            stage_directories = create_staged_inputs(root, include_roads=False)
            reviewed_sources_directory = root / 'reviewed-sources'
            reviewed_sources_directory.mkdir()
            pbf_path = root / 'pinned.osm.pbf'
            pbf_path.write_bytes(b'pinned input')
            expected_sha256 = hashlib.sha256(pbf_path.read_bytes()).hexdigest()

            with mock.patch.object(
                canonical_stage,
                'collect_road_sources',
                side_effect=AssertionError('road reader ran without reviewed restrictions'),
            ) as collect_sources:
                with self.assertRaisesRegex(ValueError, 'reviewed restriction IDs'):
                    run_stage(
                        output_directory=root / 'candidate',
                        pbf_path=pbf_path,
                        expected_sha256=expected_sha256,
                        reviewed_sources_directory=reviewed_sources_directory,
                        staged_surface_directory=stage_directories['surfaces'],
                        staged_entity_directory=stage_directories['entities'],
                        staged_remaining_directory=stage_directories['remaining'],
                    )

            collect_sources.assert_not_called()

            with mock.patch.object(
                canonical_stage,
                'collect_road_sources',
                side_effect=AssertionError('road reader ran with a partial inventory'),
            ) as collect_sources:
                with self.assertRaisesRegex(ValueError, 'all 286 reviewed restriction IDs'):
                    run_stage(
                        output_directory=root / 'candidate',
                        pbf_path=root / 'missing-pinned.osm.pbf',
                        expected_sha256='70de54274bad52be8452852995f34280b5cbf37f2bbb207dcf56cb90410a3a5b',
                        reviewed_sources_directory=reviewed_sources_directory,
                        staged_surface_directory=stage_directories['surfaces'],
                        staged_entity_directory=stage_directories['entities'],
                        staged_remaining_directory=stage_directories['remaining'],
                        reviewed_restriction_ids=['relation/50'],
                    )

            collect_sources.assert_not_called()

    def test_run_stage_reuses_approved_mappings_from_prior_roads_document(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            stage_directories = create_staged_inputs(root, include_roads=False)
            reviewed_sources_directory = root / 'reviewed-sources'
            reviewed_sources_directory.mkdir()
            pbf_path = root / 'pinned.osm.pbf'
            pbf_path.write_bytes(b'pinned input')
            expected_sha256 = hashlib.sha256(pbf_path.read_bytes()).hexdigest()
            prior_roads_path = root / 'prior-roads.geojson'
            prior_roads = minimal_collection([
                street_feature('local:street-a', ['way/100']),
            ])
            write_json(prior_roads_path, prior_roads)
            expected_mappings = canonical_stage.approved_street_mappings_from_roads(prior_roads)
            source_corrections_path = empty_source_corrections_file(root)

            with (
                mock.patch.object(
                    canonical_stage,
                    'collect_road_sources',
                    return_value={'roads': []},
                ),
                mock.patch.object(
                    canonical_stage,
                    'build_roads_document',
                    return_value=(minimal_collection(), {}, {}),
                ) as build_roads,
                mock.patch.object(
                    canonical_stage,
                    'write_candidate',
                    side_effect=lambda **kwargs: ['candidate-written'],
                    create=True,
                ),
            ):
                run_stage(
                    output_directory=root / 'candidate',
                    pbf_path=pbf_path,
                    expected_sha256=expected_sha256,
                    reviewed_sources_directory=reviewed_sources_directory,
                    staged_surface_directory=stage_directories['surfaces'],
                    staged_entity_directory=stage_directories['entities'],
                    staged_remaining_directory=stage_directories['remaining'],
                    prior_roads_document=prior_roads_path,
                    reviewed_restriction_ids=['relation/50'],
                    source_corrections_path=source_corrections_path,
                )

            self.assertEqual(
                build_roads.call_args.kwargs['approved_street_mappings'],
                expected_mappings,
            )
            self.assertEqual(
                build_roads.call_args.kwargs['settlement_scope_index'][
                    'settlementEntityIds'
                ],
                [],
            )

    def test_surface_fallback_selects_reviewed_sources_and_committed_resolutions(self):
        committed_sources_directory = Path(__file__).resolve().parents[1] / 'sources'
        resolutions_path = committed_sources_directory / 'green-resolutions.json'
        read_resolutions = canonical_import.read_green_resolutions
        (
            green_exclusions,
            owner_fact_transfers,
            resolution_pbf_sha256,
            resolution_pbf_timestamp,
        ) = read_resolutions(resolutions_path)
        self.assertEqual(
            resolution_pbf_sha256,
            canonical_stage.PINNED_PBF_SHA256,
        )
        self.assertEqual(
            resolution_pbf_timestamp,
            remaining_domains.PINNED_OSM_TIMESTAMP,
        )
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)
        source_directory = Path(temporary_directory.name) / 'reviewed-sources'
        source_directory.mkdir()
        (source_directory / 'green-resolutions.json').write_bytes(
            resolutions_path.read_bytes()
        )
        (source_directory / 'context-countries.geojson').write_text(
            '[]\n', encoding='utf-8'
        )
        (source_directory / 'inland-land.geojson').write_bytes(
            (committed_sources_directory / 'inland-land.geojson').read_bytes()
        )
        country_geometry = {
            'type': 'Polygon',
            'coordinates': [[[0, 0], [1, 0], [1, 1], [0, 0]]],
        }
        country_feature = {
            'type': 'Feature', 'geometry': country_geometry,
            'properties': {'kind': 'country'},
        }
        (source_directory / 'land.geojson').write_text(json.dumps({
            'type': 'FeatureCollection', 'features': [country_feature],
        }), encoding='utf-8')
        protected_areas_path = source_directory / 'protected-areas.geojson'
        protected_areas_path.write_text(json.dumps({
            'type': 'FeatureCollection', 'features': [],
        }), encoding='utf-8')
        (source_directory / 'green-area-label-lines.json').write_text(
            json.dumps({
                'format': 'cg-map/green-area-label-lines/v1',
                'derivedFrom': {
                    'rule': 'greenAreaLabelLines from data/tools/green-area-labels.mjs',
                    'greenKinds': list(canonical_import.GREEN_KINDS),
                    'stageDocument': {
                        'file': 'green-areas.geojson',
                        'sha256': 'a' * 64,
                    },
                },
                'ownerPlacements': [],
            }),
            encoding='utf-8',
        )
        (source_directory / 'surface-label-points.json').write_text(
            json.dumps({
                'format': 'cg-map/surface-label-points/v1',
                'derivedFrom': {
                    'rule': (
                        'shapely.ops.polylabel on largest owner polygon part, '
                        'rounded to six decimals'
                    ),
                    'stageDocument': {
                        'file': 'surface.geojson',
                        'sha256': 'a' * 64,
                    },
                },
                'ownerPlacements': [],
            }),
            encoding='utf-8',
        )
        (source_directory / 'slopes.geojson').write_text(json.dumps({
            'type': 'FeatureCollection', 'features': [],
        }), encoding='utf-8')
        raw_green_sources = []
        reviewed_green_ids = {}
        for exclusion in green_exclusions:
            entity_id = exclusion['entityId']
            entity_version = exclusion['entityVersion']
            identity = {
                'entityId': entity_id,
                'entityVersion': entity_version,
                'sourceMemberships': [{
                    'sourceEntityId': entity_id,
                    'sourceEntityVersion': entity_version,
                }],
            }
            raw_green_sources.append({
                'geometry': {
                    'type': 'Polygon',
                    'coordinates': [[[0, 0], [1, 0], [1, 1], [0, 0]]],
                },
                'identity': identity,
                'tags': owner_fact_transfers[entity_id]['facts'],
            })
            reviewed_green_ids[entity_id] = entity_version

        unreviewed_source = json.loads(json.dumps(raw_green_sources[0]))
        unreviewed_source['identity']['entityId'] = 'way/999'
        unreviewed_source['identity']['sourceMemberships'][0][
            'sourceEntityId'
        ] = 'way/999'
        raw_sources = {name: [] for name in SOURCE_COLLECTIONS}
        raw_sources['green_area_sources'] = [
            *raw_green_sources,
            unreviewed_source,
        ]
        reviewed_selection = {
            name: {} for name in SOURCE_COLLECTIONS
        }
        reviewed_selection['green_area_sources'] = reviewed_green_ids
        reviewed_inputs = {
            'collections': reviewed_selection,
            'administrativeAnnotations': {},
            'retirements': {
                'context': [],
                'generatedOcean': [],
                'coastlineFeatureCopies': [],
                'unassignedWater': [],
            },
            'reviewedSourceFiles': [],
        }
        coverage_extent = {
            'type': 'Polygon',
            'coordinates': [[[0, 0], [1, 0], [1, 1], [0, 0]]],
        }
        empty_documents = {
            'administrative': minimal_collection(),
            'surface': minimal_collection(),
            'green-areas': minimal_collection(),
        }
        empty_documents['surface']['features'] = [{
            'type': 'Feature', 'geometry': country_geometry,
            'properties': {'kind': 'land'},
        }, {
            'type': 'Feature',
            'geometry': {
                'type': 'Polygon',
                'coordinates': [[[2, 0], [3, 0], [3, 1], [2, 0]]],
            },
            'properties': {'kind': 'sea'},
        }]
        with (
            mock.patch.object(
                canonical_import,
                'collect_pbf_sources',
                return_value=raw_sources,
            ),
            mock.patch.object(
                canonical_import,
                'read_context_sources',
                return_value=[],
            ) as read_context,
            mock.patch.object(
                canonical_import,
                'read_reviewed_source_selection',
                return_value=reviewed_inputs,
            ) as read_reviewed,
            mock.patch.object(
                canonical_import,
                'pbf_coverage_extent',
                return_value=coverage_extent,
            ),
            mock.patch.object(
                canonical_import,
                'build_canonical_candidates',
                return_value=empty_documents,
            ) as build_candidates,
            mock.patch.object(
                canonical_import,
                'make_source_report',
                return_value={},
            ),
            mock.patch.object(
                canonical_import,
                'read_green_resolutions',
                side_effect=read_resolutions,
            ) as read_green_resolutions,
        ):
            canonical_stage.load_surface_documents(
                staged_surface_directory=None,
                pbf_path='pinned.osm.pbf',
                expected_sha256=canonical_stage.PINNED_PBF_SHA256,
                reviewed_sources_directory=source_directory,
            )

        read_context.assert_called_once_with(
            source_directory / 'context-countries.geojson'
        )
        read_green_resolutions.assert_called_once_with(
            source_directory / 'green-resolutions.json'
        )
        read_reviewed.assert_called_once_with(source_directory)
        selected_sources = build_candidates.call_args.args[0]
        selected_green_ids = [
            source['identity']['entityId']
            for source in selected_sources['green_area_sources']
        ]
        self.assertEqual(selected_green_ids, sorted(reviewed_green_ids))
        self.assertEqual(
            build_candidates.call_args.kwargs['green_exclusions'],
            green_exclusions,
        )
        self.assertEqual(
            build_candidates.call_args.kwargs['owner_fact_transfers'],
            owner_fact_transfers,
        )
        self.assertEqual(
            build_candidates.call_args.kwargs['label_line_seeds'], []
        )
        self.assertEqual(
            build_candidates.call_args.kwargs['label_point_seeds'], []
        )
        self.assertEqual(
            build_candidates.call_args.kwargs['slope_features'], []
        )
        self.assertEqual(
            build_candidates.call_args.kwargs['expected_pbf_sha256'],
            canonical_stage.PINNED_PBF_SHA256,
        )
        self.assertEqual(
            build_candidates.call_args.kwargs[
                'expected_pbf_replication_timestamp'
            ],
            remaining_domains.PINNED_OSM_TIMESTAMP,
        )

    def test_reviewed_source_hashes_include_surface_control_inputs(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            source_directory = Path(temporary_directory)
            expected_hashes = {}
            for filename in (
                'green-resolutions.json',
                'context-countries.geojson',
                'slopes.geojson',
                'green-area-label-lines.json',
                'turn-restrictions.json',
            ):
                source_bytes = json.dumps({'source': filename}).encode('utf-8')
                (source_directory / filename).write_bytes(source_bytes)
                expected_hashes[filename] = hashlib.sha256(
                    source_bytes
                ).hexdigest()

            reviewed_sources, source_hashes = canonical_stage._load_reviewed_sources(
                source_directory
            )

        self.assertEqual(set(reviewed_sources), set(expected_hashes))
        for filename, expected_hash in expected_hashes.items():
            self.assertEqual(source_hashes[filename], expected_hash)

    def test_cli_defaults_to_committed_pbf_and_reviewed_inputs(self):
        cli, cli_path = load_stage_cli()
        with mock.patch.object(
            sys,
            'argv',
            [str(cli_path), '--output-directory', 'candidate-output'],
        ):
            arguments = cli.parse_args()

        source_directory = Path(__file__).resolve().parents[1] / 'sources'
        self.assertEqual(
            arguments.pbf_path,
            str(DEFAULT_PBF),
        )
        self.assertEqual(
            arguments.expected_sha256,
            canonical_stage.PINNED_PBF_SHA256,
        )
        self.assertIsNone(arguments.green_resolutions)
        self.assertEqual(
            arguments.reviewed_restriction_ids_file,
            str(source_directory / 'turn-restrictions.json'),
        )
        restriction_ids = cli.load_reviewed_restriction_ids(
            arguments.reviewed_restriction_ids_file
        )
        self.assertEqual(
            len(restriction_ids),
            canonical_stage.PINNED_REVIEWED_RESTRICTION_COUNT,
        )

    def test_restriction_loader_reads_turn_restrictions_entity_ids(self):
        cli, _ = load_stage_cli()
        with tempfile.TemporaryDirectory() as temporary_directory:
            inventory_path = Path(temporary_directory) / 'turn-restrictions.json'
            inventory_path.write_text(json.dumps({
                'restrictions': [
                    {'entityId': 'relation/12'},
                    {'entityId': 'relation/34'},
                ],
            }), encoding='utf-8')

            restriction_ids = cli.load_reviewed_restriction_ids(inventory_path)

        self.assertEqual(restriction_ids, ['relation/12', 'relation/34'])

    def test_cli_prints_structured_value_error_report(self):
        cli, cli_path = load_stage_cli()

        class StructuredFailure(ValueError):
            report = {'bindingConflicts': [{'entityId': 'way/1'}]}

        arguments = [
            str(cli_path),
            '--output-directory', '/tmp/candidate',
            '--pbf-path', '/tmp/pinned.osm.pbf',
            '--expected-sha256', '0' * 64,
        ]
        stderr = io.StringIO()
        with mock.patch.object(sys, 'argv', arguments):
            with mock.patch.object(cli, 'run_stage', side_effect=StructuredFailure('invalid input')):
                with contextlib.redirect_stderr(stderr):
                    with self.assertRaises(SystemExit) as raised:
                        cli.main()

        self.assertEqual(raised.exception.code, 1)
        printed_report = json.loads(stderr.getvalue())
        self.assertEqual(printed_report['bindingConflicts'], [{'entityId': 'way/1'}])
        self.assertEqual(printed_report['error'], 'invalid input')
