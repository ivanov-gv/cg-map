"""Tests for deterministic PMTiles packaging."""

import gzip
import hashlib
import json
import random
import sys
import tempfile
import unittest
from contextlib import redirect_stderr
from io import StringIO
from pathlib import Path
from unittest.mock import patch

from data.tools.pack import normalize_archive_gzip_timestamps, pack_archive, parse_arguments
from pmtiles.tile import (
    Compression,
    TileType,
    deserialize_directory,
    deserialize_header,
)
from pmtiles.writer import write

LEAF_DIRECTORY_TILE_COUNT = 10_000
LEAF_DIRECTORY_TILE_ID_LIMIT = 300_000_000
PMTILES_HEADER_SIZE = 127


class PackTests(unittest.TestCase):
    def test_requires_canonical_archive_metadata(self):
        with patch.object(sys, 'argv', ['pack.py']), redirect_stderr(StringIO()):
            with self.assertRaises(SystemExit) as error:
                parse_arguments()

        self.assertEqual(error.exception.code, 2)

    def test_normalizes_gzip_timestamps_in_leaf_directories(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            archive_path = Path(temporary_directory) / 'fixture.pmtiles'
            original_compress = gzip.compress
            next_default_timestamp = 1

            def compress_with_varying_default_timestamp(data, *args, **kwargs):
                nonlocal next_default_timestamp
                if 'mtime' not in kwargs:
                    kwargs['mtime'] = next_default_timestamp
                    next_default_timestamp += 1
                return original_compress(data, *args, **kwargs)

            tile_id_generator = random.Random(713)
            sampled_tile_ids = tile_id_generator.sample(
                range(LEAF_DIRECTORY_TILE_ID_LIMIT),
                LEAF_DIRECTORY_TILE_COUNT,
            )
            tile_ids = sorted(sampled_tile_ids)
            with patch('gzip.compress', side_effect=compress_with_varying_default_timestamp):
                with write(str(archive_path)) as writer:
                    for tile_id in tile_ids:
                        tile_hash = hashlib.sha256(tile_id.to_bytes(4, 'little')).digest()
                        tile_length = tile_id % len(tile_hash) + 1
                        tile_bytes = tile_hash[:tile_length]
                        writer.write_tile(tile_id, gzip.compress(tile_bytes, mtime=0))
                    writer.finalize(
                        {
                            'tile_compression': Compression.GZIP,
                            'tile_type': TileType.MVT,
                            'min_zoom': 0,
                            'max_zoom': 14,
                            'min_lon_e7': 0,
                            'min_lat_e7': 0,
                            'max_lon_e7': 10000000,
                            'max_lat_e7': 10000000,
                            'center_zoom': 1,
                            'center_lon_e7': 5000000,
                            'center_lat_e7': 5000000,
                        },
                        {'name': 'Fixture'},
                    )

            normalize_archive_gzip_timestamps(archive_path)

            with archive_path.open('rb') as archive_file:
                header = deserialize_header(archive_file.read(PMTILES_HEADER_SIZE))
                self.assertGreater(header['leaf_directory_length'], 0)
                archive_file.seek(header['root_offset'])
                root_bytes = archive_file.read(header['root_length'])
                leaf_entries = [
                    entry for entry in deserialize_directory(root_bytes) if entry.run_length == 0
                ]
                self.assertTrue(leaf_entries)

                for entry in leaf_entries:
                    leaf_offset = header['leaf_directory_offset'] + entry.offset
                    archive_file.seek(leaf_offset + 4)
                    self.assertEqual(archive_file.read(4), b'\x00' * 4)

    def test_metadata_gzip_timestamp_does_not_change_archive_bytes(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            directory = Path(temporary_directory)
            tiles_directory = directory / 'tiles'
            tiles_directory.mkdir()
            (tiles_directory / 'tiles.json').write_text(
                json.dumps([{'z': 0, 'x': 0, 'y': 0, 'file': '0-0-0.pbf'}]),
                encoding='utf-8',
            )
            (tiles_directory / 'layer-metadata.json').write_text(
                json.dumps({'vector_layers': []}),
                encoding='utf-8',
            )
            (tiles_directory / '0-0-0.pbf').write_bytes(b'tile')
            metadata_path = directory / 'archive-metadata.json'
            metadata_path.write_text(
                json.dumps({'description': 'Fixture', 'attribution': 'Fixture attribution'}),
                encoding='utf-8',
            )
            first_archive = directory / 'first.pmtiles'
            second_archive = directory / 'second.pmtiles'

            original_compress = gzip.compress
            next_default_timestamp = 1

            def compress_with_varying_default_timestamp(data, *args, **kwargs):
                nonlocal next_default_timestamp
                if 'mtime' not in kwargs:
                    kwargs['mtime'] = next_default_timestamp
                    next_default_timestamp += 1
                return original_compress(data, *args, **kwargs)

            with patch('gzip.compress', side_effect=compress_with_varying_default_timestamp):
                pack_archive(tiles_directory, first_archive, metadata_path)
                pack_archive(tiles_directory, second_archive, metadata_path)

            self.assertEqual(first_archive.read_bytes(), second_archive.read_bytes())


if __name__ == '__main__':
    unittest.main()