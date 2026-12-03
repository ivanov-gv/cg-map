"""Raw PBF acquisition and canonical-group staging tests."""

import json
import tempfile
import unittest
from pathlib import Path

import osmium
from shapely.geometry import shape
from shapely.ops import unary_union
from osmium.osm.mutable import Node, Way

from data.tools.osm_extract.canonical_import import (
    build_canonical_candidates,
    collect_pbf_sources,
    make_source_report,
    stage_candidates,
)
from data.tools.osm_extract.canonical_pbf import (
    pbf_coverage_extent,
)


EXTENT = {
    'type': 'Polygon',
    'coordinates': [[
        [0, 0], [4, 0], [4, 2], [0, 2], [0, 0],
    ]],
}
PBF_WAYS = [
    (
        4000, 6,
        [[0, 0], [4, 0], [4, 2], [0, 2], [0, 0]],
        {
            'boundary': 'administrative', 'admin_level': '2',
            'ISO3166-1': 'ME', 'name': 'Montenegro',
        },
    ),
    (
        4001, 7,
        [[0, 0], [1, 0], [1, 2], [0, 2], [0, 0]],
        {
            'boundary': 'administrative', 'admin_level': '6',
            'ISO3166-2': 'ME-01', 'name': 'Podgorica',
        },
    ),
    (100, 4, [[2, 0], [2, 2]], {'natural': 'coastline'}),
    (
        200, 5,
        [[0.5, 0.5], [0.8, 0.5], [0.8, 0.8], [0.5, 0.8], [0.5, 0.5]],
        {'natural': 'water', 'water': 'lake', 'name': 'Blue Lake'},
    ),
    (201, 2, [[0.2, 1], [1.2, 1]], {'waterway': 'river'}),
    (
        300, 6,
        [[0.2, 1.2], [0.8, 1.2], [0.8, 1.8], [0.2, 1.8], [0.2, 1.2]],
        {'leisure': 'park', 'name': 'Green Park'},
    ),
]


def write_fixture_pbf(path):
    """Write a tiny, local PBF for country, coast, water, and green ways."""
    header = osmium.io.Header()
    header.add_box(osmium.osm.Box(0, 0, 4, 2))
    next_node_id = 1
    with osmium.SimpleWriter(str(path), header=header, overwrite=True) as writer:
        sorted_ways = sorted(PBF_WAYS, key=lambda source: source[0])
        for way_id, version, coordinates, tags in sorted_ways:
            node_ids = []
            for coordinate in coordinates:
                node_ids.append(next_node_id)
                writer.add_node(Node(
                    id=next_node_id,
                    version=1,
                    location=coordinate,
                ))
                next_node_id += 1
            writer.add_way(Way(
                id=way_id,
                version=version,
                nodes=node_ids,
                tags=tags,
            ))
