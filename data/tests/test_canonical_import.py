"""Raw PBF acquisition and canonical-group staging tests."""

import json
import tempfile
import unittest
from pathlib import Path

import osmium
from shapely.geometry import shape
from shapely.ops import unary_union
from osmium.osm.mutable import Node, Way

from data.tools.canonical_geometry import validate_file
from data.tools.osm_extract.canonical_import import (
    _canonicalize_candidates,
    _normalize_green_resolutions,
    build_canonical_candidates,
    collect_pbf_sources,
    make_source_report,
    stage_candidates,
    validate_canonical_candidates,
)
from data.tools.osm_extract.canonical_surfaces import acquire_physical_surface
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
        [[0, 0], [3, 0], [3, 2], [0, 2], [0, 0]],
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
            [3, 0], [3.5, 0], [3.5, 2], [3, 2], [3, 0],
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
STAGING_EXTENT = {
    'type': 'Polygon',
    'coordinates': [[
        [19.15, 42.37], [19.34, 42.37], [19.34, 42.51],
        [19.15, 42.51], [19.15, 42.37],
    ]],
}


def build_staging_fixture():
    """Project the small fixture into the schema's Montenegro bounds."""
    sources = json.loads(json.dumps(SOURCES))
    for collection in sources.values():
        for source in collection:
            source['geometry']['coordinates'] = _project_coordinates(
                source['geometry']['coordinates']
            )
    annotations = {
        'relation/11': {'labelPoint': [19.17375, 42.44]},
    }
    candidates = build_canonical_candidates(
        sources,
        STAGING_EXTENT,
        administrative_annotations=annotations,
    )
    report = make_source_report(sources)
    return candidates, report


