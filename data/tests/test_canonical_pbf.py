"""Fixture tests for canonical OSM PBF source collection."""

import tempfile
import unittest
from pathlib import Path

import osmium
from osmium.osm.mutable import Node, Way
from shapely.geometry import shape

from data.tools.osm_extract.canonical_pbf import (
    collect_pbf_sources,
    pbf_coverage_extent,
)


def write_source_fixture(pbf_path):
    """Write a small PBF with line and area source roles."""
    header = osmium.io.Header()
    header.add_box(osmium.osm.Box(19, 42, 20, 43))
    with osmium.SimpleWriter(str(pbf_path), header=header) as writer:
        node_locations = {
            1: (19.1, 42.1),
            2: (19.2, 42.1),
            3: (19.2, 42.2),
            4: (19.1, 42.2),
        }
        for node_id, location in node_locations.items():
            writer.add_node(Node(
                id=node_id, version=1, location=location
            ))
        source_ways = (
            Way(
                id=100,
                version=2,
                nodes=[1, 2],
                tags={'natural': 'coastline'},
            ),
            Way(
                id=101,
                version=3,
                nodes=[2, 3],
                tags={'waterway': 'stream'},
            ),
            Way(
                id=102,
                version=4,
                nodes=[1, 2, 3, 4, 1],
                tags={
                    'natural': 'water', 'water': 'lake',
                    'name': 'Fixture Lake',
                },
            ),
            Way(
                id=103,
                version=5,
                nodes=[1, 2, 3, 4, 1],
                tags={'leisure': 'park', 'name': 'Fixture Park'},
            ),
        )
        for way in source_ways:
            writer.add_way(way)


class CanonicalPbfTests(unittest.TestCase):
    def test_collects_classified_pbf_sources_and_header_extent(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            pbf_path = Path(temporary_directory) / 'sources.osm.pbf'
            write_source_fixture(pbf_path)

            sources = collect_pbf_sources(pbf_path)
            extent = shape(pbf_coverage_extent(pbf_path))

        self.assertEqual((19, 42, 20, 43), extent.bounds)
        self.assertEqual(
            ['way/100'],
            [source['identity']['entityId'] for source in sources['coastline_sources']],
        )
        self.assertEqual(
            [(19.1, 42.1), (19.2, 42.1)],
            sources['coastline_sources'][0]['geometry']['coordinates'],
        )
        self.assertEqual(
            ['way/101'],
            [source['identity']['entityId'] for source in sources['water_line_sources']],
        )
        self.assertEqual(
            ['way/102'],
            [source['identity']['entityId'] for source in sources['water_area_sources']],
        )
        self.assertEqual(
            ['way/103'],
            [source['identity']['entityId'] for source in sources['green_area_sources']],
        )
        self.assertEqual([], sources['geometry_problems'])
        self.assertEqual([], sources['classification_problems'])