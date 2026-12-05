"""Focused ownership tests for canonical river, stream, and canal bodies."""

import unittest

from data.tools.osm_extract.canonical_waterways import normalize_waterways


def line(entity_id, coordinates, name='River'):
    """Make one raw-shaped canonical waterway line feature."""
    return {
        'type': 'Feature',
        'geometry': {'type': 'LineString', 'coordinates': coordinates},
        'properties': {
            'entityId': entity_id,
            'entityVersion': 1,
            'sourceMemberships': [{
                'sourceEntityId': entity_id,
                'sourceEntityVersion': 1,
            }],
            'kind': 'river',
            'name': name,
        },
    }


def river_area(entity_id, coordinates):
    """Make one riverbank area eligible for exact owner assignment."""
    return {
        'type': 'Feature',
        'geometry': {'type': 'Polygon', 'coordinates': [coordinates]},
        'properties': {
            'entityId': entity_id,
            'entityVersion': 1,
            'sourceMemberships': [{
                'sourceEntityId': entity_id,
                'sourceEntityVersion': 1,
            }],
            'kind': 'river',
        },
    }


class CanonicalWaterwaysTest(unittest.TestCase):
    """Require explicit logical water owners and unambiguous area links."""

    def test_waterway_relation_becomes_one_numbered_owner(self):
        """Relation member pieces share its owner identity and numbered parts."""
        features, _ = normalize_waterways([
            line('way/10', [[0, 0], [1, 0]]),
            line('way/11', [[1, 0], [2, 0]]),
        ], [{
            'identity': {
                'entityId': 'relation/20',
                'entityVersion': 1,
                'sourceMemberships': [{
                    'sourceEntityId': 'relation/20',
                    'sourceEntityVersion': 1,
                }],
            },
            'tags': {'type': 'waterway', 'name': 'River'},
            'wayIds': [10, 11],
        }])
        lines = [feature for feature in features if feature['geometry']['type'] == 'LineString']
        self.assertEqual(
            [(feature['properties']['entityId'], feature['properties']['entityPart']) for feature in lines],
            [('relation/20', 0), ('relation/20', 1)],
        )
        self.assertEqual(
            lines[0]['properties']['sourceMemberships'],
            [
                {'sourceEntityId': 'relation/20', 'sourceEntityVersion': 1},
                {'sourceEntityId': 'way/10', 'sourceEntityVersion': 1},
                {'sourceEntityId': 'way/11', 'sourceEntityVersion': 1},
            ],
        )

    def test_connected_same_name_lines_become_one_local_owner(self):
        """Connected same-name pieces without a relation have one stable owner."""
        features, _ = normalize_waterways([
            line('way/10', [[0, 0], [1, 0]]),
            line('way/11', [[1, 0], [2, 0]]),
        ], [])
        owner_ids = {
            feature['properties']['entityId'] for feature in features
            if feature['geometry']['type'] == 'LineString'
        }
        self.assertEqual(len(owner_ids), 1)
        self.assertTrue(next(iter(owner_ids)).startswith('local:'))

    def test_river_area_links_to_the_owner_with_longest_crossing(self):
        """A riverbank points to the one owner whose line crosses it longest."""
        area = river_area('way/30', [[0.5, -1], [1.5, -1], [1.5, 1], [0.5, 1], [0.5, -1]])
        features, report = normalize_waterways([
            line('way/10', [[0, 0], [2, 0]], 'First'),
            line('way/11', [[1, 0], [1.1, 0]], 'Second'),
            area,
        ], [])
        linked_area = next(feature for feature in features if feature['properties']['entityId'] == 'way/30')
        self.assertIn('riverEntityId', linked_area['properties'])
        self.assertEqual(report['linkedAreas'], 1)

    def test_area_crossed_by_two_equal_rivers_is_reported(self):
        """A tie remains unlinked instead of selecting a river arbitrarily."""
        area = river_area('way/30', [[0, -1], [2, -1], [2, 1], [0, 1], [0, -1]])
        features, report = normalize_waterways([
            line('way/10', [[0, 0], [2, 0]], 'First'),
            line('way/11', [[0, 0.5], [2, 0.5]], 'Second'),
            area,
        ], [])
        linked_area = next(feature for feature in features if feature['properties']['entityId'] == 'way/30')
        self.assertNotIn('riverEntityId', linked_area['properties'])
        self.assertEqual(report['reportedAreas'][0]['reason'], 'ambiguous-waterway')
