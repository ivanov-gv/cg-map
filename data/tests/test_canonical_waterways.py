"""Focused ownership tests for canonical river, stream, and canal bodies."""

import unittest

from data.tools.osm_extract.canonical_waterways import normalize_waterways


def line(entity_id, coordinates, name='River', kind='river'):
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
            'kind': kind,
            'name': name,
        },
    }


def multi_line(entity_id, coordinates, name='River', kind='river'):
    """Make one raw-shaped clipped canonical waterway line feature."""
    feature = line(entity_id, coordinates, name, kind)
    feature['geometry']['type'] = 'MultiLineString'
    return feature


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

    def test_relation_name_is_kept_when_members_are_unnamed(self):
        """A waterway relation owns its own name rather than a member fallback."""
        features, _ = normalize_waterways([
            line('way/10', [[0, 0], [1, 0]], None),
        ], [{
            'identity': {
                'entityId': 'relation/20',
                'entityVersion': 1,
                'sourceMemberships': [],
            },
            'tags': {
                'type': 'waterway',
                'name': 'Relation River',
                'name:en': 'River Relation',
                'wikidata': 'Q123',
            },
            'wayIds': [10],
        }])

        self.assertEqual(
            features[0]['properties']['name'],
            'Relation River',
        )
        self.assertEqual(features[0]['properties']['name:en'], 'River Relation')
        self.assertEqual(features[0]['properties']['wikidata'], 'Q123')

    def test_relation_member_name_conflict_is_reported(self):
        """A member name that differs from its relation fact remains visible."""
        features, report = normalize_waterways([
            line('way/10', [[0, 0], [1, 0]], 'Member River'),
        ], [{
            'identity': {
                'entityId': 'relation/20',
                'entityVersion': 1,
                'sourceMemberships': [],
            },
            'tags': {'type': 'waterway', 'name': 'Relation River'},
            'wayIds': [10],
        }])

        self.assertEqual(features[0]['properties']['name'], 'Relation River')
        self.assertEqual(
            report['relationNameConflicts'],
            [{
                'relationEntityId': 'relation/20',
                'memberEntityId': 'way/10',
                'relationName': 'Relation River',
                'memberName': 'Member River',
            }],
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

    def test_unnamed_connected_lines_remain_separate_owners(self):
        """Unnamed waterway lines cannot share an owner through null names."""
        features, _ = normalize_waterways([
            line('way/10', [[0, 0], [1, 0]], None),
            line('way/11', [[1, 0], [2, 0]], None),
        ], [])

        owner_ids = {
            feature['properties']['entityId'] for feature in features
            if feature['geometry']['type'] == 'LineString'
        }
        self.assertEqual(len(owner_ids), 2)

    def test_same_name_lines_with_different_kinds_remain_separate(self):
        """Waterway kind is part of local ownership and remains on each part."""
        features, _ = normalize_waterways([
            line('way/10', [[0, 0], [1, 0]], 'Shared name', 'river'),
            line('way/11', [[1, 0], [2, 0]], 'Shared name', 'stream'),
        ], [])

        lines = {
            feature['properties']['kind']: feature['properties']['entityId']
            for feature in features
            if feature['geometry']['type'] == 'LineString'
        }
        self.assertEqual(set(lines), {'river', 'stream'})
        self.assertNotEqual(lines['river'], lines['stream'])

    def test_multiline_parts_join_and_link_areas_by_full_geometry(self):
        """Clipped multiline components retain one owner and cross river areas."""
        area = river_area(
            'way/30',
            [[10.5, -1], [11.5, -1], [11.5, 1], [10.5, 1], [10.5, -1]],
        )
        features, _ = normalize_waterways([
            multi_line(
                'way/10',
                [[[0, 0], [1, 0]], [[10, 0], [11, 0]]],
            ),
            line('way/11', [[11, 0], [12, 0]]),
            area,
        ], [])

        multiline = next(
            feature for feature in features
            if feature['geometry']['type'] == 'MultiLineString'
        )
        linked_area = next(
            feature for feature in features
            if feature['properties']['entityId'] == 'way/30'
        )
        self.assertEqual(
            linked_area['properties']['riverEntityId'],
            multiline['properties']['entityId'],
        )

    def test_river_area_links_to_the_owner_with_longest_crossing(self):
        """A riverbank points to the one owner whose line crosses it longest."""
        area = river_area('way/30', [[0.5, -1], [1.5, -1], [1.5, 1], [0.5, 1], [0.5, -1]])
        features, report = normalize_waterways([
            line('way/10', [[0, 0], [2, 0]], 'First'),
            line('way/11', [[1, 0], [1.1, 0]], 'Second'),
            area,
        ], [])
        linked_area = next(feature for feature in features if feature['properties']['entityId'] == 'way/30')
        longest_line = next(
            feature for feature in features
            if feature['geometry']['coordinates'] == [[0, 0], [2, 0]]
        )
        self.assertEqual(
            linked_area['properties']['riverEntityId'],
            longest_line['properties']['entityId'],
        )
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
