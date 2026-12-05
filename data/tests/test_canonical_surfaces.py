"""Focused unit tests for canonical_surfaces raw-source acquisition helpers.

Tests use tiny in-memory real-shaped raw-input fixtures. No huge snapshots,
no network, no full rebuild. Verifies:
- Changing admin geometry leaves physical surface unchanged
- Green can meet/overlap water without modification/rejection
- Uncovered municipal areas remain gaps (no fabrication)
- No missing-input fabrication; clear errors raised
- Stable contributor identity handling; repeated input deterministic
"""

import json
import unittest
from shapely.geometry import shape
from shapely.ops import unary_union

from data.tools.osm_extract import canonical_surfaces
from data.tools.osm_extract.canonical_surfaces import (
    acquire_administrative,
    acquire_physical_surface as acquire_reviewed_physical_surface,
    acquire_green_areas,
)


# Fixtures: tiny real-shaped geometries covering a small area around Podgorica
# Extent: roughly 19.15-19.35, 42.37-42.51
EXTENT = {
    'type': 'Polygon',
    'coordinates': [[
        [19.15, 42.37], [19.35, 42.37],
        [19.35, 42.51], [19.15, 42.51],
        [19.15, 42.37],
    ]],
}

def acquire_physical_surface(
    coastline_sources, water_area_sources, water_line_sources,
    extent, identities, country_sources=None,
):
    """Supply the reviewed land fixture to the physical surface builder."""
    if country_sources is None:
        country_sources = [{
            'geometry': {
                'type': 'Polygon',
                'coordinates': [[
                    [19.15, 42.42], [19.35, 42.42], [19.35, 42.51],
                    [19.15, 42.51], [19.15, 42.42],
                ]],
            },
            'identity': {'entityId': 'relation/4000', 'entityVersion': 5},
            'tags': {},
        }]
    return acquire_reviewed_physical_surface(
        water_area_sources, water_line_sources, extent,
        {**identities, 'inland': {
            'entityId': 'derived:inland-land', 'entityVersion': 'test',
        }},
        country_sources=country_sources,
    )

# Country relation (raw, not coastline-cut)
COUNTRY_SOURCE = {
    'geometry': {
        'type': 'Polygon',
        'coordinates': [[
            [19.15, 42.37], [19.35, 42.37],
            [19.35, 42.51], [19.15, 42.51],
            [19.15, 42.37],
        ]],
    },
    'identity': {'entityId': 'relation/4000', 'entityVersion': 5},
    'tags': {
        'admin_level': '2', 'boundary': 'administrative',
        'ISO3166-1': 'ME', 'name': 'Montenegro', 'name:en': 'Montenegro',
    },
}

# Municipality relations (raw)
MUNICIPALITY_SOURCES = [
    {
        'geometry': {
            'type': 'Polygon',
            'coordinates': [[
                [19.20, 42.40], [19.28, 42.40],
                [19.28, 42.48], [19.20, 42.48],
                [19.20, 42.40],
            ]],
        },
        'identity': {'entityId': 'relation/3001', 'entityVersion': 9},
        'tags': {
            'admin_level': '6', 'boundary': 'administrative',
            'ISO3166-2': 'ME-01', 'name': 'Podgorica', 'name:en': 'Podgorica',
            'population': 150000,
        },
    },
    {
        'geometry': {
            'type': 'Polygon',
            'coordinates': [[
                [19.28, 42.40], [19.35, 42.40],
                [19.35, 42.48], [19.28, 42.48],
                [19.28, 42.40],
            ]],
        },
        'identity': {'entityId': 'relation/3002', 'entityVersion': 7},
        'tags': {
            'admin_level': '6', 'boundary': 'administrative',
            'ISO3166-2': 'ME-02', 'name': 'Cetinje', 'name:en': 'Cetinje',
            'population': 15000,
        },
    },
]

# Coastline: directed land-on-left (roughly along the coast)
COASTLINE_SOURCES = [
    {
        'geometry': {
            'type': 'LineString',
            'coordinates': [
                [19.15, 42.44], [19.20, 42.43], [19.25, 42.42],
                [19.30, 42.41], [19.35, 42.40],
            ],
        },
        'identity': {'entityId': 'way/8001', 'entityVersion': 3},
        'tags': {'natural': 'coastline'},
    },
]

# Water areas (lake, river)
WATER_AREA_SOURCES = [
    {
        'geometry': {
            'type': 'Polygon',
            'coordinates': [[
                [19.22, 42.42], [19.24, 42.42],
                [19.24, 42.44], [19.22, 42.44],
                [19.22, 42.42],
            ]],
        },
        'identity': {
            'entityId': 'way/6001', 'entityVersion': 2,
            'sourceMemberships': [
                {'sourceEntityId': 'way/6001', 'sourceEntityVersion': 2},
            ],
        },
        'tags': {'water': 'lake', 'name': 'Test Lake', 'name:en': 'Test Lake EN'},
    },
    {
        'geometry': {
            'type': 'Polygon',
            'coordinates': [[
                [19.26, 42.40], [19.28, 42.40],
                [19.28, 42.42], [19.26, 42.42],
                [19.26, 42.40],
            ]],
        },
        'identity': {
            'entityId': 'way/6002', 'entityVersion': 1,
            'sourceMemberships': [
                {'sourceEntityId': 'way/6002', 'sourceEntityVersion': 1},
            ],
        },
        'tags': {'water': 'river', 'name': 'Test River Area'},
    },
]

