"""Regression tests for the reviewed mainland and neighbouring land surfaces."""

import json
import unittest
from pathlib import Path

from shapely.geometry import Point, box, shape
from shapely.ops import unary_union

from data.tools.canonical_geometry import validate_file
from data.tools.osm_extract.canonical_import import (
    build_canonical_candidates,
    read_reviewed_source_selection,
)
from data.tests.test_canonical_import import CONTEXT_SOURCES, EXTENT, SOURCES


class SurfaceContextTest(unittest.TestCase):
    """Surface acquisition retains context owners and guards reviewed inland."""

    def test_reviewed_context_copies_are_reported_as_superseded(self):
        source_directory = Path(__file__).resolve().parents[1] / 'sources'
        selection = read_reviewed_source_selection(source_directory)
        retired = selection['retirements']['context']
        self.assertEqual(len(retired), 6)
        self.assertIn('ne:HRV', {item['entityId'] for item in retired})
        self.assertTrue(all(
            item['supersededBy'] == 'context-countries.geojson'
            for item in retired
        ))

    def test_enclosed_inland_gap_is_land_not_sea(self):
        sources = json.loads(json.dumps(SOURCES))
        context_sources = json.loads(json.dumps(CONTEXT_SOURCES))
        context_sources[0]['geometry']['coordinates'] = [
            [[3, 0], [3.8, 0], [3.8, 2], [3, 2], [3, 0]],
            [[3.2, 0.8], [3.2, 1.2], [3.4, 1.2], [3.4, 0.8], [3.2, 0.8]],
        ]
        report = {}
        candidates = build_canonical_candidates(
            sources, EXTENT, context_sources=context_sources, report=report
        )
        point = Point(3.3, 1)
        features = candidates['surface']['features']
        land = [shape(f['geometry']) for f in features if f['properties']['kind'] == 'land']
        sea = [shape(f['geometry']) for f in features if f['properties']['kind'] == 'sea']
        self.assertTrue(any(geometry.covers(point) for geometry in land))
        self.assertFalse(any(geometry.covers(point) for geometry in sea))
        self.assertEqual(report['surfaceInlandLand'][0]['entityId'], 'derived:inland-land')
        self.assertIn('derived:inland-land', report['surfacePrecisionGridFeatures'])

    def test_context_is_an_owned_land_surface_and_sea_is_the_remainder(self):
        sources = json.loads(json.dumps(SOURCES))
        sources['country_sources'][0]['geometry']['coordinates'][0] = [
            [0, 0], [2, 0], [2, 2], [0, 2], [0, 0]
        ]
        context_sources = json.loads(json.dumps(CONTEXT_SOURCES))
        context_sources[0]['geometry']['coordinates'][0] = [
            [3, 0], [3.8, 0], [3.8, 2], [3, 2], [3, 0]
        ]
        context_lake = json.loads(json.dumps(sources['water_area_sources'][0]))
        context_lake['identity']['entityId'] = 'way/2010'
        context_lake['identity']['sourceMemberships'][0]['sourceEntityId'] = 'way/2010'
        context_lake['geometry']['coordinates'][0] = [
            [3.1, 0.5], [3.3, 0.5], [3.3, 0.7], [3.1, 0.7], [3.1, 0.5]
        ]
        sources['water_area_sources'].append(context_lake)
        candidates = build_canonical_candidates(
            sources, EXTENT, context_sources=context_sources
        )
        features = candidates['surface']['features']
        context = next(
            feature for feature in features
            if feature['properties']['entityId'] == 'ne:ALB'
        )
        self.assertEqual(context['properties']['kind'], 'land')
        self.assertEqual(
            context['properties']['sourceMemberships'],
            CONTEXT_SOURCES[0]['identity']['sourceMemberships'],
        )
        self.assertTrue(shape(context['geometry']).covers(Point(3.5, 1)))
        self.assertFalse(shape(context['geometry']).covers(Point(3.2, 0.6)))
        sea = next(
            shape(feature['geometry']) for feature in features
            if feature['properties']['kind'] == 'sea'
        )
        self.assertFalse(sea.covers(Point(3.5, 1)))
        self.assertEqual(validate_file('surface.geojson', candidates['surface']), [])

    def test_reviewed_country_reference_rejects_inverted_surface(self):
        from data.tools.osm_extract.canonical_import import (
            validate_reviewed_surface_reference,
        )

        source = Path(__file__).resolve().parents[1] / 'sources/land.geojson'
        reviewed = json.loads(source.read_text(encoding='utf-8'))
        country = next(
            feature for feature in reviewed['features']
            if feature['properties'].get('kind') == 'country'
        )
        point = shape(country['geometry']).representative_point()
        extent = point.buffer(0.01).envelope
        surface = {'features': [
            {'properties': {'kind': 'sea'}, 'geometry': extent.__geo_interface__}
        ]}
        with self.assertRaisesRegex(ValueError, 'reviewed country'):
            validate_reviewed_surface_reference(surface, reviewed)
        surface['features'][0]['properties']['kind'] = 'land'
        validate_reviewed_surface_reference(surface, reviewed)
        surface['coverageExtent'] = [18, 41, 21, 44]
        surface['features'].append({
            'properties': {'kind': 'sea'},
            'geometry': box(18.1, 41, 18.2, 41.1).__geo_interface__,
        })
        validate_reviewed_surface_reference(surface, reviewed)
        surface['features'][1]['geometry'] = box(18.1, 41.2, 18.2, 41.3).__geo_interface__
        with self.assertRaisesRegex(ValueError, 'Adriatic edge'):
            validate_reviewed_surface_reference(surface, reviewed)

    def test_sea_on_eastern_edge_is_not_adriatic(self):
        from data.tools.osm_extract.canonical_import import (
            validate_reviewed_surface_reference,
        )

        source = Path(__file__).resolve().parents[1] / 'sources/land.geojson'
        reviewed = json.loads(source.read_text(encoding='utf-8'))
        country = next(
            feature for feature in reviewed['features']
            if feature['properties'].get('kind') == 'country'
        )
        inland = shape(country['geometry']).representative_point().buffer(0.01)
        seas = unary_union([box(18.8, 41, 19, 42.1), box(20.9, 43, 21, 43.1)])
        surface = {
            'coverageExtent': [18, 41, 21, 44],
            'features': [
                {'properties': {'kind': 'land'}, 'geometry': inland.__geo_interface__},
                {'properties': {'kind': 'sea'}, 'geometry': seas.__geo_interface__},
            ],
        }
        with self.assertRaisesRegex(ValueError, 'Adriatic edge'):
            validate_reviewed_surface_reference(surface, reviewed)

    def test_open_coast_direction_does_not_invert_reviewed_land(self):
        sources = json.loads(json.dumps(SOURCES))
        sources['country_sources'][0]['geometry']['coordinates'][0] = [
            [0, 0], [2, 0], [2, 2], [0, 2], [0, 0]
        ]
        coastline = sources['coastline_sources'][0]['geometry']
        coastline['coordinates'] = [[1, 0.5], [1, 1.5]]
        directions = [
            coastline['coordinates'], list(reversed(coastline['coordinates']))
        ]
        for coordinates in directions:
            with self.subTest(coordinates=coordinates):
                coastline['coordinates'] = coordinates
                candidates = build_canonical_candidates(
                    sources, EXTENT, context_sources=CONTEXT_SOURCES
                )
                features = candidates['surface']['features']
                land = next(
                    shape(feature['geometry']) for feature in features
                    if feature['properties']['entityId'] == 'derived:land'
                )
                sea = next(
                    shape(feature['geometry']) for feature in features
                    if feature['properties']['kind'] == 'sea'
                )
                self.assertTrue(land.covers(Point(1, 1)))
                self.assertTrue(sea.covers(Point(2.5, 1)))


if __name__ == '__main__':
    unittest.main()
