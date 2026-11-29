"""Frame topology for the one-time version-5 surface seed."""
import importlib.util
import json
import sys
import unittest
from pathlib import Path

TESTS_PATH = Path(__file__).resolve().parent
TOOLS_PATH = TESTS_PATH.parent / 'tools'
FIXTURES_PATH = TESTS_PATH / 'fixtures' / 'seed-v5'
if str(TOOLS_PATH) not in sys.path:
    sys.path.insert(0, str(TOOLS_PATH))

SURFACE_SPEC = importlib.util.spec_from_file_location(
    'seed_v5_surface', TOOLS_PATH / 'seed-v5' / 'surface.py'
)
surface = importlib.util.module_from_spec(SURFACE_SPEC)
SURFACE_SPEC.loader.exec_module(surface)

LAND_ID = 'relation/2319532'
SEA_ID = 'derived:ocean'
# A reviewed source vertex on the Kotor shoreline, one grid step from a computed
# intersection. Rebuilding the frame left it as a hairpin backtrack in both owners.
HAIRPIN_VERTEX = (18.747985, 42.454921)
SHORELINE_VERTEX = (18.747949, 42.455001)
COMPUTED_VERTEX = (18.74798487906446, 42.454920965772956)


def rings(geometry):
    """Yield every stored ring of one frame owner."""
    polygons = [geometry] if geometry.geom_type == 'Polygon' else list(geometry.geoms)
    for polygon in polygons:
        yield from (polygon.exterior, *polygon.interiors)


def stored_edges(geometry):
    """Return every stored frame edge as an unordered endpoint pair."""
    edges = set()
    for ring in rings(geometry):
        coordinates = list(ring.coords)
        for start, end in zip(coordinates, coordinates[1:]):
            edges.add(tuple(sorted((tuple(start), tuple(end)))))
    return edges


class SeedV5SurfaceFrameTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(FIXTURES_PATH / 'frame-hairpin.geojson', encoding='utf8') as source:
            cls.sources = json.load(source)['features']
        cls.rebuilt = surface.reconcile_frame(cls.sources, SEA_ID)
        cls.owners = {item['entityId']: item['geometry'] for item in cls.rebuilt}

    def test_computed_hairpin_is_removed_without_moving_the_shared_edge(self):
        for identifier in (LAND_ID, SEA_ID):
            vertices = {
                point
                for ring in rings(self.owners[identifier])
                for point in ring.coords
            }
            self.assertNotIn(
                HAIRPIN_VERTEX, vertices,
                f'{identifier}: hairpin source vertex was published',
            )
            self.assertIn(
                tuple(sorted((SHORELINE_VERTEX, COMPUTED_VERTEX))),
                stored_edges(self.owners[identifier]),
                f'{identifier}: shared edge lost its computed vertex',
            )

        check = surface.check_frame(self.rebuilt, self.sources)
        self.assertEqual(check['missingAreaSquareMetres'], 0)
        self.assertEqual(check['extraAreaSquareMetres'], 0)
        self.assertEqual(check['mismatchedSharedSegments'], [])


if __name__ == '__main__':
    unittest.main()
