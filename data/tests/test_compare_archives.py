"""Tests for canonical archive comparison across tile zooms."""

import gzip
import hashlib
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import write

COMPARE_SCRIPT = Path(__file__).resolve().parents[1] / 'tools/compare-archives.py'
COMPARE_SPEC = importlib.util.spec_from_file_location('compare_archives', COMPARE_SCRIPT)
compare_archives = importlib.util.module_from_spec(COMPARE_SPEC)
COMPARE_SPEC.loader.exec_module(compare_archives)


def encode_varint(value):
    """Encode a non-negative protobuf varint for the tiny MVT fixture."""
    encoded = bytearray()
    while value > 0x7f:
        encoded.append((value & 0x7f) | 0x80)
        value >>= 7
    encoded.append(value)
    return bytes(encoded)


def encode_length_delimited(field_number, value):
    """Encode one protobuf length-delimited field."""
    field_key = (field_number << 3) | 2
    return encode_varint(field_key) + encode_varint(len(value)) + value


def encode_varint_field(field_number, value):
    """Encode one protobuf varint field."""
    field_key = field_number << 3
    return encode_varint(field_key) + encode_varint(value)


def encode_layer(name, feature_count):
    """Build a minimal valid MVT layer with point feature records."""
    name_field = encode_length_delimited(1, name.encode('utf-8'))
    point_geometry = encode_varint_field(3, 1) + encode_length_delimited(4, b'\x09\x00\x00')
    feature_fields = [encode_length_delimited(2, point_geometry) for _ in range(feature_count)]
    extent_field = encode_varint_field(5, 4096)
    version_field = encode_varint_field(15, 2)
    return b''.join([name_field, *feature_fields, extent_field, version_field])


def encode_tile(layers):
    """Build a vector tile with its repeated layer field."""
    return b''.join(encode_length_delimited(3, layer) for layer in layers)


def write_release(directory, tiles, layer_names):
    """Write a small gzip-compressed PMTiles archive and matching release metadata."""
    archive_path = directory / 'fixture.pmtiles'
    with write(str(archive_path)) as writer:
        for zoom, x, y, tile in tiles:
            tile_id = zxy_to_tileid(zoom, x, y)
            writer.write_tile(tile_id, gzip.compress(tile, mtime=0))
        writer.finalize(
            {
                'tile_compression': Compression.GZIP,
                'tile_type': TileType.MVT,
                'min_zoom': 0,
                'max_zoom': 1,
                'min_lon_e7': 0,
                'min_lat_e7': 0,
                'max_lon_e7': 10000000,
                'max_lat_e7': 10000000,
                'center_zoom': 1,
                'center_lon_e7': 5000000,
                'center_lat_e7': 5000000,
            },
            {
                'name': 'Fixture',
                'description': 'Two-tile fixture',
                'attribution': 'Fixture attribution',
                'vector_layers': [{'id': name} for name in layer_names],
            },
        )

    archive_bytes = archive_path.read_bytes()
    release_path = directory / 'release.json'
    release_path.write_text(
        json.dumps({
            'archive': {
                'file': archive_path.name,
                'sha256': hashlib.sha256(archive_bytes).hexdigest(),
                'bytes': len(archive_bytes),
            }
        }),
        encoding='utf-8',
    )
    return release_path


class CompareArchivesTests(unittest.TestCase):
    def test_counts_exact_features_and_encoded_layer_bytes_by_zoom(self):
        first_roads_layer = encode_length_delimited(3, encode_layer('roads', 2))
        second_roads_layer = encode_length_delimited(3, encode_layer('roads', 1))
        second_water_layer = encode_length_delimited(3, encode_layer('water', 1))
        tiles = [
            (0, 0, 0, encode_tile([encode_layer('roads', 2)])),
            (1, 0, 0, encode_tile([encode_layer('roads', 1), encode_layer('water', 1)])),
        ]

        with tempfile.TemporaryDirectory() as temporary_directory:
            directory = Path(temporary_directory)
            release_path = write_release(directory, tiles, ['roads', 'water'])

            result = compare_archives.count_archive_layers(release_path)

        self.assertEqual(result['layers']['roads']['featuresByZoom'], {'0': 2, '1': 1})
        self.assertEqual(
            result['layers']['roads']['bytesByZoom'],
            {'0': len(first_roads_layer), '1': len(second_roads_layer)},
        )
        self.assertEqual(result['layers']['water']['featuresByZoom'], {'1': 1})
        self.assertEqual(result['layers']['water']['bytesByZoom'], {'1': len(second_water_layer)})

    def test_rejects_a_tile_layer_absent_from_tilejson(self):
        tiles = [(0, 0, 0, encode_tile([encode_layer('water', 1)]))]

        with tempfile.TemporaryDirectory() as temporary_directory:
            directory = Path(temporary_directory)
            release_path = write_release(directory, tiles, ['roads'])

            with self.assertRaisesRegex(ValueError, 'tile layer water is absent from TileJSON metadata'):
                compare_archives.count_archive_layers(release_path)


if __name__ == '__main__':
    unittest.main()
