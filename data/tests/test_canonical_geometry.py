"""Tests for geometry relationships owned by canonical map files."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

TOOLS_DIRECTORY = Path(__file__).resolve().parents[1] / 'tools'
sys.path.insert(0, str(TOOLS_DIRECTORY))

from canonical_geometry import validate_file


def rectangle(minimum_longitude, minimum_latitude, maximum_longitude, maximum_latitude):
    """Return a closed, counterclockwise rectangular ring."""
    return [
        [minimum_longitude, minimum_latitude],
        [maximum_longitude, minimum_latitude],
        [maximum_longitude, maximum_latitude],
        [minimum_longitude, maximum_latitude],
        [minimum_longitude, minimum_latitude],
    ]


def feature(entity_id, kind, geometry_type, coordinates, **properties):
    """Build a canonical feature from its identity, role, geometry and own facts."""
    feature_properties = {'entityId': entity_id, 'kind': kind, **properties}
    return {
        'type': 'Feature',
        'geometry': {'type': geometry_type, 'coordinates': coordinates},
        'properties': feature_properties,
    }


def collection(features, **properties):
    """Build one in-memory GeoJSON collection with optional file metadata."""
    return {'type': 'FeatureCollection', 'features': features, **properties}


class CanonicalGeometryTests(unittest.TestCase):
    def test_administrative_allows_uncovered_country_areas(self):
        country = feature('country-1', 'country', 'Polygon', [rectangle(0, 0, 4, 4)])
        municipality = feature(
            'municipality-1', 'municipality', 'Polygon', [rectangle(0, 0, 1, 1)],
            countryEntityId='country-1',
        )

        violations = validate_file(
            'administrative.geojson',
            collection([country, municipality]),
        )

        self.assertEqual(violations, [])

    def test_administrative_reports_overlaps_and_invalid_country_ownership(self):
        features = [
            feature('country-1', 'country', 'Polygon', [rectangle(0, 0, 3, 3)]),
            feature('country-2', 'country', 'Polygon', [rectangle(2, 0, 4, 3)]),
            feature(
                'municipality-1', 'municipality', 'Polygon', [rectangle(0, 0, 1, 1)],
                countryEntityId='country-1',
            ),
            feature(
                'municipality-2', 'municipality', 'Polygon', [rectangle(0.5, 0, 1.5, 1)],
                countryEntityId='country-1',
            ),
            feature(
                'municipality-3', 'municipality', 'Polygon', [rectangle(5, 0, 6, 1)],
                countryEntityId='country-1',
            ),
            feature(
                'municipality-4', 'municipality', 'Polygon', [rectangle(6, 0, 7, 1)],
                countryEntityId='missing-country',
            ),
        ]

        violations = validate_file('administrative.geojson', collection(features))
        violation_codes = {violation['code'] for violation in violations}

        self.assertEqual(
            violation_codes,
            {
                'country_overlap',
                'municipality_overlap',
                'municipality_outside_country',
                'unresolved_country',
            },
        )

    def test_surface_allows_water_line_inside_area_and_shared_edges(self):
        features = [
            feature('land-1', 'land', 'Polygon', [rectangle(0, 0, 4, 4)]),
            feature('water-1', 'water-area', 'Polygon', [rectangle(4, 0, 6, 4)]),
            feature('water-line-1', 'water-line', 'LineString', [[5, 1], [5, 3]]),
        ]

        violations = validate_file(
            'surface.geojson',
            collection(features, coverageExtent=[0, 0, 6, 4]),
        )

        self.assertEqual(violations, [])

    def test_surface_reports_area_overlap_and_geometry_outside_extent(self):
        features = [
            feature('land-1', 'land', 'Polygon', [rectangle(0, 0, 3, 3)]),
            feature('water-1', 'water-area', 'Polygon', [rectangle(2, 0, 4, 3)]),
            feature('water-line-1', 'water-line', 'LineString', [[9, 1], [11, 1]]),
        ]

        violations = validate_file(
            'surface.geojson',
            collection(features, coverageExtent=[0, 0, 4, 3]),
        )
        violation_codes = {violation['code'] for violation in violations}

        self.assertEqual(violation_codes, {'surface_overlap', 'outside_coverage'})

    def test_surface_reports_uncovered_extent_even_when_a_water_line_crosses_gap(self):
        features = [
            feature('land-1', 'land', 'Polygon', [rectangle(0, 0, 1.5, 4)]),
            feature('water-1', 'water-area', 'Polygon', [rectangle(2.5, 0, 4, 4)]),
            feature('water-line-1', 'water-line', 'LineString', [[2, 0], [2, 4]]),
        ]

        violations = validate_file(
            'surface.geojson',
            collection(features, coverageExtent=[0, 0, 4, 4]),
        )
        violation_codes = {violation['code'] for violation in violations}

        self.assertEqual(violation_codes, {'uncovered_coverage'})

    def test_green_area_shades_allow_shared_edges_and_protected_overlap(self):
        features = [
            feature('green-1', 'park', 'Polygon', [rectangle(0, 0, 2, 2)]),
            feature('protected-1', 'protected-area', 'Polygon', [rectangle(1, 0, 3, 2)]),
            feature(
                'shade-1', 'shade', 'Polygon', [rectangle(1, 0, 2, 1)],
                greenAreaEntityId='green-1',
            ),
        ]

        violations = validate_file('green-areas.geojson', collection(features))

        self.assertEqual(violations, [])

    def test_green_area_reports_unresolved_owner_and_shade_outside_owner(self):
        features = [
            feature('green-1', 'park', 'Polygon', [rectangle(0, 0, 1, 1)]),
            feature(
                'shade-1', 'shade', 'Polygon', [rectangle(0, 0, 2, 1)],
                greenAreaEntityId='green-1',
            ),
            feature(
                'shade-2', 'shade', 'Polygon', [rectangle(0, 0, 1, 1)],
                greenAreaEntityId='missing-green',
            ),
        ]

        violations = validate_file('green-areas.geojson', collection(features))
        violation_codes = {violation['code'] for violation in violations}

        expected_violation_codes = {
            'shade_outside_owner',
            'unresolved_green_area',
        }
        self.assertEqual(violation_codes, expected_violation_codes)

    def test_settlements_allow_isolated_points_and_check_linked_area(self):
        features = [
            feature('settlement-1', 'settlement', 'Point', [1, 1]),
            feature('settlement-2', 'settlement', 'Point', [4, 4]),
            feature(
                'area-1', 'settlement-area', 'Polygon', [rectangle(0, 0, 2, 2)],
                settlementEntityId='settlement-1',
            ),
        ]

        violations = validate_file('settlements.geojson', collection(features))

        self.assertEqual(violations, [])

    def test_settlements_report_outside_points_and_duplicate_areas(self):
        features = [
            feature('settlement-1', 'settlement', 'Point', [3, 3]),
            feature(
                'area-1', 'settlement-area', 'Polygon', [rectangle(0, 0, 2, 2)],
                settlementEntityId='settlement-1',
            ),
            feature(
                'area-2', 'settlement-area', 'Polygon', [rectangle(0, 0, 2, 2)],
                settlementEntityId='settlement-1',
            ),
        ]

        violations = validate_file('settlements.geojson', collection(features))
        violation_codes = {violation['code'] for violation in violations}

        self.assertEqual(
            violation_codes,
            {'settlement_outside_area', 'duplicate_settlement_area'},
        )

    def test_buildings_use_position_pairs_and_entrance_boundary(self):
        features = [
            feature(
                'building-1', 'building', 'Polygon', [rectangle(0, 0, 2, 2)],
                labelPoint=[1, 1], iconPoint=[1.5, 1.5],
            ),
            feature(
                'entrance-1', 'entrance', 'Point', [0, 1],
                buildingEntityId='building-1',
            ),
        ]

        violations = validate_file('buildings.geojson', collection(features))

        self.assertEqual(violations, [])

    def test_buildings_report_outside_labels_and_interior_entrances(self):
        features = [
            feature(
                'building-1', 'building', 'Polygon', [rectangle(0, 0, 2, 2)],
                labelPoint=[3, 1], iconPoint=[3, 1],
            ),
            feature(
                'entrance-1', 'entrance', 'Point', [1, 1],
                buildingEntityId='building-1',
            ),
            feature(
                'entrance-2', 'entrance', 'Point', [0, 1],
                buildingEntityId='missing-building',
            ),
        ]

        violations = validate_file('buildings.geojson', collection(features))
        violation_codes = {violation['code'] for violation in violations}

        expected_violation_codes = {
            'label_outside_building',
            'icon_outside_building',
            'entrance_not_on_boundary',
            'unresolved_building',
        }
        self.assertEqual(violation_codes, expected_violation_codes)

    def test_roads_accept_matching_local_junction_endpoints(self):
        features = [
            feature('junction-1', 'junction', 'Point', [0, 0]),
            feature('junction-2', 'junction', 'Point', [2, 0]),
            {
                'type': 'Feature',
                'geometry': None,
                'properties': {'entityId': 'street-1', 'kind': 'street'},
            },
            feature('restriction-1', 'restriction', 'Point', [0, 0]),
            feature(
                'road-1', 'road', 'LineString', [[0, 0], [1, 0], [2, 0]],
                startNode='junction-1', endNode='junction-2',
            ),
        ]

        violations = validate_file('roads.geojson', collection(features))

        self.assertEqual(violations, [])

    def test_roads_report_unresolved_or_misplaced_junction_references(self):
        features = [
            feature('junction-1', 'junction', 'Point', [0, 1]),
            feature(
                'road-1', 'road', 'LineString', [[0, 0], [2, 0]],
                startNode='junction-1', endNode='missing-junction',
            ),
        ]

        violations = validate_file('roads.geojson', collection(features))
        violation_codes = {violation['code'] for violation in violations}

        self.assertEqual(
            violation_codes,
            {'junction_endpoint_mismatch', 'unresolved_junction'},
        )

    def test_relief_accepts_oriented_contours_and_a_higher_summit(self):
        features = [
            feature(
                'contour-100', 'contour', 'LineString', rectangle(0, 0, 4, 4),
                elevation=100,
            ),
            feature(
                'contour-200', 'contour', 'LineString', rectangle(1, 1, 3, 3),
                elevation=200,
            ),
            feature('summit-1', 'summit', 'Point', [2, 2], ele=250),
        ]

        violations = validate_file('relief.geojson', collection(features))

        self.assertEqual(violations, [])

    def test_relief_reports_crossings_orientation_and_summit_height(self):
        reversed_outer_ring = list(reversed(rectangle(0, 0, 4, 4)))
        features = [
            feature(
                'contour-100', 'contour', 'LineString', reversed_outer_ring,
                elevation=100,
            ),
            feature(
                'contour-200', 'contour', 'LineString', rectangle(1, 1, 3, 3),
                elevation=200,
            ),
            feature(
                'contour-300', 'contour', 'LineString', [[0, 2], [4, 2]],
                elevation=300,
            ),
            feature(
                'contour-invalid', 'contour', 'LineString',
                [[5, 0], [7, 2], [5, 2], [7, 0], [5, 0]],
                elevation=400,
            ),
            feature('summit-1', 'summit', 'Point', [2, 2], ele=150),
        ]

        violations = validate_file('relief.geojson', collection(features))
        violation_codes = {violation['code'] for violation in violations}

        self.assertEqual(
            violation_codes,
            {
                'contour_crossing',
                'contour_orientation',
                'invalid_contour_ring',
                'summit_below_contour',
            },
        )

    def test_canyon_rim_needs_no_river_or_orientation_reference(self):
        rim = feature('rim-1', 'canyon-rim', 'LineString', [[0, 0], [1, 1], [2, 0]])

        violations = validate_file('canyon-rims.geojson', collection([rim]))

        self.assertEqual(violations, [])

    def test_canyon_rim_reports_a_self_crossing_line(self):
        crossing_path = [[0, 0], [2, 2], [0, 2], [2, 0]]
        rim = feature('rim-1', 'canyon-rim', 'LineString', crossing_path)

        violations = validate_file('canyon-rims.geojson', collection([rim]))

        violation_codes = [violation['code'] for violation in violations]
        self.assertEqual(violation_codes, ['invalid_rim_line'])

    def test_other_files_only_need_individually_valid_geometry(self):
        file_features = {
            'bridges.geojson': [
                feature('bridge-1', 'bridge', 'Polygon', [rectangle(0, 0, 1, 1)])
            ],
            'railways.geojson': [
                feature('rail-1', 'rail', 'LineString', [[0, 0], [1, 1]])
            ],
            'places.geojson': [feature('place-1', 'place', 'Point', [1, 1])],
            'transport-stops.geojson': [feature('stop-1', 'stop', 'Point', [1, 1])],
        }

        for filename, features in file_features.items():
            with self.subTest(filename=filename):
                self.assertEqual(validate_file(filename, collection(features)), [])

    def test_invalid_geometry_is_reported_with_structured_fields(self):
        self_crossing_ring = [[0, 0], [2, 2], [0, 2], [2, 0], [0, 0]]
        invalid_polygon = feature('bridge-1', 'bridge', 'Polygon', [self_crossing_ring])

        violations = validate_file('bridges.geojson', collection([invalid_polygon]))

        self.assertEqual(len(violations), 1)
        self.assertEqual(
            set(violations[0]),
            {'file', 'entityId', 'code', 'message'},
        )
        self.assertEqual(violations[0]['file'], 'bridges.geojson')
        self.assertEqual(violations[0]['entityId'], 'bridge-1')
        self.assertEqual(violations[0]['code'], 'invalid_geometry')

    def test_cli_validates_one_file_from_a_different_working_directory(self):
        collection_data = collection(
            [feature('water-1', 'water', 'Polygon', [rectangle(0, 0, 2, 2)])],
            coverageExtent=[0, 0, 1, 1],
        )
        validator_path = TOOLS_DIRECTORY / 'canonical_geometry.py'

        with tempfile.TemporaryDirectory() as temporary_directory:
            collection_path = Path(temporary_directory) / 'surface.geojson'
            collection_path.write_text(json.dumps(collection_data), encoding='utf-8')
            result = subprocess.run(
                [sys.executable, str(validator_path), str(collection_path)],
                cwd=temporary_directory,
                capture_output=True,
                check=False,
                text=True,
            )

        self.assertNotEqual(result.returncode, 0)
        violations = json.loads(result.stdout)
        self.assertEqual(violations[0]['file'], 'surface.geojson')
        self.assertEqual(violations[0]['code'], 'outside_coverage')


if __name__ == '__main__':
    unittest.main()