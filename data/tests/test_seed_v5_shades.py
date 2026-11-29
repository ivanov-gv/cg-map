"""Geometry rules for the one-time version-5 shade seed."""
import importlib.util
import json
import subprocess
import sys
import unittest
from pathlib import Path

from shapely.geometry import shape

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

    def test_diagonal_outline_is_reused_and_crossing_vertices_stay_on_the_grid(self):
        land = read_fixture('diagonal-land.geojson')
        slopes = read_fixture('diagonal-slopes.geojson')
        result = shades.seed_shades(land, slopes, self.green_kinds)
        areas = {
            feature['properties']['entityId']: shape(feature['geometry'])
            for feature in land['features']
        }
        features = {
            feature['properties']['greenAreaEntityId']: feature
            for feature in result['features']
        }
        self.assertEqual(set(features), {'way/100', 'way/101'})

        reused = shape(features['way/100']['geometry'])
        reused_area = areas['way/100']
        self.assertTrue(reused.equals(reused_area))
        outline_vertices = set(reused_area.exterior.coords)
        published_vertices = {
            point
            for polygon in reused.geoms
            for point in polygon.exterior.coords
        }
        self.assertTrue(outline_vertices.issubset(published_vertices))
        reused_metrics = result['report']['geometryPrecision']['byShade'][
            features['way/100']['properties']['entityId']
        ]
        self.assertEqual(reused_metrics['areaDifferenceSquareMetres'], 0)
        self.assertEqual(reused_metrics['greenOutlineBoundaryShare'], 1)

        crossing = shape(features['way/101']['geometry'])
        self.assertTrue(areas['way/101'].covers(crossing))
        for longitude, latitude in coordinate_pairs(features['way/101']['geometry']):
            self.assertEqual(round(longitude, 6), longitude)
            self.assertEqual(round(latitude, 6), latitude)

    def test_escaping_crossing_vertex_is_snapped_inside(self):
        land = {
            'features': [{
                'properties': {'entityId': 'way/900', 'kind': 'park'},
                'geometry': {'type': 'Polygon', 'coordinates': [[
                    [19.0, 42.0], [19.01, 42.0], [19.01, 42.01], [19.0, 42.01], [19.0, 42.0],
                ]]},
            }]
        }
        area = shades.green_areas(land, self.green_kinds)[0]
        escaped = shape({
            'type': 'Polygon', 'coordinates': [[
                [19.005, 42.005], [19.010001, 42.005],
                [19.010001, 42.008], [19.005, 42.008], [19.005, 42.005],
            ]]
        })
        snapped = shades.snap_escaping_vertices(escaped, area)

        self.assertTrue(area['geometry'].covers(snapped))
        self.assertIn((19.01, 42.005), list(snapped.exterior.coords))

    def test_python_helper_refuses_an_output_inside_data_sources(self):
        output = shades.SOURCES_DIRECTORY / 'should-not-be-written.json'
        self.addCleanup(lambda: output.unlink(missing_ok=True))
        payload = {
            'land': self.land,
            'slopes': self.slopes,
            'greenKinds': self.green_kinds,
        }
        completed = subprocess.run(
            [sys.executable, shades.__file__, '--output', str(output)],
            input=json.dumps(payload), capture_output=True, text=True, check=False,
        )

        self.assertNotEqual(completed.returncode, 0)
        self.assertIn('--output must never write into', completed.stderr)
        self.assertFalse(output.exists())


if __name__ == '__main__':
    unittest.main()
