"""Tests for the reviewed still-water label-point seed generator."""

import unittest
from importlib.util import module_from_spec
from importlib.util import spec_from_file_location
from pathlib import Path


generator_path = (
    Path(__file__).resolve().parents[1]
    / 'tools/seed-surface-label-points.py'
)
generator_specification = spec_from_file_location(
    'seed_surface_label_points',
    generator_path,
)
generator_module = module_from_spec(generator_specification)
generator_specification.loader.exec_module(generator_module)
create_surface_label_point_seed = generator_module.create_surface_label_point_seed


def water_feature(entity_id, name, coordinates):
    """Make one named lake owner part for seed-generation tests."""
    return {
        'type': 'Feature',
        'geometry': {'type': 'Polygon', 'coordinates': [coordinates]},
        'properties': {
            'entityId': entity_id,
            'kind': 'lake',
            'name': name,
        },
    }


class SeedSurfaceLabelPointsTest(unittest.TestCase):
    """Require reviewed placements to use one owner's largest polygon part."""

    def test_uses_the_largest_named_owner_part_and_sorts_owners(self):
        """A multipart owner receives one point from its largest polygon."""
        collection = {
            'type': 'FeatureCollection',
            'features': [
                water_feature(
                    'way/20',
                    'Smaller owner',
                    [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]],
                ),
                water_feature(
                    'way/10',
                    'Multipart owner',
                    [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]],
                ),
                water_feature(
                    'way/10',
                    'Multipart owner',
                    [[10, 0], [14, 0], [14, 4], [10, 4], [10, 0]],
                ),
                water_feature(
                    'way/30',
                    '',
                    [[20, 0], [21, 0], [21, 1], [20, 1], [20, 0]],
                ),
            ],
        }
        seed = create_surface_label_point_seed(collection, 'a' * 64)
        self.assertEqual(
            seed['ownerPlacements'],
            [
                {'entityId': 'way/10', 'labelPoint': [12.0, 2.0]},
                {'entityId': 'way/20', 'labelPoint': [0.5, 0.5]},
            ],
        )
