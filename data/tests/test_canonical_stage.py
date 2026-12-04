"""Focused tests for full canonical candidate staging orchestration."""

import json
import tempfile
import unittest
from pathlib import Path

from data.tools.osm_extract.address_bindings import (
    apply_address_bindings,
    build_address_binding_report,
)
from data.tools.osm_extract.canonical_stage import (
    CANONICAL_FILE_NAMES,
    CanonicalStageError,
    assemble_candidate_documents,
    deterministic_local_street_id,
    stage_full_candidate,
)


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


class CanonicalStageTest(unittest.TestCase):
    def test_deterministic_local_street_id_is_stable_and_local(self):
        first = deterministic_local_street_id(['way/10', 'way/20'])
        second = deterministic_local_street_id(['way/20', 'way/10'])
        other = deterministic_local_street_id(['way/10', 'way/21'])
        self.assertEqual(first, second)
        self.assertTrue(first.startswith('local:'))
        self.assertNotEqual(first, other)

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
