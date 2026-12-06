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


def junction(entity_id, coordinates, level=0):
    """Build a junction with its owned level and crossing facts."""
    return feature(
        entity_id,
        'junction',
        'Point',
        coordinates,
        level=level,
        junctionKind='crossing',
    )


def road(entity_id, coordinates, start_node, end_node, layer='0'):
    """Build one line with its explicit graph endpoints and stored level."""
    return feature(
        entity_id,
        'residential',
        'LineString',
        coordinates,
        startNode=start_node,
        endNode=end_node,
        layer=layer,
    )


def restriction(entity_id, **properties):
    """Build a geometryless road restriction that names its graph path once."""
    return {
        'type': 'Feature',
        'geometry': None,
        'properties': {'entityId': entity_id, 'kind': 'restriction', **properties},
    }


def road_graph_with_via_node():
    """Build two connected roads and a restriction at their shared junction."""
    restriction_properties = {
        'restriction': 'no_left_turn',
        'from': 'way/1',
        'to': 'way/2',
        'viaNodes': ['node/2'],
    }
    return [
        junction('node/1', [0, 0]),
        junction('node/2', [1, 0]),
        junction('node/3', [2, 0]),
        road('way/1', [[0, 0], [1, 0]], 'node/1', 'node/2'),
        road('way/2', [[1, 0], [2, 0]], 'node/2', 'node/3'),
        restriction('relation/1', **restriction_properties),
    ]


def road_graph_with_implicit_via_node():
    """Build a via-node traversal without separate Point records for endpoints."""
    return [
        road('way/1', [[0, 0], [1, 0]], 'node/1', 'node/2'),
        road('way/2', [[1, 0], [2, 0]], 'node/2', 'node/3'),
        restriction(
            'relation/6',
            restriction='no_left_turn',
            **{'from': 'way/1', 'to': 'way/2', 'viaNodes': ['node/2']},
        ),
    ]


def road_graph_with_via_way():
    """Build a restriction whose traversal passes through one linked road."""
    restriction_properties = {
        'restriction': 'no_left_turn',
        'from': 'way/1',
        'to': 'way/3',
        'viaWays': ['way/2'],
    }
    return [
        junction('node/1', [0, 0]),
        junction('node/2', [1, 0]),
        junction('node/3', [2, 0]),
        junction('node/4', [3, 0]),
        road('way/1', [[0, 0], [1, 0]], 'node/1', 'node/2'),
        road('way/2', [[1, 0], [2, 0]], 'node/2', 'node/3'),
        road('way/3', [[2, 0], [3, 0]], 'node/3', 'node/4'),
        restriction('relation/2', **restriction_properties),
    ]


def road_graph_with_disconnected_via_way():
    """Build valid references connected only through unreferenced road entities."""
    return [
        junction('node/1', [0, 0]),
        junction('node/2', [0.001, 0]),
        junction('node/3', [0.001001, 0]),
        junction('node/4', [0.002, 0]),
        junction('node/5', [0.002001, 0]),
        junction('node/6', [0.003, 0]),
        road('way/1', [[0, 0], [0.001, 0]], 'node/1', 'node/2'),
        road('way/2', [[0.001001, 0], [0.002, 0]], 'node/3', 'node/4'),
        road('way/3', [[0.002001, 0], [0.003, 0]], 'node/5', 'node/6'),
        road('way/4', [[0.001, 0], [0.001001, 0]], 'node/2', 'node/3'),
        road('way/5', [[0.002, 0], [0.002001, 0]], 'node/4', 'node/5'),
        restriction(
            'relation/3',
            restriction='no_left_turn',
            **{'from': 'way/1', 'to': 'way/3', 'viaWays': ['way/2']},
        ),
    ]


