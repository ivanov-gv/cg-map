"""Tests for linking canonical transport parts to stored bridge decks."""

from math import cos
from math import radians
import unittest

from data.tools.osm_extract.canonical_bridges import assign_bridge_links


def feature(entity_id, kind, geometry, bridge=None, bridge_entity_id=None):
    properties = {
        'entityId': entity_id,
        'entityVersion': 1,
        'sourceMemberships': [{
            'sourceEntityId': entity_id,
            'sourceEntityVersion': 1,
        }],
        'kind': kind,
    }
    if bridge is not None:
        properties['bridge'] = bridge
    if bridge_entity_id is not None:
        properties['bridgeEntityId'] = bridge_entity_id
    return {'type': 'Feature', 'geometry': geometry, 'properties': properties}


def line(coordinates):
    return {'type': 'LineString', 'coordinates': coordinates}


def deck(entity_id, west, south, east, north):
    ring = [
        [west, south], [east, south], [east, north], [west, north],
        [west, south],
    ]
    return feature(
        entity_id,
        'bridge',
        {'type': 'Polygon', 'coordinates': [ring]},
        bridge_entity_id=None,
    )


def longitude_offset_degrees(distance_metres, latitude_degrees):
    """Return an approximate WGS84 longitude offset for a short distance."""
    return distance_metres / (111_320 * cos(radians(latitude_degrees)))