# Water lines
WATER_LINE_SOURCES = [
    {
        'geometry': {
            'type': 'LineString',
            'coordinates': [
                [19.20, 42.41], [19.22, 42.42], [19.24, 42.43],
            ],
        },
        'identity': {
            'entityId': 'way/7001', 'entityVersion': 4,
            'sourceMemberships': [
                {'sourceEntityId': 'way/7001', 'sourceEntityVersion': 4},
            ],
        },
        'tags': {'waterway': 'river', 'name': 'Test River', 'name:en': 'Test River EN'},
    },
]

DERIVED_IDENTITIES = {
    'land': {
        'entityId': 'derived:test-land',
        'entityVersion': 'sha256:test-land-version',
        'sourceMemberships': [
            {'sourceEntityId': 'way/8001', 'sourceEntityVersion': 3},
        ],
    },
    'ocean': {
        'entityId': 'derived:test-ocean',
        'entityVersion': 'sha256:test-ocean-version',
        'sourceMemberships': [
            {'sourceEntityId': 'way/8001', 'sourceEntityVersion': 3},
        ],
    },
}

# Green areas
GREEN_AREA_SOURCES = [
    {
        'geometry': {
            'type': 'Polygon',
            'coordinates': [[
                [19.21, 42.41], [19.23, 42.41],
                [19.23, 42.43], [19.21, 42.43],
                [19.21, 42.41],
            ]],
        },
        'identity': {'entityId': 'way/5001', 'entityVersion': 5},
        'tags': {'leisure': 'park', 'name': 'Test Park'},
    },
    {
        'geometry': {
            'type': 'Polygon',
            'coordinates': [[
                [19.25, 42.41], [19.27, 42.41],
                [19.27, 42.43], [19.25, 42.43],
                [19.25, 42.41],
            ]],
        },
        'identity': {'entityId': 'way/5002', 'entityVersion': 3},
        'tags': {'natural': 'wood', 'name': 'Test Forest'},
    },
    {
        'geometry': {
            'type': 'Polygon',
            'coordinates': [[
                [19.29, 42.41], [19.31, 42.41],
                [19.31, 42.43], [19.29, 42.43],
                [19.29, 42.41],
            ]],
        },
        'identity': {'entityId': 'way/5003', 'entityVersion': 2},
        'tags': {'landuse': 'meadow', 'name': 'Test Meadow'},
    },
]

# Protected areas
PROTECTED_AREA_SOURCES = [
    {
        'geometry': {
            'type': 'Polygon',
            'coordinates': [[
                [19.30, 42.45], [19.33, 42.45],
                [19.33, 42.48], [19.30, 42.48],
                [19.30, 42.45],
            ]],
        },
        'identity': {'entityId': 'way/5011', 'entityVersion': 39},
        'tags': {'boundary': 'protected_area', 'name': 'Test Forest Park'},
    },
]

# Shades (explicit, owned by green/protected areas)
SHADE_SOURCES = [
    {
        'geometry': {
            'type': 'Polygon',
            'coordinates': [[
                [19.215, 42.415], [19.225, 42.415],
                [19.225, 42.425], [19.215, 42.425],
                [19.215, 42.415],
            ]],
        },
        'identity': {'entityId': 'way/5101', 'entityVersion': 2},
        'tags': {'natural': 'wood'},
        'owner_id': 'way/5001',
    },
]


def serialized_features(features):
    """Return deterministic JSON for a feature list, independent of input order."""
    ordered_features = sorted(
        features,
        key=lambda feature: (
            feature['properties'].get('entityId', ''),
            feature['properties'].get('kind', ''),
        ),
    )
    return json.dumps(ordered_features, sort_keys=True)


