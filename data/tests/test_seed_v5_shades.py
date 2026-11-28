"""Geometry rules for the one-time version-5 shade seed."""
import importlib.util
import json
import sys
import unittest
from pathlib import Path

from shapely.geometry import Polygon, shape
from shapely.prepared import prep

TESTS_PATH = Path(__file__).resolve().parent
TOOLS_PATH = TESTS_PATH.parent / 'tools'
FIXTURES_PATH = TESTS_PATH / 'fixtures' / 'seed-v5'
if str(TOOLS_PATH) not in sys.path:
    sys.path.insert(0, str(TOOLS_PATH))

SHADES_SPEC = importlib.util.spec_from_file_location(
    'seed_v5_shades', TOOLS_PATH / 'seed-v5' / 'shades.py'
)
shades = importlib.util.module_from_spec(SHADES_SPEC)
SHADES_SPEC.loader.exec_module(shades)


def read_fixture(filename):
    """Load one small source fixture without changing it."""
    with open(FIXTURES_PATH / filename, encoding='utf8') as source:
        return json.load(source)


def coordinate_pairs(geometry):
    """Yield every published longitude and latitude pair from a GeoJSON geometry."""
    polygons = [geometry['coordinates']] if geometry['type'] == 'Polygon' else geometry['coordinates']
    for polygon in polygons:
        for ring in polygon:
            for longitude, latitude in ring:
                yield longitude, latitude


class SeedV5ShadeGeometryTests(unittest.TestCase):
    def setUp(self):
        self.land = read_fixture('land.geojson')
        self.slopes = read_fixture('slopes.geojson')
        self.green_kinds = read_fixture('provenance.json')['relief']['buildParameters']['greenKinds']
        self.result = shades.seed_shades(self.land, self.slopes, self.green_kinds)

    def test_every_shade_is_a_six_decimal_multipolygon_inside_its_green_area(self):
        areas = {
            feature['properties']['entityId']: shape(feature['geometry'])
            for feature in self.land['features']
        }
        for feature in self.result['features']:
            shade = shape(feature['geometry'])
            self.assertEqual(shade.geom_type, 'MultiPolygon')
            self.assertFalse(shade.is_empty)
            green_area = areas[feature['properties']['greenAreaEntityId']]
            self.assertTrue(green_area.covers(shade))
            for longitude, latitude in coordinate_pairs(feature['geometry']):
                self.assertEqual(round(longitude, 6), longitude)
                self.assertEqual(round(latitude, 6), latitude)

    def test_six_decimal_rounding_keeps_a_diagonal_shade_inside(self):
        area_geometry = Polygon([(0, 0), (1, 0), (0, 1)])
        area = {
            'entityId': 'way/1',
            'geometry': area_geometry,
            'prepared': prep(area_geometry),
        }
        crossing = area_geometry.intersection(Polygon([
            (0.3, 0.6666665), (0.5, 0.6666665), (0.5, 0.8), (0.3, 0.8),
        ]))
        geometry = shades.published_geometry([crossing], area)

        shade = shape(geometry)
        self.assertEqual(shade.geom_type, 'MultiPolygon')
        self.assertLessEqual(
            shade.difference(area_geometry).area, shades.CONTAINMENT_AREA_TOLERANCE
        )
        for longitude, latitude in coordinate_pairs(geometry):
            self.assertEqual(round(longitude, 6), longitude)
            self.assertEqual(round(latitude, 6), latitude)


if __name__ == '__main__':
    unittest.main()