def _project_coordinates(value):
    """Scale fixture coordinates into a valid WGS84 Montenegro rectangle."""
    if (
        isinstance(value, list)
        and len(value) == 2
        and all(isinstance(coordinate, (int, float)) for coordinate in value)
    ):
        longitude = round(19.15 + value[0] * 0.0475, 6)
        latitude = round(42.37 + value[1] * 0.07, 6)
        return [longitude, latitude]
    return [_project_coordinates(item) for item in value]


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
        """Physical candidates retain neighbour land without duplicating coasts."""
        candidates = build_canonical_candidates(
            SOURCES, EXTENT, context_sources=CONTEXT_SOURCES
        )

        self.assertEqual(
            set(candidates), {'administrative', 'surface', 'green-areas'}
        )
        self.assertTrue(all(
            collection['entitySchemaVersion'] == 2
            for collection in candidates.values()
        ))
        self.assertEqual(
            candidates['surface']['coverageExtent'], [0, 0, 4, 2]
        )
        administrative_ids = {
            feature['properties']['entityId']
            for feature in candidates['administrative']['features']
        }
        self.assertEqual(administrative_ids, {'relation/10', 'relation/11'})
        physical_features = candidates['surface']['features']
        properties = [feature['properties'] for feature in physical_features]
        self.assertNotIn('coastline', {item['kind'] for item in properties})
        self.assertIn('sea', {item['kind'] for item in properties})
        self.assertNotIn('context', {item['kind'] for item in properties})
        self.assertNotIn('ocean', {item['kind'] for item in properties})

        derived_sea = next(item for item in properties if item['kind'] == 'sea')
        self.assertEqual(derived_sea['entityId'], 'derived:ocean')
        self.assertIn(
            {'sourceEntityId': 'relation/10', 'sourceEntityVersion': 2},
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
        self.assertEqual(land_membership_ids, {'relation/10', 'way/200'})
        self.assertEqual(sea_membership_ids, {'relation/10', 'ne:ALB', 'way/200'})
        self.assertIn(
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
        self.assertEqual(
            green_feature['properties']['amenity'], 'drinking_water'
        )
        self.assertNotIn('poiKind', green_feature['properties'])
        self.assertNotIn('osmTag', green_feature['properties'])
        admin_ids = {
            feature['properties']['entityId']
            for feature in candidates['administrative']['features']
        }
        self.assertEqual(admin_ids, {'relation/10', 'relation/11'})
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
        self.assertEqual(admin_country_geometry.intersection(sea_geometry).area, 0)

        surface_areas = [
            shape(feature['geometry']) for feature in physical_features
            if feature['geometry']['type'] in ('Polygon', 'MultiPolygon')
        ]
        self.assertTrue(unary_union(surface_areas).equals(shape(EXTENT)))
        without_context = build_canonical_candidates(SOURCES, EXTENT)
        self.assertNotEqual(candidates['surface'], without_context['surface'])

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

    def test_surface_validation_allows_water_overlap_and_rejects_tiny_gaps(self):
        """Water overlap remains allowed while even tiny coverage gaps fail."""
        overlapping_sources = json.loads(json.dumps(SOURCES))
        pond_source = json.loads(json.dumps(
            overlapping_sources['water_area_sources'][0]
        ))
        pond_source['geometry'] = {
            'type': 'Polygon',
            'coordinates': [[
                [0.7, 0.6], [0.9, 0.6], [0.9, 0.9], [0.7, 0.9],
                [0.7, 0.6],
            ]],
        }
        pond_source['identity'] = {
            'entityId': 'way/202',
            'entityVersion': 1,
            'sourceMemberships': [{
                'sourceEntityId': 'way/202',
                'sourceEntityVersion': 1,
            }],
        }
        pond_source['tags']['water'] = 'pond'
        overlapping_sources['water_area_sources'].append(pond_source)

        candidates = build_canonical_candidates(overlapping_sources, EXTENT)
        water_features_by_id = {
            feature['properties']['entityId']: feature
            for feature in candidates['surface']['features']
            if feature['properties']['entityId'] in {'way/200', 'way/202'}
        }
        lake_geometry = shape(water_features_by_id['way/200']['geometry'])
        pond_geometry = shape(water_features_by_id['way/202']['geometry'])
        lake_properties = water_features_by_id['way/200']['properties']
        pond_properties = water_features_by_id['way/202']['properties']

        self.assertEqual(lake_properties['kind'], 'lake')
        self.assertEqual(pond_properties['kind'], 'pond')
        self.assertGreater(lake_geometry.intersection(pond_geometry).area, 0)

        sea_feature = next(
            feature for feature in candidates['surface']['features']
            if feature['properties']['kind'] == 'sea'
        )
        sea_geometry = sea_feature['geometry']
        western_boundary = shape(sea_geometry).bounds[0]
        gap_width = 1e-13
        shifted_rings = []
        for ring in sea_geometry['coordinates']:
            shifted_ring = []
            for longitude, latitude in ring:
                if longitude == western_boundary:
                    longitude += gap_width
                shifted_ring.append([longitude, latitude])
            shifted_rings.append(shifted_ring)
        sea_geometry['coordinates'] = shifted_rings

        with self.assertRaisesRegex(ValueError, 'uncovered_coverage'):
            validate_canonical_candidates(candidates, EXTENT)

    def test_surface_and_green_preserve_distinct_leisure_roles(self):
        """Keep leisure facts unless green kind equality makes them duplicate."""
        sources = json.loads(json.dumps(SOURCES))
        sources['water_area_sources'][0]['tags']['leisure'] = 'dog_park'

        stadium_source = sources['green_area_sources'][0]
        stadium_source['tags'] = {'leisure': 'stadium', 'name': 'Stadium'}
        wooded_source = json.loads(json.dumps(stadium_source))
        wooded_source['identity'] = {
            'entityId': 'way/301',
            'entityVersion': 2,
            'sourceMemberships': [{
                'sourceEntityId': 'way/301',
                'sourceEntityVersion': 2,
            }],
        }
        wooded_source['tags'] = {
            'natural': 'wood', 'leisure': 'dog_park',
            'name': 'Dog Park Woods',
        }
        sources['green_area_sources'].append(wooded_source)

        candidates = build_canonical_candidates(sources, EXTENT)

        lake = next(
            feature['properties']
            for feature in candidates['surface']['features']
            if feature['properties']['entityId'] == 'way/200'
        )
        green_by_id = {
            feature['properties']['entityId']: feature['properties']
            for feature in candidates['green-areas']['features']
        }
        self.assertEqual(lake['kind'], 'lake')
        self.assertEqual(lake['leisure'], 'dog_park')
        self.assertEqual(green_by_id['way/300']['kind'], 'sports')
        self.assertEqual(green_by_id['way/300']['leisure'], 'stadium')
        self.assertEqual(green_by_id['way/301']['kind'], 'woods')
        self.assertEqual(green_by_id['way/301']['leisure'], 'dog_park')

    def test_green_leisure_matching_kind_is_not_duplicated(self):
        """Omit only the green kind/leisure pair forbidden by the schema."""
        candidates = build_canonical_candidates(SOURCES, EXTENT)

        park = next(
            feature['properties']
            for feature in candidates['green-areas']['features']
            if feature['properties']['entityId'] == 'way/300'
        )

        self.assertEqual(park['kind'], 'park')
        self.assertNotIn('leisure', park)

    def test_green_owner_keeps_seeded_label_and_derived_shade(self):
        """Canonicalization preserves owner label lines and slope-linked shades."""
        report = {}
        label_line = [[0.25, 1.3], [0.75, 1.3]]
        slope = {
            'type': 'Feature',
            'geometry': {
                'type': 'Polygon',
                'coordinates': [[
                    [0.4, 1.3], [0.9, 1.3], [0.9, 1.7],
                    [0.4, 1.7], [0.4, 1.3],
                ]],
            },
            'properties': {
                'entityId': 'derived:slope-shaded',
                'entityVersion': 'sha256:' + 'a' * 64,
                'kind': 'slope',
                'aspect': 'shaded',
            },
        }

        candidates = build_canonical_candidates(
            SOURCES,
            EXTENT,
            label_line_seeds=[{
                'entityId': 'way/300',
                'labelLine': label_line,
            }],
            slope_features=[slope],
            report=report,
        )

        green_features = candidates['green-areas']['features']
        park = next(
            feature for feature in green_features
            if feature['properties']['entityId'] == 'way/300'
        )
        shade = next(
            feature for feature in green_features
            if feature['properties']['kind'] == 'shade'
        )
        self.assertEqual(park['properties']['labelLine'], label_line)
        self.assertEqual(shade['properties']['greenAreaEntityId'], 'way/300')
        self.assertEqual(
            shade['properties']['sourceMemberships'],
            [{
                'sourceEntityId': 'derived:slope-shaded',
                'sourceEntityVersion': 'sha256:' + 'a' * 64,
            }],
        )
        self.assertEqual(report['greenAreaLabelLines']['attachedEntityIds'], ['way/300'])
        self.assertEqual(report['greenAreaShades']['outputs']['shades'], 1)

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

    def test_unknown_water_is_refused_and_multiple_roles_are_preserved(self):
        """Unknown water classes fail while independent roles remain distinct."""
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
        self.assertNotIn('osmTag', subtype_feature['properties'])

        multiple_roles = json.loads(json.dumps(SOURCES))
        multiple_roles['green_area_sources'][0]['tags']['tourism'] = (
            'attraction'
        )
        role_candidates = build_canonical_candidates(multiple_roles, EXTENT)
        green_properties = next(
            feature['properties']
            for feature in role_candidates['green-areas']['features']
            if feature['properties']['entityId'] == 'way/300'
        )
        self.assertEqual(green_properties['amenity'], 'drinking_water')
        self.assertEqual(green_properties['tourism'], 'attraction')
        self.assertNotIn('poiKind', green_properties)
        self.assertNotIn('osmTag', green_properties)

    def test_explicit_green_exclusion_keeps_keyed_owner_fact_transfer(self):
        """Same-ID owner resolutions come from caller data, not inferred IDs."""
        sources_with_remaining_green = json.loads(json.dumps(SOURCES))
        remaining_green = json.loads(json.dumps(
            sources_with_remaining_green['green_area_sources'][0]
        ))
        remaining_green['identity'] = {
            'entityId': 'way/301',
            'entityVersion': 2,
            'sourceMemberships': [{
                'sourceEntityId': 'way/301',
                'sourceEntityVersion': 2,
            }],
        }
        remaining_green['tags']['name'] = 'Remaining Green Area'
        sources_with_remaining_green['green_area_sources'].append(
            remaining_green
        )
        green_exclusions = [{
            'entityId': 'way/300',
            'ownerEntityId': 'way/300',
            'entityVersion': 6,
            'resolution': 'same source entity is owned by buildings',
        }]
        owner_fact_transfers = {
            'way/300': {
                'ownerEntityId': 'way/300',
                'entityVersion': 6,
                'facts': {
                    'amenity': 'drinking_water',
                    'leisure': 'park',
                },
            },
        }

        candidates = build_canonical_candidates(
            sources_with_remaining_green,
            EXTENT,
            green_exclusions=green_exclusions,
            owner_fact_transfers=owner_fact_transfers,
        )
        green_ids = {
            feature['properties']['entityId']
            for feature in candidates['green-areas']['features']
        }
        self.assertNotIn('way/300', green_ids)
        self.assertIn('way/301', green_ids)

        report = make_source_report(
            sources_with_remaining_green,
            green_exclusions=green_exclusions,
            owner_fact_transfers=owner_fact_transfers,
        )
        self.assertEqual(
            report['ownerFactTransfers'],
            [{
                'sourceEntityId': 'way/300',
                'ownerEntityId': 'way/300',
                'entityVersion': 6,
                'facts': {
                    'amenity': 'drinking_water',
                    'leisure': 'park',
                },
            }],
        )
        self.assertEqual(
            report['retirements']['greenOwnerExclusions'], green_exclusions
        )

    def test_green_resolutions_reject_stale_versions_and_source_values(self):
        green_exclusion = {
            'entityId': 'way/300',
            'ownerEntityId': 'way/300',
            'entityVersion': 6,
            'resolution': 'same source entity is owned by buildings',
        }
        owner_fact_transfers = {
            'way/300': {
                'ownerEntityId': 'way/300',
                'entityVersion': 6,
                'facts': {'leisure': 'park'},
            },
        }

        stale_version = dict(green_exclusion, entityVersion=5)
        with self.assertRaisesRegex(ValueError, 'version mismatch'):
            _normalize_green_resolutions(
                SOURCES, [stale_version], owner_fact_transfers
            )

        stale_transfer_version = {
            'way/300': {
                **owner_fact_transfers['way/300'],
                'entityVersion': 5,
            },
        }
        with self.assertRaisesRegex(ValueError, 'transfer version mismatch'):
            _normalize_green_resolutions(
                SOURCES, [green_exclusion], stale_transfer_version
            )

        stale_value_transfers = {
            'way/300': {
                **owner_fact_transfers['way/300'],
                'facts': {'leisure': 'sports_centre'},
            },
        }
        with self.assertRaisesRegex(ValueError, 'does not match'):
            _normalize_green_resolutions(
                SOURCES, [green_exclusion], stale_value_transfers
            )

    def test_green_resolution_root_binding_must_match_stage_pbf_inputs(self):
        expected_sha256 = 'a' * 64
        expected_timestamp = '2026-11-20T21:21:21Z'
        green_exclusions = []
        owner_fact_transfers = {}
        with self.assertRaisesRegex(ValueError, 'SHA-256 mismatch'):
            _normalize_green_resolutions(
                SOURCES,
                green_exclusions,
                owner_fact_transfers,
                expected_pbf_sha256=expected_sha256,
                expected_pbf_replication_timestamp=expected_timestamp,
                resolution_pbf_sha256='b' * 64,
                resolution_pbf_replication_timestamp=expected_timestamp,
            )

        with self.assertRaisesRegex(ValueError, 'timestamp mismatch'):
            _normalize_green_resolutions(
                SOURCES,
                green_exclusions,
                owner_fact_transfers,
                expected_pbf_sha256=expected_sha256,
                expected_pbf_replication_timestamp=expected_timestamp,
                resolution_pbf_sha256=expected_sha256,
                resolution_pbf_replication_timestamp='2026-11-19T00:00:00Z',
            )

    def test_reviewed_source_selection_requires_exact_identity_versions(self):
        """Only reviewed IDs at their recorded versions reach acquisition."""
        from data.tools.osm_extract.canonical_import import (
            select_reviewed_sources,
        )

        reviewed_selection = {
            collection_name: {
                source['identity']['entityId']:
                    source['identity']['entityVersion']
                for source in SOURCES[collection_name]
            }
            for collection_name in (
                'country_sources', 'municipality_sources',
                'coastline_sources', 'water_area_sources',
                'water_line_sources', 'green_area_sources',
                'protected_area_sources',
            )
        }
        unreviewed_sources = json.loads(json.dumps(SOURCES))
        unreviewed_green = json.loads(json.dumps(
            unreviewed_sources['green_area_sources'][0]
        ))
        unreviewed_green['identity']['entityId'] = 'way/999'
        unreviewed_green['identity']['sourceMemberships'][0][
            'sourceEntityId'
        ] = 'way/999'
        unreviewed_sources['green_area_sources'].append(unreviewed_green)

        selected, selection_report = select_reviewed_sources(
            unreviewed_sources, reviewed_selection
        )

        self.assertEqual(
            [source['identity']['entityId']
             for source in selected['green_area_sources']],
            ['way/300'],
        )
        self.assertEqual(
            selection_report['unselectedCounts']['green_area_sources'], 1
        )

        missing_source_selection = json.loads(json.dumps(reviewed_selection))
        missing_source_selection['green_area_sources']['way/998'] = 1
        with self.assertRaisesRegex(ValueError, 'reviewed source is missing'):
            select_reviewed_sources(SOURCES, missing_source_selection)

        duplicate_sources = json.loads(json.dumps(SOURCES))
        duplicate_sources['green_area_sources'].append(
            json.loads(json.dumps(duplicate_sources['green_area_sources'][0]))
        )
        with self.assertRaisesRegex(ValueError, 'ambiguous'):
            select_reviewed_sources(duplicate_sources, reviewed_selection)

        wrong_versions = json.loads(json.dumps(reviewed_selection))
        wrong_versions['green_area_sources']['way/300'] = 7
        with self.assertRaisesRegex(ValueError, 'version mismatch'):
            select_reviewed_sources(unreviewed_sources, wrong_versions)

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
        candidates, report = build_staging_fixture()

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            first = root / 'first'
            second = root / 'second'
            stage_candidates(candidates, first, report, STAGING_EXTENT)
            stage_candidates(candidates, second, report, STAGING_EXTENT)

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

    def test_geometry_serialization_preserves_topology_and_fallbacks(self):
        """Keep source precision when rounding invalidates shapes or partitions."""
        geometry = {
            'type': 'Polygon',
            'coordinates': [[
                [0, 0], [1, 0], [1, 1], [0.5000004, 1],
                [0.5000004, 0.5], [0.5000002, 0.5],
                [0.5000002, 1], [0, 1], [0, 0],
            ]],
        }
        candidates = {
            'administrative': {
                'type': 'FeatureCollection',
                'entitySchemaVersion': 2,
                'features': [{
                    'type': 'Feature',
                    'geometry': geometry,
                    'properties': {
                        'kind': 'lake',
                        'entityId': 'way/999',
                        'entityVersion': 1,
                        'sourceMemberships': [],
                    },
                }],
            },
        }

        fallback_ids = _canonicalize_candidates(candidates, SOURCES, [])
        output_geometry = shape(
            candidates['administrative']['features'][0]['geometry']
        )

        self.assertTrue(output_geometry.is_valid)
        self.assertEqual(fallback_ids, ['way/999'])

        water_source = {
            **SOURCES['water_area_sources'][0],
            'geometry': {
                'type': 'Polygon',
                'coordinates': [[
                    [2.0000001, 0.5], [2.0000004, 0.5],
                    [2.0000004, 1.5], [2.0000001, 1.5],
                    [2.0000001, 0.5],
                ]],
            },
        }
        surface_features = acquire_physical_surface(
            [water_source],
            [],
            EXTENT,
            {
                'land': {
                    'entityId': 'derived:land',
                    'entityVersion': 'test-land-version',
                    'sourceMemberships': [{
                        'sourceEntityId': 'way/100',
                        'sourceEntityVersion': 4,
                    }],
                },
                'ocean': {
                    'entityId': 'derived:ocean',
                    'entityVersion': 'test-ocean-version',
                    'sourceMemberships': [{
                        'sourceEntityId': 'way/100',
                        'sourceEntityVersion': 4,
                    }],
                },
            },
            country_sources=[{
                **SOURCES['country_sources'][0],
                'geometry': {
                    'type': 'Polygon',
                    'coordinates': [[
                        [0, 0], [2.0000001, 0], [2.0000001, 2],
                        [0, 2], [0, 0],
                    ]],
                },
            }],
        )
        surface_collection = {
            'type': 'FeatureCollection',
            'entitySchemaVersion': 2,
            'coverageExtent': [0, 0, 4, 2],
            'features': surface_features,
        }
        surface_candidates = {'surface': surface_collection}

        self.assertEqual(validate_file('surface.geojson', surface_collection), [])

        _canonicalize_candidates(surface_candidates, SOURCES, [])

        self.assertEqual(
            validate_file('surface.geojson', surface_collection), []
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