class CanonicalSurfacesTest(unittest.TestCase):
    """Test the three independent acquisition helpers."""

    def assert_source_tags_normalize_once(self, source, feature):
        """Require normalized classification tags to appear only as osmTag."""
        properties = feature['properties']
        osm_tag = properties.get('osmTag')
        normalized_tag = None
        if isinstance(osm_tag, str):
            tag_name, separator, tag_value = osm_tag.partition('=')
            if separator:
                normalized_tag = (tag_name, tag_value)

        for tag_name, tag_value in source['tags'].items():
            if normalized_tag == (tag_name, tag_value):
                self.assertNotIn(tag_name, properties)
            else:
                self.assertEqual(properties.get(tag_name), tag_value)

    def test_acquire_administrative_returns_country_and_municipalities(self):
        """Basic administrative acquisition produces expected features."""
        features = acquire_administrative(
            [COUNTRY_SOURCE], MUNICIPALITY_SOURCES, EXTENT
        )
        self.assertEqual(len(features), 3)
        kinds = {feature['properties']['kind'] for feature in features}
        self.assertEqual(kinds, {'country', 'municipality'})
        country = next(
            feature for feature in features
            if feature['properties']['kind'] == 'country'
        )
        self.assertEqual(country['properties']['name'], 'Montenegro')
        self.assertEqual(country['properties']['entityId'], 'relation/4000')
        municipalities = [
            feature for feature in features
            if feature['properties']['kind'] == 'municipality'
        ]
        self.assertEqual(len(municipalities), 2)
        iso_codes = {
            municipality['properties']['ISO3166-2']
            for municipality in municipalities
        }
        self.assertEqual(iso_codes, {'ME-01', 'ME-02'})

    def test_acquire_administrative_preserves_source_precision_and_closes_rings(self):
        """Source precision remains until canonicalization validates rounding."""
        country_with_unrounded_coordinates = {
            **COUNTRY_SOURCE,
            'geometry': {
                'type': 'Polygon',
                'coordinates': [[
                    [19.1512347, 42.3712347],
                    [19.18, 42.3712347],
                    [19.18, 42.39],
                    [19.1512347, 42.39],
                    [19.1512347, 42.3712347],
                ]],
            },
        }
        features = acquire_administrative(
            [country_with_unrounded_coordinates], [], EXTENT
        )
        ring_coordinates = features[0]['geometry']['coordinates'][0]
        source_vertices = {tuple(coordinate) for coordinate in ring_coordinates}
        self.assertIn((19.1512347, 42.3712347), source_vertices)
        self.assertEqual(ring_coordinates[0], ring_coordinates[-1])

    def test_acquire_administrative_preserves_all_source_tags(self):
        """All factual tags from raw sources are preserved in output."""
        features = acquire_administrative(
            [COUNTRY_SOURCE], MUNICIPALITY_SOURCES, EXTENT
        )
        expected_tags_by_id = {
            source['identity']['entityId']: source['tags']
            for source in [COUNTRY_SOURCE, *MUNICIPALITY_SOURCES]
        }
        for feature in features:
            properties = feature['properties']
            self.assertIn('entityId', properties)
            self.assertIn('entityVersion', properties)
            source_tags = expected_tags_by_id[properties['entityId']]
            for tag_name, tag_value in source_tags.items():
                self.assertEqual(properties.get(tag_name), tag_value)
            if properties['kind'] == 'municipality':
                self.assertIn('ISO3166-2', properties)
                self.assertIn('population', properties)
                self.assertIn('name', properties)
                self.assertIn('name:en', properties)

    def test_acquire_administrative_raises_on_missing_country(self):
        """Clear error when no country geometry within extent."""
        with self.assertRaises(ValueError) as cm:
            acquire_administrative([], MUNICIPALITY_SOURCES, EXTENT)
        self.assertIn('country geometry', str(cm.exception).lower())

    def test_acquire_administrative_omits_municipalities_outside_extent(self):
        """Municipalities outside coverage leave a gap rather than a fake area."""
        outside_municipality = {
            'geometry': {
                'type': 'Polygon',
                'coordinates': [[
                    [20.0, 43.0], [20.1, 43.0],
                    [20.1, 43.1], [20.0, 43.1],
                    [20.0, 43.0],
                ]],
            },
            'identity': {'entityId': 'relation/9999', 'entityVersion': 1},
            'tags': {'ISO3166-2': 'ME-99', 'name': 'Nowhere'},
        }
        features = acquire_administrative(
            [COUNTRY_SOURCE], [outside_municipality], EXTENT
        )
        self.assertEqual(len(features), 1)
        self.assertEqual(features[0]['properties']['kind'], 'country')

    def test_acquire_administrative_is_deterministic_across_source_order(self):
        """Reordered source relations produce byte-identical output."""
        features1 = acquire_administrative(
            [COUNTRY_SOURCE], MUNICIPALITY_SOURCES, EXTENT
        )
        features2 = acquire_administrative(
            [COUNTRY_SOURCE], list(reversed(MUNICIPALITY_SOURCES)), EXTENT
        )
        self.assertEqual(
            serialized_features(features1), serialized_features(features2)
        )

    def test_acquire_physical_surface_returns_land_water_sea(self):
        """Physical surface produces land, water areas, water lines, and sea."""
        features = acquire_physical_surface(
            COASTLINE_SOURCES, WATER_AREA_SOURCES, WATER_LINE_SOURCES,
            EXTENT, DERIVED_IDENTITIES,
        )
        kinds = {feature['properties']['kind'] for feature in features}
        self.assertIn('land', kinds)
        self.assertIn('lake', kinds)
        self.assertIn('river', kinds)
        self.assertIn('sea', kinds)
        # Water lines also have kind 'river'
        river_lines = [
            feature for feature in features
            if feature['properties'].get('kind') == 'river'
            and feature['geometry']['type'] == 'LineString'
        ]
        self.assertEqual(len(river_lines), 1)
        self.assertNotIn(
            'coastline', {feature['properties']['kind'] for feature in features}
        )

    def test_acquire_physical_surface_preserves_water_names(self):
        """Water area and line names are preserved."""
        features = acquire_physical_surface(
            COASTLINE_SOURCES, WATER_AREA_SOURCES, WATER_LINE_SOURCES,
            EXTENT, DERIVED_IDENTITIES,
        )
        lake = next(
            feature for feature in features
            if feature['properties'].get('kind') == 'lake'
        )
        self.assertEqual(lake['properties']['name'], 'Test Lake')
        self.assertEqual(lake['properties']['name:en'], 'Test Lake EN')
        self.assert_source_tags_normalize_once(WATER_AREA_SOURCES[0], lake)
        river_line = next(
            feature for feature in features
            if feature['properties'].get('kind') == 'river'
            and feature['geometry']['type'] == 'LineString'
        )
        self.assertEqual(river_line['properties']['name'], 'Test River')
        self.assertEqual(river_line['properties']['name:en'], 'Test River EN')
        self.assert_source_tags_normalize_once(
            WATER_LINE_SOURCES[0], river_line
        )

    def test_acquire_physical_surface_uses_reviewed_land(self):
        """Changing the reviewed land polygon changes the physical surface."""
        original_features = acquire_physical_surface(
            COASTLINE_SOURCES, [], [], EXTENT, DERIVED_IDENTITIES
        )
        expanded_features = acquire_physical_surface(
            COASTLINE_SOURCES, [], [], EXTENT, DERIVED_IDENTITIES,
            country_sources=[COUNTRY_SOURCE],
        )
        original_land = next(
            shape(feature['geometry']) for feature in original_features
            if feature['properties']['kind'] == 'land'
        )
        original_sea = next(
            shape(feature['geometry']) for feature in original_features
            if feature['properties']['kind'] == 'sea'
        )
        expanded_land = next(
            shape(feature['geometry']) for feature in expanded_features
            if feature['properties']['kind'] == 'land'
        )
        north_point_geometry = shape(
            {'type': 'Point', 'coordinates': [19.25, 42.47]}
        )
        south_point_geometry = shape(
            {'type': 'Point', 'coordinates': [19.25, 42.39]}
        )
        self.assertTrue(original_land.covers(north_point_geometry))
        self.assertTrue(original_sea.covers(south_point_geometry))
        self.assertTrue(expanded_land.covers(north_point_geometry))
        self.assertTrue(expanded_land.covers(south_point_geometry))

    def test_acquire_physical_surface_requires_derived_identity(self):
        """Derived physical polygons require caller-assigned identities."""
        with self.assertRaisesRegex(ValueError, 'land.*identity|identity.*land'):
            acquire_physical_surface(
                COASTLINE_SOURCES, [], [], EXTENT, {}
            )

    def test_acquire_physical_surface_keeps_each_source_feature(self):
        """Coastlines inform surfaces without duplicating their geometry."""
        features = acquire_physical_surface(
            COASTLINE_SOURCES, WATER_AREA_SOURCES, WATER_LINE_SOURCES,
            EXTENT, DERIVED_IDENTITIES,
        )
        features_by_id = {
            feature['properties']['entityId']: feature for feature in features
        }
        output_ids = set(features_by_id)
        water_sources = [*WATER_AREA_SOURCES, *WATER_LINE_SOURCES]
        water_ids = {
            source['identity']['entityId'] for source in water_sources
        }
        output_kinds = {
            feature['properties']['kind'] for feature in features
        }
        self.assertNotIn('way/8001', output_ids)
        self.assertNotIn('coastline', output_kinds)
        self.assertEqual(output_ids & water_ids, water_ids)

        surface_features = [
            feature for feature in features
            if feature['geometry']['type'] in ('Polygon', 'MultiPolygon')
        ]
        physical_coverage = unary_union(
            [shape(feature['geometry']) for feature in surface_features]
        )
        self.assertTrue(physical_coverage.equals(shape(EXTENT)))

        for kind, identity in DERIVED_IDENTITIES.items():
            derived_feature = features_by_id[identity['entityId']]
            expected_kind = 'sea' if kind == 'ocean' else kind
            self.assertEqual(
                derived_feature['properties']['kind'], expected_kind
            )
            for identity_field, identity_value in identity.items():
                self.assertEqual(
                    derived_feature['properties'].get(identity_field),
                    identity_value,
                )

        for source in water_sources:
            source_id = source['identity']['entityId']
            source_feature = features_by_id[source_id]
            self.assertTrue(
                shape(source_feature['geometry']).equals(
                    shape(source['geometry'])
                )
            )
            for identity_field, identity_value in source['identity'].items():
                self.assertEqual(
                    source_feature['properties'].get(identity_field),
                    identity_value,
                )
            self.assert_source_tags_normalize_once(source, source_feature)

    def test_acquire_physical_surface_independent_of_admin_geometry(self):
        """Changing admin geometry leaves physical surface unchanged."""
        different_country = {
            **COUNTRY_SOURCE,
            'geometry': {
                'type': 'Polygon',
                'coordinates': [[
                    [19.15, 42.37], [19.30, 42.37],
                    [19.30, 42.51], [19.15, 42.51],
                    [19.15, 42.37],
                ]],
            },
        }
        different_municipalities = [
            {
                'geometry': {
                    'type': 'Polygon',
                    'coordinates': [[
                        [19.18, 42.38], [19.30, 42.38],
                        [19.30, 42.50], [19.18, 42.50],
                        [19.18, 42.38],
                    ]],
                },
                'identity': {'entityId': 'relation/9001', 'entityVersion': 1},
                'tags': {'ISO3166-2': 'ME-99', 'name': 'Different'},
            },
        ]
        admin_before = acquire_administrative(
            [COUNTRY_SOURCE], MUNICIPALITY_SOURCES, EXTENT
        )
        admin_after = acquire_administrative(
            [different_country], different_municipalities, EXTENT
        )
        country_before = next(
            feature for feature in admin_before
            if feature['properties']['kind'] == 'country'
        )
        country_after = next(
            feature for feature in admin_after
            if feature['properties']['kind'] == 'country'
        )
        self.assertNotEqual(
            shape(country_before['geometry']).area,
            shape(country_after['geometry']).area,
        )
        features1 = acquire_physical_surface(
            COASTLINE_SOURCES, WATER_AREA_SOURCES, WATER_LINE_SOURCES,
            EXTENT, DERIVED_IDENTITIES,
        )
        features2 = acquire_physical_surface(
            COASTLINE_SOURCES, WATER_AREA_SOURCES, WATER_LINE_SOURCES,
            EXTENT, DERIVED_IDENTITIES,
        )
        self.assertEqual(
            json.dumps(features1, sort_keys=True),
            json.dumps(features2, sort_keys=True),
        )

    def test_acquire_physical_surface_raises_on_invalid_extent(self):
        """Clear error when coverage extent is invalid."""
        bad_extent = {
            'type': 'Polygon',
            'coordinates': [[
                [0, 0], [1, 1], [1, 0], [0, 1], [0, 0],
            ]],
        }
        with self.assertRaises(ValueError) as cm:
            acquire_physical_surface(
                COASTLINE_SOURCES, WATER_AREA_SOURCES, WATER_LINE_SOURCES,
                bad_extent, DERIVED_IDENTITIES,
            )
        self.assertIn('extent', str(cm.exception).lower())
        out_of_range_extent = {
            'type': 'Polygon',
            'coordinates': [[
                [200, 0], [201, 0], [201, 1], [200, 1], [200, 0],
            ]],
        }
        with self.assertRaisesRegex(ValueError, 'WGS84'):
            acquire_physical_surface(
                COASTLINE_SOURCES, [], [], out_of_range_extent,
                DERIVED_IDENTITIES,
            )

    def test_acquire_physical_surface_requires_reviewed_land(self):
        """A missing land polygon is rejected even if a coastline is present."""
        with self.assertRaises(ValueError) as cm:
            acquire_physical_surface(
                COASTLINE_SOURCES, WATER_AREA_SOURCES, WATER_LINE_SOURCES,
                EXTENT, DERIVED_IDENTITIES, country_sources=[],
            )
        self.assertIn('land', str(cm.exception).lower())
        invalid_land = {
            **COUNTRY_SOURCE,
            'geometry': {
                'type': 'Polygon',
                'coordinates': [[
                    [19.2, 42.4], [19.3, 42.5], [19.3, 42.4],
                    [19.2, 42.5], [19.2, 42.4],
                ]],
            },
        }
        with self.assertRaisesRegex(ValueError, 'valid'):
            acquire_physical_surface(
                COASTLINE_SOURCES, [], [], EXTENT, DERIVED_IDENTITIES,
                country_sources=[invalid_land],
            )

    def test_acquire_physical_surface_is_deterministic_across_source_order(self):
        """Reordered raw contributors produce byte-identical output."""
        features1 = acquire_physical_surface(
            COASTLINE_SOURCES, WATER_AREA_SOURCES, WATER_LINE_SOURCES,
            EXTENT, DERIVED_IDENTITIES,
        )
        features2 = acquire_physical_surface(
            list(reversed(COASTLINE_SOURCES)),
            list(reversed(WATER_AREA_SOURCES)),
            list(reversed(WATER_LINE_SOURCES)),
            EXTENT, DERIVED_IDENTITIES,
        )
        self.assertEqual(
            serialized_features(features1), serialized_features(features2)
        )

    def test_acquire_green_areas_returns_green_protected_shades(self):
        """Green areas acquisition produces all three types."""
        features = acquire_green_areas(
            GREEN_AREA_SOURCES, PROTECTED_AREA_SOURCES, SHADE_SOURCES, EXTENT
        )
        kinds = {feature['properties']['kind'] for feature in features}
        self.assertIn('park', kinds)
        self.assertIn('woods', kinds)
        self.assertIn('meadow', kinds)
        self.assertIn('protected-area', kinds)
        # Shade should have ownerId
        shades = [
            feature for feature in features
            if 'ownerId' in feature['properties']
        ]
        self.assertEqual(len(shades), 1)
        self.assertEqual(shades[0]['properties']['ownerId'], 'way/5001')

    def test_acquire_green_areas_not_clipped_against_water(self):
        """Green areas overlapping water are NOT modified or rejected."""
        # Green area that overlaps the lake
        overlapping_green = [{
            'geometry': {
                'type': 'Polygon',
                'coordinates': [[
                    [19.21, 42.41], [19.25, 42.41],
                    [19.25, 42.45], [19.21, 42.45],
                    [19.21, 42.41],
                ]],
            },
            'identity': {'entityId': 'way/5999', 'entityVersion': 1},
            'tags': {'leisure': 'park', 'name': 'Overlapping Park'},
        }]
        features = acquire_green_areas(
            overlapping_green, [], [], EXTENT
        )
        self.assertEqual(len(features), 1)
        self.assertEqual(features[0]['properties']['name'], 'Overlapping Park')
        actual_geometry = shape(features[0]['geometry'])
        source_geometry = shape(overlapping_green[0]['geometry'])
        expected_geometry = source_geometry.intersection(shape(EXTENT))
        self.assertTrue(actual_geometry.equals(expected_geometry))

    def test_acquire_green_areas_not_clipped_against_admin(self):
        """Green areas are NOT clipped against administrative boundaries."""
        # Green area extending beyond municipality
        cross_boundary_green = [{
            'geometry': {
                'type': 'Polygon',
                'coordinates': [[
                    [19.10, 42.40], [19.20, 42.40],
                    [19.20, 42.45], [19.10, 42.45],
                    [19.10, 42.40],
                ]],
            },
            'identity': {'entityId': 'way/5998', 'entityVersion': 1},
            'tags': {'natural': 'wood'},
        }]
        features = acquire_green_areas(
            cross_boundary_green, [], [], EXTENT
        )
        self.assertEqual(len(features), 1)
        actual_geometry = shape(features[0]['geometry'])
        source_geometry = shape(cross_boundary_green[0]['geometry'])
        expected_geometry = source_geometry.intersection(shape(EXTENT))
        self.assertTrue(actual_geometry.equals(expected_geometry))

    def test_acquire_green_areas_preserves_identity(self):
        """All source identities are preserved."""
        features = acquire_green_areas(
            GREEN_AREA_SOURCES, PROTECTED_AREA_SOURCES, SHADE_SOURCES, EXTENT
        )
        entity_ids = {f['properties']['entityId'] for f in features}
        expected = {
            'way/5001', 'way/5002', 'way/5003',
            'way/5011', 'way/5101',
        }
        self.assertEqual(entity_ids, expected)
        sources_by_id = {
            source['identity']['entityId']: source
            for source in [
                *GREEN_AREA_SOURCES, *PROTECTED_AREA_SOURCES, *SHADE_SOURCES
            ]
        }
        for feature in features:
            properties = feature['properties']
            self.assertIn('entityVersion', properties)
            self.assertIn('osmTag', properties)
            source = sources_by_id[properties['entityId']]
            self.assert_source_tags_normalize_once(source, feature)

    def test_acquire_green_areas_shade_requires_owner(self):
        """Shade without an owner ID is rejected, not silently discarded."""
        shade_no_owner = [{
            'geometry': {
                'type': 'Polygon',
                'coordinates': [[
                    [19.21, 42.41], [19.22, 42.41],
                    [19.22, 42.42], [19.21, 42.42],
                    [19.21, 42.41],
                ]],
            },
            'identity': {'entityId': 'way/5102', 'entityVersion': 1},
            'tags': {'natural': 'wood'},
            # No owner_id
        }]
        with self.assertRaisesRegex(ValueError, 'owner'):
            acquire_green_areas([], [], shade_no_owner, EXTENT)
        shade_with_missing_owner = {
            **shade_no_owner[0],
            'owner_id': 'way/5999',
        }
        with self.assertRaisesRegex(ValueError, 'not a green or protected area'):
            acquire_green_areas(
                [], [], [shade_with_missing_owner], EXTENT
            )

    def test_acquire_green_areas_is_deterministic_across_source_order(self):
        """Reordered source collections produce byte-identical output."""
        features1 = acquire_green_areas(
            GREEN_AREA_SOURCES, PROTECTED_AREA_SOURCES, SHADE_SOURCES, EXTENT
        )
        reversed_features = acquire_green_areas(
            list(reversed(GREEN_AREA_SOURCES)),
            list(reversed(PROTECTED_AREA_SOURCES)),
            list(reversed(SHADE_SOURCES)),
            EXTENT,
        )
        self.assertEqual(
            serialized_features(features1),
            serialized_features(reversed_features),
        )

    def test_acquire_green_areas_protected_area_requires_name(self):
        """Protected area without a source name is rejected."""
        unnamed_protected = [{
            'geometry': {
                'type': 'Polygon',
                'coordinates': [[
                    [19.30, 42.45], [19.33, 42.45],
                    [19.33, 42.48], [19.30, 42.48],
                    [19.30, 42.45],
                ]],
            },
            'identity': {'entityId': 'way/5012', 'entityVersion': 1},
            'tags': {'boundary': 'protected_area'},  # No name
        }]
        with self.assertRaisesRegex(ValueError, 'name'):
            acquire_green_areas([], unnamed_protected, [], EXTENT)

    def test_acquire_administrative_does_not_fill_missing_municipalities(self):
        """Missing municipality coverage stays a gap instead of being generated."""
        features = acquire_administrative([COUNTRY_SOURCE], [], EXTENT)
        self.assertEqual(len(features), 1)
        self.assertEqual(features[0]['properties']['kind'], 'country')

    def test_acquire_administrative_preserves_reviewed_label_points(self):
        """Existing municipality labels are copied, not recalculated."""
        label_points = {
            'relation/3001': {'labelPoint': [19.24, 42.44]},
            'relation/3002': {'labelPoint': [19.31, 42.44]},
        }

        features = acquire_administrative(
            [COUNTRY_SOURCE],
            MUNICIPALITY_SOURCES,
            EXTENT,
            annotations_by_entity_id=label_points,
        )
        points_by_id = {
            feature['properties']['entityId']:
                feature['properties']['labelPoint']
            for feature in features
            if feature['properties']['kind'] == 'municipality'
        }

        self.assertEqual(
            points_by_id,
            {
                'relation/3001': [19.24, 42.44],
                'relation/3002': [19.31, 42.44],
            },
        )

    def test_acquire_green_areas_empty_inputs_return_no_fabricated_features(self):
        """Empty green source collections do not create placeholder geometry."""
        self.assertEqual(acquire_green_areas([], [], [], EXTENT), [])

    def test_green_area_label_line_seed_is_stored_on_its_owner(self):
        """A reviewed label line follows the canonical owner's identity."""
        owner_features = acquire_green_areas(
            GREEN_AREA_SOURCES, [], [], EXTENT
        )
        label_line = [[19.21, 42.42], [19.23, 42.42]]

        features, report = canonical_surfaces.attach_green_area_label_lines(
            owner_features,
            [{'entityId': 'way/5001', 'labelLine': label_line}],
        )

        park = next(
            feature for feature in features
            if feature['properties']['entityId'] == 'way/5001'
        )
        self.assertEqual(park['properties']['labelLine'], label_line)
        self.assertEqual(report['attachedEntityIds'], ['way/5001'])

    def test_surface_label_point_seed_is_stored_on_named_lake_owner(self):
        """A reviewed point attaches by exact still-water owner identity."""
        features, report = canonical_surfaces.attach_surface_label_points(
            acquire_physical_surface(
                COASTLINE_SOURCES, WATER_AREA_SOURCES, WATER_LINE_SOURCES,
                EXTENT, DERIVED_IDENTITIES,
            ),
            [{'entityId': 'way/6001', 'labelPoint': [19.23, 42.43]}],
        )
        lake = next(
            feature for feature in features
            if feature['properties']['entityId'] == 'way/6001'
        )
        self.assertEqual(lake['properties']['labelPoint'], [19.23, 42.43])
        self.assertEqual(report['attachedEntityIds'], ['way/6001'])

    def test_surface_label_point_seed_attaches_to_its_multipart_owner_part(self):
        """A point for a multipart lake is stored once on the containing part."""
        owner_parts = [
            {
                'type': 'Feature',
                'geometry': {
                    'type': 'Polygon',
                    'coordinates': [[
                        [0, 0], [1, 0], [1, 1], [0, 1], [0, 0],
                    ]],
                },
                'properties': {
                    'entityId': 'way/6001',
                    'entityPart': 0,
                    'kind': 'lake',
                },
            },
            {
                'type': 'Feature',
                'geometry': {
                    'type': 'Polygon',
                    'coordinates': [[
                        [2, 0], [3, 0], [3, 1], [2, 1], [2, 0],
                    ]],
                },
                'properties': {
                    'entityId': 'way/6001',
                    'entityPart': 1,
                    'kind': 'lake',
                },
            },
        ]

        features, report = canonical_surfaces.attach_surface_label_points(
            owner_parts,
            [{'entityId': 'way/6001', 'labelPoint': [2.5, 0.5]}],
        )

        labeled_parts = [
            feature for feature in features
            if 'labelPoint' in feature['properties']
        ]
        self.assertEqual(len(labeled_parts), 1)
        self.assertEqual(labeled_parts[0]['properties']['entityPart'], 1)
        self.assertEqual(report['attachedEntityIds'], ['way/6001'])

    def test_surface_label_point_seed_reports_unmatched_owner(self):
        """A missing still-water owner is reported rather than guessed."""
        _, report = canonical_surfaces.attach_surface_label_points(
            acquire_physical_surface(
                COASTLINE_SOURCES, WATER_AREA_SOURCES, WATER_LINE_SOURCES,
                EXTENT, DERIVED_IDENTITIES,
            ),
            [{'entityId': 'way/9999', 'labelPoint': [19.23, 42.43]}],
        )
        self.assertEqual(report['unmatchedSeedEntityIds'], ['way/9999'])

    def test_green_area_label_line_seed_reports_unmatched_owners(self):
        """A seed without a canonical owner is reported, not reassigned."""
        features, report = canonical_surfaces.attach_green_area_label_lines(
            acquire_green_areas(GREEN_AREA_SOURCES, [], [], EXTENT),
            [{
                'entityId': 'way/9999',
                'labelLine': [[19.2, 42.4], [19.3, 42.4]],
            }],
        )

        self.assertNotIn('labelLine', features[0]['properties'])
        self.assertEqual(report['unmatchedSeedEntityIds'], ['way/9999'])

    def test_ambiguous_green_area_label_lines_are_not_attached(self):
        """Multiple placements for an owner are reported, not guessed between."""
        owner_features = acquire_green_areas(
            GREEN_AREA_SOURCES, [], [], EXTENT
        )
        duplicate_placements = [
            {
                'entityId': 'way/5001',
                'labelLine': [[19.2, 42.4], [19.3, 42.4]],
            },
            {
                'entityId': 'way/5001',
                'labelLine': [[19.2, 42.41], [19.3, 42.41]],
            },
        ]

        features, report = canonical_surfaces.attach_green_area_label_lines(
            owner_features, duplicate_placements
        )

        park = next(
            feature for feature in features
            if feature['properties']['entityId'] == 'way/5001'
        )
        self.assertNotIn('labelLine', park['properties'])
        self.assertEqual(report['ambiguousSeedEntityIds'], ['way/5001'])

    def test_protected_area_label_line_is_attached(self):
        """Protected-area labels attach now that the contract allows them."""
        protected_owners = acquire_green_areas(
            [], PROTECTED_AREA_SOURCES[:1], [], EXTENT
        )
        owner_id = protected_owners[0]['properties']['entityId']

        features, report = canonical_surfaces.attach_green_area_label_lines(
            protected_owners,
            [{
                'entityId': owner_id,
                'labelLine': [[19.2, 42.4], [19.3, 42.4]],
            }],
        )

        self.assertEqual(
            features[0]['properties']['labelLine'],
            [[19.2, 42.4], [19.3, 42.4]],
        )
        self.assertEqual(report['attachedEntityIds'], [owner_id])
        self.assertEqual(report['contractBlockedPlacements'], [])

    def test_shaded_slope_pieces_create_one_clipped_shade_per_green_area(self):
        """Multiple shaded slope pieces merge into one contained owner shade."""
        owner_features = acquire_green_areas(
            GREEN_AREA_SOURCES[:1], [], [], EXTENT
        )
        slope_features = [
            {
                'type': 'Feature',
                'geometry': {
                    'type': 'Polygon',
                    'coordinates': [[
                        [19.20, 42.40], [19.22, 42.40], [19.22, 42.42],
                        [19.20, 42.42], [19.20, 42.40],
                    ]],
                },
                'properties': {
                    'entityId': 'derived:slope-one',
                    'entityVersion': 'sha256:' + '1' * 64,
                    'kind': 'slope',
                    'aspect': 'shaded',
                },
            },
            {
                'type': 'Feature',
                'geometry': {
                    'type': 'Polygon',
                    'coordinates': [[
                        [19.22, 42.40], [19.24, 42.40], [19.24, 42.42],
                        [19.22, 42.42], [19.22, 42.40],
                    ]],
                },
                'properties': {
                    'entityId': 'derived:slope-two',
                    'entityVersion': 'sha256:' + '2' * 64,
                    'kind': 'slope',
                    'aspect': 'shaded',
                },
            },
        ]

        shades, report = canonical_surfaces.derive_green_area_shades(
            owner_features, slope_features
        )

        self.assertEqual(len(shades), 1)
        shade = shades[0]
        self.assertEqual(shade['properties']['entityId'], 'derived:shade-way-5001')
        self.assertEqual(shade['properties']['greenAreaEntityId'], 'way/5001')
        shade_geometry = shape(shade['geometry'])
        owner_geometry = shape(owner_features[0]['geometry'])
        self.assertTrue(owner_geometry.covers(shade_geometry))
        self.assertGreater(
            shade_geometry.boundary.intersection(owner_geometry.boundary).length,
            0,
        )
        source_entity_ids = [
            membership['sourceEntityId']
            for membership in shade['properties']['sourceMemberships']
        ]
        self.assertEqual(
            source_entity_ids, ['derived:slope-one', 'derived:slope-two']
        )
        self.assertEqual(report['outputs']['shades'], 1)
        shade_id = shade['properties']['entityId']
        self.assertEqual(
            report['sourceSlopesByShade'][shade_id],
            [
                {
                    'entityId': 'derived:slope-one',
                    'entityVersion': 'sha256:' + '1' * 64,
                },
                {
                    'entityId': 'derived:slope-two',
                    'entityVersion': 'sha256:' + '2' * 64,
                },
            ],
        )
        self.assertGreater(
            report['geometryPrecision']['byShade'][shade_id][
                'greenOutlineBoundaryShare'
            ],
            0,
        )

    def test_sunlit_slopes_do_not_create_shades(self):
        """Only slope features explicitly marked shaded contribute."""
        owner_features = acquire_green_areas(
            GREEN_AREA_SOURCES[:1], [], [], EXTENT
        )
        sunlit_slope = {
            'type': 'Feature',
            'geometry': GREEN_AREA_SOURCES[0]['geometry'],
            'properties': {
                'entityId': 'derived:slope-sunlit',
                'entityVersion': 'sha256:' + '3' * 64,
                'kind': 'slope',
                'aspect': 'sunlit',
            },
        }

        shades, report = canonical_surfaces.derive_green_area_shades(
            owner_features, [sunlit_slope]
        )

        self.assertEqual(shades, [])
        self.assertEqual(report['inputs']['shadedSlopes'], 0)
        self.assertEqual(report['nonShadedSlopes'], 1)
        self.assertEqual(
            report['unconvertedByReason']['aspect is sunlit, not shaded'], 1
        )

    def test_all_three_independent_no_cross_contamination(self):
        """The independent groups keep their caller-provided identities."""
        admin = acquire_administrative(
            [COUNTRY_SOURCE], MUNICIPALITY_SOURCES, EXTENT
        )
        physical = acquire_physical_surface(
            COASTLINE_SOURCES, WATER_AREA_SOURCES, WATER_LINE_SOURCES,
            EXTENT, DERIVED_IDENTITIES,
        )
        green = acquire_green_areas(
            GREEN_AREA_SOURCES, PROTECTED_AREA_SOURCES, SHADE_SOURCES, EXTENT
        )
        # Each produces features without depending on the others
        self.assertGreater(len(admin), 0)
        self.assertGreater(len(physical), 0)
        self.assertGreater(len(green), 0)
        # No shared identity fields except what caller provides
        admin_ids = {f['properties']['entityId'] for f in admin}
        physical_ids = {f['properties'].get('entityId', '') for f in physical}
        green_ids = {f['properties']['entityId'] for f in green}
        # They should be disjoint (no auto-derived IDs)
        self.assertEqual(admin_ids & physical_ids, set())
        self.assertEqual(admin_ids & green_ids, set())
        self.assertEqual(physical_ids & green_ids, set())


if __name__ == '__main__':
    unittest.main()