SOURCE_IDENTITY = {
    'entityId': 'way/100',
    'entityVersion': 4,
    'sourceMemberships': [
        {'sourceEntityId': 'way/100', 'sourceEntityVersion': 4},
    ],
}
SOURCES = {
    'country_sources': [{
        'geometry': {
            'type': 'Polygon',
            'coordinates': [[
                [0, 0], [3, 0], [3, 2], [0, 2], [0, 0],
            ]],
        },
        'identity': {
            'entityId': 'relation/10',
            'entityVersion': 2,
            'sourceMemberships': [
                {'sourceEntityId': 'relation/10', 'sourceEntityVersion': 2},
            ],
        },
        'tags': {
            'boundary': 'administrative', 'admin_level': '2',
            'ISO3166-1': 'ME', 'name': 'Montenegro', 'source:note': 'raw',
        },
    }],
    'municipality_sources': [{
        'geometry': {
            'type': 'Polygon',
            'coordinates': [[
                [0, 0], [1, 0], [1, 2], [0, 2], [0, 0],
            ]],
        },
        'identity': {
            'entityId': 'relation/11',
            'entityVersion': 3,
            'sourceMemberships': [
                {'sourceEntityId': 'relation/11', 'sourceEntityVersion': 3},
            ],
        },
        'tags': {
            'boundary': 'administrative', 'admin_level': '6',
            'ISO3166-2': 'ME-01', 'name': 'Podgorica',
        },
    }],
    'coastline_sources': [{
        'geometry': {
            'type': 'LineString',
            'coordinates': [[2, 0], [2, 2]],
        },
        'identity': SOURCE_IDENTITY,
        'tags': {'natural': 'coastline'},
    }],
    'water_area_sources': [{
        'geometry': {
            'type': 'Polygon',
            'coordinates': [[
                [0.5, 0.5], [0.8, 0.5], [0.8, 0.8], [0.5, 0.8],
                [0.5, 0.5],
            ]],
        },
        'identity': {
            'entityId': 'way/200', 'entityVersion': 5,
            'sourceMemberships': [
                {'sourceEntityId': 'way/200', 'sourceEntityVersion': 5},
            ],
        },
        'tags': {'natural': 'water', 'water': 'lake', 'name': 'Blue Lake'},
    }],
    'water_line_sources': [{
        'geometry': {
            'type': 'LineString',
            'coordinates': [[0.2, 1], [1.2, 1]],
        },
        'identity': {
            'entityId': 'way/201', 'entityVersion': 2,
            'sourceMemberships': [
                {'sourceEntityId': 'way/201', 'sourceEntityVersion': 2},
            ],
        },
        'tags': {'waterway': 'river', 'name': 'Blue River'},
    }],
    'green_area_sources': [{
        'geometry': {
            'type': 'Polygon',
            'coordinates': [[
                [0.2, 1.2], [0.8, 1.2], [0.8, 1.8], [0.2, 1.8],
                [0.2, 1.2],
            ]],
        },
        'identity': {
            'entityId': 'way/300', 'entityVersion': 6,
            'sourceMemberships': [
                {'sourceEntityId': 'way/300', 'sourceEntityVersion': 6},
            ],
        },
        'tags': {
            'leisure': 'park', 'amenity': 'drinking_water',
            'name': 'Green Park',
        },
    }],
    'protected_area_sources': [],
}
CONTEXT_SOURCES = [{
    'geometry': {
        'type': 'Polygon',
        'coordinates': [[
            [3, 0], [4, 0], [4, 2], [3, 2], [3, 0],
        ]],
    },
    'identity': {
        'entityId': 'ne:ALB',
        'entityVersion': 'sha256:' + 'a' * 64,
        'sourceMemberships': [{
            'sourceEntityId': 'ne:ALB',
            'sourceEntityVersion': 'sha256:' + 'a' * 64,
        }],
    },
    'tags': {'name': 'Albania'},
}]


