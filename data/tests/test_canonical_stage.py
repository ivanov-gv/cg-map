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

from data.tools.osm_extract.address_bindings import (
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
from data.tools.osm_extract import canonical_stage


def minimal_collection(features=None):
    return {
        'type': 'FeatureCollection',
        'entitySchemaVersion': 2,
        'features': features or [],
    }


def street_feature(entity_id, source_way_ids):
    return {
        'type': 'Feature',
        'geometry': None,
        'properties': {
            'kind': 'street',
            'entityId': entity_id,
            'entityVersion': 'sha256:' + '1' * 64,
            'sourceMemberships': [
                {'sourceEntityId': way_id, 'sourceEntityVersion': 1}
                for way_id in source_way_ids
            ],
            'name': 'Test Street',
        },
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
        }
        report = apply_address_bindings(candidates, road_collection, reviewed_sources)
        self.assertEqual(report['summary']['applied'], 1)
        self.assertEqual(report['summary']['conflicts'], 0)
        props = candidates['buildings.geojson']['features'][0]['properties']
        self.assertEqual(props['addr:streetEntityId'], 'local:street-a')
        self.assertNotIn('addr:street', props)

    def test_address_binding_reports_ambiguous_reviewed_link(self):
        road_collection = minimal_collection([
            street_feature('local:street-a', ['way/100']),
            street_feature('local:street-b', ['way/100', 'way/200']),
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
        }
        report = apply_address_bindings(candidates, road_collection, reviewed_sources)
        self.assertEqual(report['summary']['applied'], 0)
        self.assertEqual(report['summary']['conflicts'], 1)
        self.assertEqual(report['conflicts'][0]['conflict'], 'reviewed_link_ambiguous')
        self.assertNotIn(
            'addr:streetEntityId',
            candidates['buildings.geojson']['features'][0]['properties'],
        )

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
            street_feature('local:street-a', ['way/100']),
            street_feature('local:street-b', ['way/100', 'way/200']),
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
        }
        binding_report = apply_address_bindings(candidates, road_collection, reviewed_sources)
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
        }
        with tempfile.TemporaryDirectory() as tmp:
            bindings_path = Path(tmp) / 'bindings.json'
            bindings_path.write_text(json.dumps({'way/1': 'local:street-z'}), encoding='utf-8')
            report = apply_address_bindings(
                candidates, road_collection, reviewed_sources, explicit_bindings_path=bindings_path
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
        }
        report = apply_address_bindings(candidates, road_collection, reviewed_sources)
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
                )

            self.assertEqual(written, ['candidate-written'])
            self.assertFalse(report['pbfInput']['verified'])
            self.assertIsNone(report['pbfInput']['actualSha256'])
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
                    canonical_stage,
                    'collect_pbf_sources',
                    side_effect=AssertionError('surface reader ran before digest verification'),
                ) as collect_sources,
                mock.patch.object(
                    canonical_stage,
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

    def test_cli_prints_structured_value_error_report(self):
        cli_path = Path(__file__).resolve().parents[1] / 'tools' / 'stage-canonical-candidate.py'
        specification = importlib.util.spec_from_file_location('stage_canonical_candidate', cli_path)
        cli = importlib.util.module_from_spec(specification)
        specification.loader.exec_module(cli)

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