def road_graph_with_two_via_ways():
    """Build an ordered four-road traversal with one-way geometry."""
    features = [
        junction(f'node/{node_number}', [node_number - 1, 0])
        for node_number in range(1, 6)
    ]
    features.extend([
        road(f'way/{way_number}', [[way_number - 1, 0], [way_number, 0]],
             f'node/{way_number}', f'node/{way_number + 1}')
        for way_number in range(1, 5)
    ])
    for feature_record in features:
        if feature_record['properties']['kind'] != 'junction':
            feature_record['properties']['oneway'] = 'yes'
    features.append(restriction(
        'relation/4',
        restriction='no_left_turn',
        **{'from': 'way/1', 'to': 'way/4', 'viaWays': ['way/2', 'way/3']},
    ))
    return features


def road_graph_with_split_via_way():
    """Build a split via road joining interior vertices of its from/to roads."""
    features = [
        junction('node/1', [0, 0]),
        junction('node/2', [2, 0]),
        junction('node/3', [1, 0]),
        junction('node/4', [4, 0]),
        junction('node/6', [3, 0]),
        road('way/1', [[0, 0], [1, 0], [2, 0]], 'node/1', 'node/2'),
        road('way/3', [[2, 0], [3, 0], [4, 0]], 'node/2', 'node/4'),
        restriction(
            'relation/2',
            restriction='no_left_turn',
            **{'from': 'way/1', 'to': 'way/3', 'viaWays': ['way/2']},
        ),
    ]
    first_part = road('way/2', [[1, 0], [1.5, 0]], 'node/3', 'node/5')
    first_part['properties']['entityPart'] = 0
    first_part['properties'].pop('endNode')
    second_part = road('way/2', [[1.5, 0], [3, 0]], 'node/5', 'node/6')
    second_part['properties']['entityPart'] = 1
    second_part['properties'].pop('startNode')
    features.extend([first_part, second_part])
    return features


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

    def test_administrative_label_point_stays_inside_its_municipality(self):
        country = feature('country-1', 'country', 'Polygon', [rectangle(0, 0, 4, 4)])
        municipality = feature(
            'municipality-1', 'municipality', 'Polygon', [rectangle(1, 1, 3, 3)],
            labelPoint=[2, 2],
        )
        self.assertEqual(validate_file('administrative.geojson', collection([country, municipality])), [])

        municipality['properties']['labelPoint'] = [3.5, 2]
        violations = validate_file('administrative.geojson', collection([country, municipality]))
        violation_codes = {violation['code'] for violation in violations}

        self.assertEqual(violation_codes, {'label_outside_municipality'})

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

    def test_surface_allows_overlapping_sea_and_inland_water_areas(self):
        features = [
            feature('sea-1', 'sea', 'Polygon', [rectangle(0, 0, 3, 4)]),
            feature('lake-1', 'lake', 'Polygon', [rectangle(2, 0, 4, 4)]),
        ]

        violations = validate_file(
            'surface.geojson',
            collection(features, coverageExtent=[0, 0, 4, 4]),
        )

        self.assertEqual(violations, [])

    def test_surface_reports_area_overlap_and_geometry_outside_extent(self):
        features = [
            feature('land-1', 'land', 'Polygon', [rectangle(0, 0, 2, 3)]),
            feature('land-2', 'land', 'Polygon', [rectangle(0.5, 0, 1.5, 3)]),
            feature('lake-1', 'lake', 'Polygon', [rectangle(1.5, 0, 3.5, 3)]),
            feature('unknown-1', 'unknown', 'Polygon', [rectangle(3, 0, 4, 3)]),
            feature('water-line-1', 'water-line', 'LineString', [[9, 1], [11, 1]]),
        ]

        violations = validate_file(
            'surface.geojson',
            collection(features, coverageExtent=[0, 0, 4, 3]),
        )
        violation_codes = {violation['code'] for violation in violations}
        surface_overlap_count = sum(
            violation['code'] == 'surface_overlap' for violation in violations
        )

        self.assertEqual(violation_codes, {'surface_overlap', 'outside_coverage'})
        self.assertEqual(surface_overlap_count, 3)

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

    def test_surface_checks_local_river_targets_and_waterbody_icon_points(self):
        features = [
            feature('land-1', 'land', 'Polygon', [rectangle(0, 0, 2, 4)]),
            feature(
                'lake-1', 'lake', 'Polygon', [rectangle(2, 0, 4, 4)],
                riverEntityId='river-1',
                iconPoint=[3, 2],
                labelPoint=[3, 3],
            ),
            feature('river-1', 'river', 'LineString', [[2.5, 1], [3.5, 1]]),
        ]
        collection_data = collection(features, coverageExtent=[0, 0, 4, 4])

        self.assertEqual(validate_file('surface.geojson', collection_data), [])

        features[1]['properties']['riverEntityId'] = 'land-1'
        features[1]['properties']['iconPoint'] = [5, 2]
        features[1]['properties']['labelPoint'] = [5, 3]
        violations = validate_file('surface.geojson', collection_data)
        violation_codes = {violation['code'] for violation in violations}

        self.assertEqual(
            violation_codes,
            {'invalid_river_line', 'icon_outside_surface', 'label_outside_surface'},
        )

    def test_green_area_shades_allow_shared_edges_and_protected_overlap(self):
        features = [
            feature('green-1', 'park', 'Polygon', [rectangle(0, 0, 2, 2)]),
            feature('protected-1', 'protected-area', 'Polygon', [rectangle(1, 0, 3, 2)]),
            feature(
                'shade-1', 'shade', 'MultiPolygon', [[rectangle(1, 0, 2, 1)]],
                greenAreaEntityId='green-1',
            ),
        ]

        violations = validate_file('green-areas.geojson', collection(features))

        self.assertEqual(violations, [])

    def test_green_shade_allows_a_protected_area_owner(self):
        features = [
            feature(
                'protected-1', 'protected-area', 'Polygon', [rectangle(0, 0, 3, 3)],
                osmTag='leisure=nature_reserve',
            ),
            feature(
                'shade-1', 'shade', 'MultiPolygon', [[rectangle(1, 1, 1.5, 2)]],
                entityPart=0,
                greenAreaEntityId='protected-1',
            ),
            feature(
                'shade-1', 'shade', 'MultiPolygon', [[rectangle(1.5, 1, 2, 2)]],
                entityPart=1,
                greenAreaEntityId='protected-1',
            ),
        ]

        violations = validate_file('green-areas.geojson', collection(features))

        self.assertEqual(violations, [])

    def test_green_area_icon_position_stays_on_its_own_geometry(self):
        green_area_parts = [
            feature(
                'green-1', 'park', 'Polygon', [rectangle(0, 0, 1, 2)],
                entityPart=0,
                poiKind='archaeological_site',
                iconPoint=[1.5, 1],
            ),
            feature(
                'green-1', 'park', 'Polygon', [rectangle(1, 0, 2, 2)],
                entityPart=1,
            ),
        ]

        self.assertEqual(validate_file('green-areas.geojson', collection(green_area_parts)), [])

        green_area_parts[0]['properties']['iconPoint'] = [3, 1]
        violations = validate_file('green-areas.geojson', collection(green_area_parts))
        violation_codes = {violation['code'] for violation in violations}

        self.assertEqual(violation_codes, {'icon_outside_green_area'})

    def test_green_area_label_line_stays_inside_its_own_geometry(self):
        green_area = feature(
            'green-1',
            'park',
            'Polygon',
            [rectangle(0, 0, 2, 2)],
            labelLine=[[0.5, 1], [1.5, 1]],
        )

        self.assertEqual(validate_file('green-areas.geojson', collection([green_area])), [])

        green_area['properties']['labelLine'] = [[0.5, 1], [3, 1]]
        violations = validate_file('green-areas.geojson', collection([green_area]))
        violation_codes = {violation['code'] for violation in violations}

        self.assertEqual(violation_codes, {'label_line_outside_green_area'})

    def test_green_areas_allow_at_most_one_shade_per_owner(self):
        features = [
            feature('green-1', 'park', 'Polygon', [rectangle(0, 0, 3, 3)]),
            feature(
                'shade-1', 'shade', 'MultiPolygon', [[rectangle(0, 0, 1, 1)]],
                greenAreaEntityId='green-1',
            ),
            feature(
                'shade-2', 'shade', 'MultiPolygon', [[rectangle(2, 2, 3, 3)]],
                greenAreaEntityId='green-1',
            ),
        ]

        violations = validate_file('green-areas.geojson', collection(features))
        violation_codes = {violation['code'] for violation in violations}

        self.assertEqual(violation_codes, {'duplicate_shade_owner'})

    def test_green_area_reports_unresolved_owner_and_shade_outside_owner(self):
        features = [
            feature('green-1', 'park', 'Polygon', [rectangle(0, 0, 1, 1)]),
            feature(
                'shade-1', 'shade', 'MultiPolygon', [[rectangle(0, 0, 2, 1)]],
                greenAreaEntityId='green-1',
            ),
            feature(
                'shade-2', 'shade', 'MultiPolygon', [[rectangle(0, 0, 1, 1)]],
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
            feature('settlement-1', 'settlement', 'Point', [1.5, 1]),
            feature('settlement-2', 'settlement', 'Point', [4, 4]),
            feature(
                'area-1', 'settlement-area', 'Polygon', [rectangle(0, 0, 1, 2)],
                entityPart=0,
                settlementEntityId='settlement-1',
            ),
            feature(
                'area-1', 'settlement-area', 'Polygon', [rectangle(1, 0, 2, 2)],
                entityPart=1,
                settlementEntityId='settlement-1',
            ),
        ]

        violations = validate_file('settlements.geojson', collection(features))

        self.assertEqual(violations, [])

    def test_settlements_allow_area_only_records_without_unknown_facts(self):
        settlement = feature(
            'settlement-area-only',
            'settlement',
            'Polygon',
            [rectangle(0, 0, 2, 2)],
            name='Area-only village',
            place='village',
        )

        violations = validate_file('settlements.geojson', collection([settlement]))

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

    def test_building_positions_use_the_union_of_split_footprints(self):
        features = [
            feature(
                'building-1', 'building', 'Polygon', [rectangle(0, 0, 1, 2)],
                entityPart=0,
                labelPoint=[1.5, 1],
            ),
            feature(
                'building-1', 'building', 'Polygon', [rectangle(1, 0, 2, 2)],
                entityPart=1,
            ),
            feature(
                'entrance-1', 'entrance', 'Point', [2, 1],
                buildingEntityId='building-1',
            ),
        ]

        self.assertEqual(validate_file('buildings.geojson', collection(features)), [])

    def test_address_points_validate_optional_building_links(self):
        features = [
            feature(
                'building-1', 'building', 'Polygon', [rectangle(0, 0, 1, 1)],
                entityPart=0,
            ),
            feature(
                'building-1', 'building', 'Polygon', [rectangle(1, 0, 2, 1)],
                entityPart=1,
            ),
            feature(
                'linked-address', 'address', 'Point', [1.5, 0.5],
                buildingEntityId='building-1',
            ),
            feature('unlinked-address', 'address', 'Point', [5, 5]),
            feature(
                'outside-address', 'address', 'Point', [3, 3],
                buildingEntityId='building-1',
            ),
            feature(
                'wrong-owner-address', 'address', 'Point', [5, 5],
                buildingEntityId='place-1',
            ),
            feature('place-1', 'place', 'Point', [5, 5]),
            feature(
                'polygon-address', 'address', 'Polygon', [rectangle(0, 0, 1, 1)],
            ),
        ]

        violations = validate_file('buildings.geojson', collection(features))

        self.assertEqual(
            {violation['code'] for violation in violations},
            {
                'address_link_not_building',
                'address_outside_building',
                'unexpected_geometry_type',
            },
        )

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
            junction('junction-1', [0, 0]),
            junction('junction-2', [2, 0]),
            {
                'type': 'Feature',
                'geometry': None,
                'properties': {'entityId': 'street-1', 'kind': 'street', 'name': 'Fixture street'},
            },
            restriction(
                'restriction-1',
                restriction='no_left_turn',
                **{'from': 'road-1', 'to': 'road-1', 'viaNodes': ['junction-1']},
            ),
            feature(
                'road-1', 'residential', 'LineString', [[0, 0], [1, 0], [2, 0]],
                startNode='junction-1', endNode='junction-2',
            ),
        ]

        violations = validate_file('roads.geojson', collection(features))

        self.assertEqual(violations, [])

    def test_roads_allow_implicit_endpoints_and_report_misplaced_junction_metadata(self):
        features = [
            junction('junction-1', [0, 1]),
            feature(
                'road-1', 'residential', 'LineString', [[0, 0], [2, 0]],
                startNode='junction-1', endNode='missing-junction',
            ),
        ]

        violations = validate_file('roads.geojson', collection(features))
        violation_codes = {violation['code'] for violation in violations}

        self.assertEqual(
            violation_codes,
            {'junction_endpoint_mismatch'},
        )

    def test_roads_accept_connected_implicit_ground_endpoints_as_via_nodes(self):
        violations = validate_file(
            'roads.geojson',
            collection(road_graph_with_implicit_via_node()),
        )

        self.assertEqual(violations, [])

    def test_roads_accept_an_explicit_point_at_unidentified_shared_endpoints(self):
        features = [
            feature('way/1', 'residential', 'LineString', [[0, 0], [1, 0]]),
            feature('way/2', 'residential', 'LineString', [[1, 0], [2, 0]]),
            junction('node/2', [1, 0]),
            restriction(
                'relation/9',
                restriction='no_left_turn',
                **{'from': 'way/1', 'to': 'way/2', 'viaNodes': ['node/2']},
            ),
        ]

        self.assertEqual(validate_file('roads.geojson', collection(features)), [])

    def test_roads_reject_a_via_point_that_is_not_a_graph_vertex(self):
        features = road_graph_with_implicit_via_node()
        restriction_feature = next(
            item for item in features if item['properties']['kind'] == 'restriction'
        )
        restriction_feature['properties']['viaNodes'] = ['node/404']
        features.append(junction('node/404', [4, 0]))

        violations = validate_file('roads.geojson', collection(features))
        restriction_codes = {
            violation['code']
            for violation in violations
            if violation['entityId'] == 'relation/6'
        }

        self.assertIn('unresolved_junction', restriction_codes)

    def test_roads_reject_a_graph_node_id_used_at_different_positions(self):
        features = [
            road('way/1', [[0, 0], [1, 0]], 'node/1', 'node/2'),
            road('way/2', [[1.001, 0], [2, 0]], 'node/2', 'node/3'),
            restriction(
                'relation/7',
                restriction='no_left_turn',
                **{'from': 'way/1', 'to': 'way/2', 'viaNodes': ['node/2']},
            ),
        ]

        violations = validate_file('roads.geojson', collection(features))
        violation_codes = {violation['code'] for violation in violations}

        self.assertIn('road_node_position_mismatch', violation_codes)
        self.assertIn('restriction_via_node_disconnected', violation_codes)

    def test_roads_accept_a_restriction_through_its_via_junction(self):
        violations = validate_file('roads.geojson', collection(road_graph_with_via_node()))

        self.assertEqual(violations, [])

    def test_roads_reject_a_restriction_when_its_via_junction_disconnects(self):
        features = road_graph_with_via_node()
        to_road = next(item for item in features if item['properties']['entityId'] == 'way/2')
        to_road['properties']['startNode'] = 'node/3'

        violations = validate_file('roads.geojson', collection(features))
        violation_codes = {violation['code'] for violation in violations}

        self.assertIn('restriction_via_node_disconnected', violation_codes)

    def test_roads_accept_and_validate_a_restriction_through_via_ways(self):
        features = road_graph_with_via_way()

        self.assertEqual(validate_file('roads.geojson', collection(features)), [])

        restriction_feature = next(item for item in features if item['properties']['kind'] == 'restriction')
        restriction_feature['properties']['viaNodes'] = ['node/3']
        self.assertEqual(validate_file('roads.geojson', collection(features)), [])

        restriction_feature['properties'].pop('viaNodes')
        restriction_feature['properties']['viaWays'] = ['way/404']

        violations = validate_file('roads.geojson', collection(features))
        violation_codes = {violation['code'] for violation in violations}

        self.assertIn('unresolved_road', violation_codes)

    def test_roads_accept_a_restriction_through_split_via_way_parts(self):
        features = road_graph_with_split_via_way()

        self.assertEqual(validate_file('roads.geojson', collection(features)), [])

    def test_roads_reject_a_restriction_with_a_disconnected_via_way(self):
        features = road_graph_with_disconnected_via_way()

        violations = validate_file('roads.geojson', collection(features))
        violation_codes = {violation['code'] for violation in violations}

        self.assertIn('restriction_via_way_disconnected', violation_codes)

    def test_roads_do_not_connect_unidentified_endpoints_across_entities(self):
        features = [
            feature('way/1', 'residential', 'LineString', [[0, 0], [1, 0]]),
            feature('way/2', 'residential', 'LineString', [[1, 0], [2, 0]]),
            feature('way/3', 'residential', 'LineString', [[2, 0], [3, 0]]),
            restriction(
                'relation/8',
                restriction='no_left_turn',
                **{'from': 'way/1', 'to': 'way/3', 'viaWays': ['way/2']},
            ),
        ]

        violations = validate_file('roads.geojson', collection(features))
        violation_codes = {violation['code'] for violation in violations}

        self.assertIn('restriction_via_way_disconnected', violation_codes)

    def test_roads_require_via_ways_in_their_order(self):
        features = road_graph_with_two_via_ways()

        self.assertEqual(validate_file('roads.geojson', collection(features)), [])

        restriction_feature = next(
            item for item in features if item['properties']['kind'] == 'restriction'
        )
        restriction_feature['properties']['viaWays'].reverse()
        violations = validate_file('roads.geojson', collection(features))
        violation_codes = {violation['code'] for violation in violations}

        self.assertIn('restriction_via_way_disconnected', violation_codes)

    def test_roads_reject_a_via_way_path_against_oneway_direction(self):
        features = road_graph_with_via_way()
        via_road = next(
            item for item in features if item['properties']['entityId'] == 'way/2'
        )
        via_road['properties']['oneway'] = '-1'

        violations = validate_file('roads.geojson', collection(features))
        violation_codes = {violation['code'] for violation in violations}

        self.assertIn('restriction_via_way_disconnected', violation_codes)

    def test_roads_reject_a_via_node_path_against_oneway_direction(self):
        features = road_graph_with_via_node()
        to_road = next(
            item for item in features if item['properties']['entityId'] == 'way/2'
        )
        to_road['properties']['oneway'] = '-1'

        violations = validate_file('roads.geojson', collection(features))
        violation_codes = {violation['code'] for violation in violations}

        self.assertIn('restriction_via_node_disconnected', violation_codes)

    def test_roads_reject_a_restriction_path_across_different_levels(self):
        features = [
            junction('node/1', [0, 0]),
            junction('node/2', [2, 0]),
            junction('node/3', [1, -1]),
            junction('node/4', [1, 1]),
            junction('node/5', [2, 1]),
            feature(
                'way/1', 'residential', 'LineString', [[0, 0], [1, 0], [2, 0]],
                layer='0', startNode='node/1', endNode='node/2',
            ),
            feature(
                'way/2', 'residential', 'LineString', [[1, -1], [1, 0], [1, 1]],
                layer='1', startNode='node/3', endNode='node/4',
            ),
            feature(
                'way/3', 'residential', 'LineString', [[1, 1], [2, 1]],
                layer='0', startNode='node/4', endNode='node/5',
            ),
            restriction(
                'relation/5',
                restriction='no_left_turn',
                **{'from': 'way/1', 'to': 'way/3', 'viaWays': ['way/2']},
            ),
        ]

        violations = validate_file('roads.geojson', collection(features))
        violation_codes = {violation['code'] for violation in violations}

        self.assertIn('restriction_via_way_disconnected', violation_codes)

    def test_roads_respect_the_order_of_multiple_via_nodes(self):
        features = road_graph_with_via_node()
        restriction_feature = next(item for item in features if item['properties']['kind'] == 'restriction')
        restriction_feature['properties']['viaNodes'] = ['node/1', 'node/3']

        self.assertEqual(validate_file('roads.geojson', collection(features)), [])

        restriction_feature['properties']['viaNodes'].reverse()
        violations = validate_file('roads.geojson', collection(features))
        violation_codes = {violation['code'] for violation in violations}

        self.assertIn('restriction_via_node_disconnected', violation_codes)

    def test_roads_allow_a_bridge_span_to_meet_a_ground_junction(self):
        features = road_graph_with_via_node()
        first_road = next(item for item in features if item['properties']['entityId'] == 'way/1')
        first_road['geometry']['coordinates'] = [[0, 0], [0.5, 0], [1, 0]]
        first_road['properties']['layer'] = '1'
        first_road['properties']['oneway'] = 'yes'

        self.assertEqual(validate_file('roads.geojson', collection(features)), [])

    def test_bridge_decks_may_overlap_without_a_cross_deck_rule(self):
        features = [
            feature('bridge-1', 'bridge', 'Polygon', [rectangle(0, 0, 2, 2)]),
            feature('bridge-2', 'bridge', 'Polygon', [rectangle(1, 0, 3, 2)]),
        ]

        self.assertEqual(validate_file('bridges.geojson', collection(features)), [])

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

    def test_relief_summit_icon_position_stays_on_its_own_geometry(self):
        summit = feature('summit-1', 'summit', 'Point', [1, 1], iconPoint=[1, 1])

        self.assertEqual(validate_file('relief.geojson', collection([summit])), [])

        summit['properties']['iconPoint'] = [2, 2]
        violations = validate_file('relief.geojson', collection([summit]))
        violation_codes = {violation['code'] for violation in violations}

        self.assertEqual(violation_codes, {'icon_outside_summit'})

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

    def test_batch_cli_returns_file_scoped_findings_for_multiple_documents(self):
        green_area = feature(
            'park-1',
            'park',
            'Polygon',
            [rectangle(19.24, 42.42, 19.26, 42.44)],
            poiKind='archaeological_site',
            iconPoint=[19.27, 42.43],
        )
        surface = feature('land-1', 'land', 'Polygon', [rectangle(19.25, 42.43, 19.26, 42.45)])
        batch = {
            'green-areas.geojson': collection([green_area]),
            'surface.geojson': collection([surface], coverageExtent=[19.25, 42.43, 19.27, 42.45]),
        }
        validator_path = TOOLS_DIRECTORY / 'canonical_geometry.py'

        result = subprocess.run(
            [sys.executable, str(validator_path), '--batch'],
            input=json.dumps(batch),
            capture_output=True,
            check=False,
            text=True,
        )

        self.assertEqual(result.returncode, 0, result.stderr)
        response = json.loads(result.stdout)
        self.assertEqual(
            {violation['file'] for violation in response['violations']},
            {'green-areas.geojson', 'surface.geojson'},
        )
        self.assertEqual(
            {violation['code'] for violation in response['violations']},
            {'icon_outside_green_area', 'uncovered_coverage'},
        )


if __name__ == '__main__':
    unittest.main()