class CanonicalBridgesTest(unittest.TestCase):
    """Link only bridge-tagged parts with one unambiguous stored deck."""

    def test_links_relation_members_and_contained_parts_and_reports_uncertain_parts(self):
        road_document = {
            'features': [
                feature('way/10', 'residential', line([[4, 4], [5, 5]]), 'yes'),
                feature('way/11', 'residential', line([[9.02, 9.02], [9.08, 9.08]]), 'yes'),
                feature(
                    'way/30', 'residential', line([[1.05, 1.05], [1.2, 1.05]]),
                    'yes', 'way/2',
                ),
                feature(
                    'way/40', 'residential', line([[3.02, 3.02], [3.08, 3.08]]),
                    'yes',
                ),
                feature(
                    'way/50', 'residential', line([[6, 6], [7, 7]]), 'yes',
                ),
                feature(
                    'way/70', 'residential', line([[1.02, 1.02], [1.08, 1.08]]),
                    'yes',
                ),
                feature(
                    'way/60', 'residential', line([[1.02, 1.02], [1.08, 1.08]]),
                    bridge_entity_id='way/2',
                ),
                feature(
                    'way/61', 'residential', line([[1.02, 1.02], [1.08, 1.08]]),
                    'no', 'way/2',
                ),
                feature(
                    'node/22', 'junction', {'type': 'Point', 'coordinates': [1.05, 1.05]},
                    'yes',
                ),
            ]
        }
        railway_document = {
            'features': [feature(
                'way/20', 'rail', line([[0.9999995, 1.05], [1.05, 1.05]]),
                'viaduct',
            ), feature(
                'node/21', 'station', {'type': 'Point', 'coordinates': [1.05, 1.05]},
                'yes',
            )]
        }
        bridge_document = {
            'features': [
                deck('relation/1', 9, 9, 10, 10),
                deck('way/2', 1, 1, 1.1, 1.1),
                deck('way/3', 4, 4, 5, 5),
                deck('way/4', 3, 3, 3.1, 3.1),
                deck('way/5', 3, 3, 3.1, 3.1),
                deck('way/6', 1.079, 1.079, 1.15, 1.15),
            ]
        }

        report = assign_bridge_links(
            road_document,
            railway_document,
            bridge_document,
            {'relation/1': ['way/10']},
        )

        roads_by_id = {
            item['properties']['entityId']: item['properties']
            for item in road_document['features']
        }
        railways_by_id = {
            item['properties']['entityId']: item['properties']
            for item in railway_document['features']
        }
        self.assertEqual(roads_by_id['way/10']['bridgeEntityId'], 'relation/1')
        self.assertEqual(roads_by_id['way/11']['bridgeEntityId'], 'relation/1')
        self.assertEqual(railways_by_id['way/20']['bridgeEntityId'], 'way/2')
        self.assertEqual(railways_by_id['node/21']['bridgeEntityId'], 'way/2')
        self.assertNotIn('bridgeEntityId', roads_by_id['way/30'])
        self.assertNotIn('bridgeEntityId', roads_by_id['way/40'])
        self.assertNotIn('bridgeEntityId', roads_by_id['way/50'])
        self.assertNotIn('bridgeEntityId', roads_by_id['way/70'])
        self.assertNotIn('bridgeEntityId', roads_by_id['way/60'])
        self.assertNotIn('bridgeEntityId', roads_by_id['way/61'])
        self.assertNotIn('bridgeEntityId', roads_by_id['node/22'])
        self.assertEqual(report, {
            'linkedCount': 4,
            'unlinkedWithoutDeckCount': 1,
            'reportedCases': [
                {
                    'entityId': 'way/30',
                    'reason': 'partially_on_deck',
                    'candidateDeckEntityIds': ['way/2'],
                },
                {
                    'entityId': 'way/40',
                    'reason': 'multiple_candidate_decks',
                    'candidateDeckEntityIds': ['way/4', 'way/5'],
                },
                {
                    'entityId': 'way/70',
                    'reason': 'multiple_candidate_decks',
                    'candidateDeckEntityIds': ['way/2', 'way/6'],
                },
            ],
            'byDeck': {
                'relation/1': {'linkedCount': 2, 'reportedCount': 0},
                'way/2': {'linkedCount': 2, 'reportedCount': 2},
                'way/3': {'linkedCount': 0, 'reportedCount': 0},
                'way/4': {'linkedCount': 0, 'reportedCount': 1},
                'way/5': {'linkedCount': 0, 'reportedCount': 1},
                'way/6': {'linkedCount': 0, 'reportedCount': 1},
            },
        })

    def test_applies_mapping_tolerance_without_changing_ambiguity_reporting(self):
        latitude_degrees = 42.5
        deck_east = 19.01
        road_document = {
            'features': [
                feature(
                    'way/10',
                    'residential',
                    line([
                        [19.005, 42.505],
                        [
                            deck_east + longitude_offset_degrees(2, latitude_degrees),
                            42.505,
                        ],
                    ]),
                    'yes',
                ),
                feature(
                    'way/11',
                    'residential',
                    line([
                        [
                            deck_east - longitude_offset_degrees(1, latitude_degrees),
                            42.505,
                        ],
                        [
                            deck_east + longitude_offset_degrees(6, latitude_degrees),
                            42.505,
                        ],
                    ]),
                    'yes',
                ),
                feature(
                    'way/12',
                    'residential',
                    line([[19.025, 42.505], [19.026, 42.505]]),
                    'yes',
                ),
            ]
        }
        railway_document = {'features': []}
        bridge_document = {
            'features': [
                deck('way/1', 19, 42.5, deck_east, 42.51),
                deck('way/2', 19.02, 42.5, 19.03, 42.51),
                deck('way/3', 19.02, 42.5, 19.03, 42.51),
            ]
        }

        report = assign_bridge_links(
            road_document,
            railway_document,
            bridge_document,
        )

        roads_by_id = {
            item['properties']['entityId']: item['properties']
            for item in road_document['features']
        }
        self.assertEqual(roads_by_id['way/10']['bridgeEntityId'], 'way/1')
        self.assertNotIn('bridgeEntityId', roads_by_id['way/11'])
        self.assertNotIn('bridgeEntityId', roads_by_id['way/12'])
        self.assertEqual(report['reportedCases'], [
            {
                'entityId': 'way/11',
                'reason': 'partially_on_deck',
                'candidateDeckEntityIds': ['way/1'],
            },
            {
                'entityId': 'way/12',
                'reason': 'multiple_candidate_decks',
                'candidateDeckEntityIds': ['way/2', 'way/3'],
            },
        ])


if __name__ == '__main__':
    unittest.main()