class CanonicalImportTest(unittest.TestCase):
    """Test PBF collection, independent grouping, and safe staging."""

    @classmethod
    def setUpClass(cls):
        cls.fixture_directory = tempfile.TemporaryDirectory()
        cls.fixture_pbf = Path(cls.fixture_directory.name) / 'tiny.osm.pbf'
        write_fixture_pbf(cls.fixture_pbf)

    @classmethod
    def tearDownClass(cls):
        cls.fixture_directory.cleanup()

    def test_collector_reads_generated_pbf_with_source_lineage(self):
        """OSM areas and ways keep their actual typed identity and version."""
        sources = collect_pbf_sources(self.fixture_pbf)

        country = next(
            source for source in sources['country_sources']
            if source['tags'].get('name') == 'Montenegro'
        )
        self.assertEqual(country['identity']['entityId'], 'way/4000')
        self.assertEqual(country['identity']['entityVersion'], 6)
        self.assertEqual(
            country['identity']['sourceMemberships'],
            [{'sourceEntityId': 'way/4000', 'sourceEntityVersion': 6}],
        )
        self.assertTrue(sources['water_area_sources'])
        self.assertTrue(sources['green_area_sources'])

        candidates = build_canonical_candidates(sources, EXTENT)
        admin_ids = {
            feature['properties']['entityId']
            for feature in candidates['administrative']['features']
        }
        surface_kinds = {
            feature['properties']['kind']
            for feature in candidates['surface']['features']
        }
        green_ids = {
            feature['properties']['entityId']
            for feature in candidates['green-areas']['features']
        }
        self.assertEqual(admin_ids, {'way/4000', 'way/4001'})
        self.assertIn('sea', surface_kinds)
        self.assertEqual(green_ids, {'way/300'})

    def test_pbf_header_supplies_explicit_wgs84_source_extent(self):
        """Pinned header bounds are read as degrees, not osmium integer units."""
        extent = pbf_coverage_extent(self.fixture_pbf)

        self.assertEqual(shape(extent).bounds, (0.0, 0.0, 4.0, 2.0))

    def test_grouping_is_independent_and_emits_sea_not_coastline(self):
        """Physical candidates use directed coasts without duplicating them."""
        candidates = build_canonical_candidates(
            SOURCES, EXTENT, context_sources=CONTEXT_SOURCES
        )

        self.assertEqual(
            set(candidates), {'administrative', 'surface', 'green-areas'}
        )
        physical_features = candidates['surface']['features']
        properties = [feature['properties'] for feature in physical_features]
        self.assertNotIn('coastline', {item['kind'] for item in properties})
        self.assertIn('sea', {item['kind'] for item in properties})
        self.assertNotIn('context', {item['kind'] for item in properties})
        self.assertNotIn('ocean', {item['kind'] for item in properties})

        derived_sea = next(item for item in properties if item['kind'] == 'sea')
        self.assertEqual(derived_sea['entityId'], 'derived:ocean')
        self.assertIn(
            {'sourceEntityId': 'way/100', 'sourceEntityVersion': 4},
            derived_sea['sourceMemberships'],
        )
        derived_land = next(
            item for item in properties if item['kind'] == 'land'
        )
        land_membership_ids = {
            item['sourceEntityId']
            for item in derived_land['sourceMemberships']
        }
        sea_membership_ids = {
            item['sourceEntityId']
            for item in derived_sea['sourceMemberships']
        }
        self.assertEqual(land_membership_ids, {'way/100', 'way/200'})
        self.assertEqual(sea_membership_ids, {'way/100'})
        self.assertNotIn(
            {'sourceEntityId': 'ne:ALB',
             'sourceEntityVersion': 'sha256:' + 'a' * 64},
            derived_sea['sourceMemberships'],
        )
        self.assertEqual(
            next(
                item for item in properties
                if item['entityId'] == 'way/200'
            )['name'],
            'Blue Lake',
        )
        self.assertTrue(
            all('source:note' not in item for item in properties)
        )

        green_ids = {
            feature['properties']['entityId']
            for feature in candidates['green-areas']['features']
        }
        self.assertEqual(green_ids, {'way/300'})
        green_feature = candidates['green-areas']['features'][0]
        self.assertEqual(green_feature['properties']['poiKind'], 'drinking_water')
        admin_ids = {
            feature['properties']['entityId']
            for feature in candidates['administrative']['features']
        }
        self.assertEqual(
            admin_ids, {'relation/10', 'relation/11', 'ne:ALB'}
        )
        admin_country = next(
            feature for feature in candidates['administrative']['features']
            if feature['properties']['entityId'] == 'relation/10'
        )
        admin_country_geometry = shape(admin_country['geometry'])
        self.assertTrue(
            admin_country_geometry.equals(
                shape(SOURCES['country_sources'][0]['geometry'])
            )
        )
        self.assertNotIn('source:note', admin_country['properties'])
        self.assertTrue(
            admin_country_geometry.covers(
                shape(SOURCES['water_area_sources'][0]['geometry'])
            )
        )
        sea_geometry = shape(next(
            feature['geometry'] for feature in physical_features
            if feature['properties']['kind'] == 'sea'
        ))
        self.assertGreater(admin_country_geometry.intersection(sea_geometry).area, 0)

        surface_areas = [
            shape(feature['geometry']) for feature in physical_features
            if feature['geometry']['type'] in ('Polygon', 'MultiPolygon')
        ]
        self.assertTrue(unary_union(surface_areas).equals(shape(EXTENT)))
        without_context = build_canonical_candidates(SOURCES, EXTENT)
        self.assertEqual(candidates['surface'], without_context['surface'])

        changed_admin_and_water = json.loads(json.dumps(SOURCES))
        changed_admin_and_water['country_sources'][0]['geometry'] = EXTENT
        changed_admin_and_water['water_area_sources'][0]['geometry'] = {
            'type': 'Polygon',
            'coordinates': [[
                [1.2, 0.5], [1.5, 0.5], [1.5, 0.8], [1.2, 0.8],
                [1.2, 0.5],
            ]],
        }
        independent_green = build_canonical_candidates(
            changed_admin_and_water, EXTENT, context_sources=CONTEXT_SOURCES
        )
        self.assertEqual(
            candidates['green-areas'], independent_green['green-areas']
        )

    def test_cross_group_identity_ambiguity_fails_before_staging(self):
        """One OSM object cannot appear twice as incompatible canonical roles."""
        ambiguous_sources = json.loads(json.dumps(SOURCES))
        lake = ambiguous_sources['water_area_sources'][0]
        lake['tags']['leisure'] = 'park'
        ambiguous_sources['green_area_sources'].append(lake)

        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary) / 'stage'
            with self.assertRaisesRegex(ValueError, 'ambiguous'):
                candidates = build_canonical_candidates(
                    ambiguous_sources, EXTENT
                )
                stage_candidates(
                    candidates,
                    output,
                    make_source_report(ambiguous_sources),
                    EXTENT,
                )
            self.assertFalse(output.exists())

    def test_candidate_validation_fails_before_creating_stage_directory(self):
        """Rejected canonical groups leave the caller-selected output absent."""
        candidates = build_canonical_candidates(SOURCES, EXTENT)
        invalid_candidates = json.loads(json.dumps(candidates))
        coastline = json.loads(json.dumps(
            invalid_candidates['surface']['features'][0]
        ))
        coastline['properties']['entityId'] = 'way/999'
        coastline['properties']['kind'] = 'coastline'
        invalid_candidates['surface']['features'].append(coastline)

        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary) / 'rejected-stage'
            with self.assertRaisesRegex(ValueError, 'does not belong'):
                stage_candidates(
                    invalid_candidates,
                    output,
                    make_source_report(SOURCES),
                    EXTENT,
                )
            self.assertFalse(output.exists())

    def test_unknown_water_and_ambiguous_poi_roles_are_refused(self):
        """Unknown classes and unrepresentable multiple POI roles fail closed."""
        unknown_water = json.loads(json.dumps(SOURCES))
        unknown_water['water_area_sources'][0]['tags'].pop('natural')
        unknown_water['water_area_sources'][0]['tags']['water'] = 'bay'
        with self.assertRaisesRegex(ValueError, 'no supported water tags'):
            build_canonical_candidates(unknown_water, EXTENT)

        subtype_water = json.loads(json.dumps(SOURCES))
        subtype_water['water_area_sources'][0]['tags']['water'] = 'stream'
        subtype_candidates = build_canonical_candidates(
            subtype_water, EXTENT
        )
        subtype_feature = next(
            feature for feature in subtype_candidates['surface']['features']
            if feature['properties']['entityId'] == 'way/200'
        )
        self.assertEqual(subtype_feature['properties']['kind'], 'water')
        self.assertEqual(
            subtype_feature['properties']['osmTag'], 'water=stream'
        )

        ambiguous_poi = json.loads(json.dumps(SOURCES))
        ambiguous_poi['green_area_sources'][0]['tags']['tourism'] = (
            'attraction'
        )
        with self.assertRaisesRegex(ValueError, 'ambiguous genuine POI roles'):
            build_canonical_candidates(ambiguous_poi, EXTENT)

    def test_missing_green_sources_do_not_create_empty_candidate_group(self):
        """An absent green input is an acquisition failure, not an empty file."""
        no_green_sources = json.loads(json.dumps(SOURCES))
        no_green_sources['green_area_sources'] = []

        with self.assertRaisesRegex(ValueError, 'No supported green-area'):
            build_canonical_candidates(no_green_sources, EXTENT)

    def test_missing_raw_collection_is_not_replaced_with_an_empty_list(self):
        """An omitted source group fails before candidate construction."""
        incomplete_sources = json.loads(json.dumps(SOURCES))
        del incomplete_sources['water_line_sources']

        with self.assertRaisesRegex(ValueError, 'missing collections'):
            build_canonical_candidates(incomplete_sources, EXTENT)

    def test_shades_are_emitted_only_from_explicit_owned_sources(self):
        """An explicit mapped shade remains on its owner with its own lineage."""
        shade_source = {
            'geometry': {
                'type': 'Polygon',
                'coordinates': [[
                    [0.3, 1.3], [0.7, 1.3], [0.7, 1.7], [0.3, 1.7],
                    [0.3, 1.3],
                ]],
            },
            'identity': {
                'entityId': 'way/301', 'entityVersion': 2,
                'sourceMemberships': [{
                    'sourceEntityId': 'way/301', 'sourceEntityVersion': 2,
                }],
            },
            'tags': {'natural': 'wood', 'name': 'Shaded Grove'},
            'owner_id': 'way/300',
        }
        candidates = build_canonical_candidates(
            SOURCES, EXTENT, shade_sources=[shade_source]
        )
        green_features = candidates['green-areas']['features']
        shade = next(
            feature for feature in green_features
            if feature['properties']['entityId'] == 'way/301'
        )

        self.assertEqual(shade['properties']['kind'], 'woods')
        self.assertEqual(shade['properties']['greenAreaEntityId'], 'way/300')
        self.assertEqual(shade['properties']['name'], 'Shaded Grove')
        self.assertEqual(
            shade['properties']['sourceMemberships'],
            [{'sourceEntityId': 'way/301', 'sourceEntityVersion': 2}],
        )
        report = make_source_report(
            SOURCES, shade_sources=[shade_source]
        )
        self.assertEqual(report['sourceCounts']['shade'], 1)
        self.assertEqual(
            report['sources']['shade'][0]['ownerEntityId'], 'way/300'
        )

    def test_stage_outputs_are_deterministic_and_preserve_raw_tag_provenance(self):
        """Repeated runs write identical candidates and raw tags only to report."""
        candidates = build_canonical_candidates(
            SOURCES, EXTENT, context_sources=CONTEXT_SOURCES
        )
        report = make_source_report(SOURCES, context_sources=CONTEXT_SOURCES)

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            first = root / 'first'
            second = root / 'second'
            stage_candidates(candidates, first, report, EXTENT)
            stage_candidates(candidates, second, report, EXTENT)

            first_files = sorted(path.name for path in first.iterdir())
            second_files = sorted(path.name for path in second.iterdir())
            self.assertEqual(first_files, second_files)
            self.assertEqual(
                {name: (first / name).read_bytes() for name in first_files},
                {name: (second / name).read_bytes() for name in second_files},
            )
            staged_report = json.loads(
                (first / 'acquisition-report.json').read_text(encoding='utf-8')
            )
            self.assertEqual(
                staged_report['sources']['water_area'][0]['tags']['name'],
                'Blue Lake',
            )
            self.assertEqual(
                staged_report['sources']['country'][0]['tags']['source:note'],
                'raw',
            )

    def test_stage_refuses_reviewed_sources_and_nonempty_output(self):
        """Staging never replaces or writes beside reviewed source files."""
        candidates = build_canonical_candidates(SOURCES, EXTENT)
        report = make_source_report(SOURCES)

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            sources = root / 'sources'
            sources.mkdir()
            with self.assertRaisesRegex(ValueError, 'reviewed source'):
                stage_candidates(
                    candidates, sources, report,
                    EXTENT,
                    reviewed_sources_directory=sources,
                )

            occupied = root / 'occupied'
            occupied.mkdir()
            (occupied / 'keep.txt').write_text('keep', encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'empty'):
                stage_candidates(candidates, occupied, report, EXTENT)
            self.assertEqual(
                (occupied / 'keep.txt').read_text(encoding='utf-8'), 'keep'
            )


if __name__ == '__main__':
    unittest.main()