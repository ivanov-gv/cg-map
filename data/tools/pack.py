"""Package the reviewed tiles as the current PMTiles archive."""

import argparse
import gzip
import json
from pathlib import Path

from pmtiles.tile import (
    Compression,
    TileType,
    deserialize_directory,
    deserialize_header,
    zxy_to_tileid,
)
from pmtiles.writer import write

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_TILES_DIRECTORY = ROOT / '.build/tiles'
DEFAULT_ARCHIVE_PATH = ROOT / 'data/artifacts/montenegro.pmtiles'
DEFAULT_PROVENANCE_PATH = ROOT / 'data/sources/provenance.json'
ATTRIBUTION_DEFINITIONS_PATH = ROOT / 'data/tools/archive-attribution.json'
MIN_ZOOM = 0
MAX_ZOOM = 17
MIN_LONGITUDE_E7 = 183500000
MIN_LATITUDE_E7 = 417500000
MAX_LONGITUDE_E7 = 204000000
MAX_LATITUDE_E7 = 436000000
CENTER_ZOOM = 14
CENTER_LONGITUDE_E7 = 192600000
CENTER_LATITUDE_E7 = 424370000
PMTILES_HEADER_SIZE = 127
GZIP_HEADER_SIZE = 10
GZIP_TIMESTAMP_OFFSET = 4
GZIP_TIMESTAMP_SIZE = 4
GZIP_TIMESTAMP_END = GZIP_TIMESTAMP_OFFSET + GZIP_TIMESTAMP_SIZE
ZERO_GZIP_TIMESTAMP = b'\x00' * GZIP_TIMESTAMP_SIZE


def read_provenance(path=DEFAULT_PROVENANCE_PATH):
    """Read the reviewed snapshot date, coverage and relief licence for the archive header."""
    return json.loads(path.read_text(encoding='utf-8'))


def read_layer_metadata(tiles_directory):
    """Read the layer table emitted by build-tiles from its single shared definition."""
    path = tiles_directory / 'layer-metadata.json'
    return json.loads(path.read_text(encoding='utf-8'))


def archive_description(provenance):
    """Describe the source snapshot and the DEM behind the relief layers."""
    snapshot_day = provenance['upstream_snapshot'][:10]
    relief_source = provenance['relief']['sources']['contour']
    return f"{provenance['coverage']} OSM {snapshot_day}. Relief: {relief_source}."


def archive_attribution(provenance):
    """Read the legacy archive's shared attribution set and required notices from provenance."""
    definitions = json.loads(ATTRIBUTION_DEFINITIONS_PATH.read_text(encoding='utf-8'))
    attribution_parts = []
    for source in definitions.values():
        if source.get('legacy') is not True:
            continue
        attribution = source.get('attribution')
        if attribution is None:
            source_provenance = provenance
            for provenance_field in source['provenanceFields'][0]:
                source_provenance = source_provenance[provenance_field]
            attribution = source_provenance
        attribution_parts.append(attribution)
    return '; '.join(attribution_parts)


def read_canonical_archive_metadata(path):
    """Read the already-validated metadata shared by canonical packing and finalization."""
    metadata = json.loads(path.read_text(encoding='utf-8'))
    for field in ('description', 'attribution'):
        value = metadata.get(field)
        if not isinstance(value, str) or not value.strip():
            raise ValueError(f'Canonical archive metadata is missing {field}')
    return metadata


def normalize_archive_gzip_timestamps(archive_path):
    """Zero gzip timestamps in the archive's metadata and internal directories."""
    with archive_path.open('r+b') as archive_file:
        header_bytes = archive_file.read(PMTILES_HEADER_SIZE)
        header = deserialize_header(header_bytes)
        if header['internal_compression'] != Compression.GZIP:
            raise ValueError('PMTiles internal compression must be gzip')

        archive_file.seek(header['root_offset'])
        root_directory = archive_file.read(header['root_length'])
        if len(root_directory) != header['root_length']:
            raise ValueError('PMTiles root directory is truncated')
        root_entries = deserialize_directory(root_directory)

        compressed_sections = [
            (header['root_offset'], header['root_length']),
            (header['metadata_offset'], header['metadata_length']),
        ]
        for entry in root_entries:
            if entry.run_length == 0:
                leaf_offset = header['leaf_directory_offset'] + entry.offset
                compressed_sections.append((leaf_offset, entry.length))

        for offset, length in sorted(compressed_sections):
            if length < GZIP_HEADER_SIZE:
                raise ValueError('PMTiles gzip section is truncated')
            archive_file.seek(offset)
            gzip_header = archive_file.read(GZIP_HEADER_SIZE)
            is_gzip_header = (
                len(gzip_header) == GZIP_HEADER_SIZE
                and gzip_header[:3] == b'\x1f\x8b\x08'
            )
            if not is_gzip_header:
                raise ValueError('PMTiles internal section is not gzip-compressed')
            gzip_timestamp = gzip_header[GZIP_TIMESTAMP_OFFSET:GZIP_TIMESTAMP_END]
            if gzip_timestamp != ZERO_GZIP_TIMESTAMP:
                archive_file.seek(offset + GZIP_TIMESTAMP_OFFSET)
                archive_file.write(ZERO_GZIP_TIMESTAMP)


def pack_archive(tiles_directory, archive_path, canonical_metadata_path=None):
    """Package either tile mode through one writer while preserving legacy metadata defaults."""
    tiles_path = tiles_directory / 'tiles.json'
    tiles = json.loads(tiles_path.read_text(encoding='utf-8'))
    metadata = read_layer_metadata(tiles_directory)
    if canonical_metadata_path:
        canonical_metadata = read_canonical_archive_metadata(canonical_metadata_path)
        metadata['description'] = canonical_metadata['description']
        metadata['attribution'] = canonical_metadata['attribution']
    else:
        provenance = read_provenance()
        metadata['description'] = archive_description(provenance)
        metadata['attribution'] = archive_attribution(provenance)

    archive_path.parent.mkdir(parents=True, exist_ok=True)
    with write(str(archive_path)) as writer:
        for tile in sorted(
            tiles, key=lambda value: zxy_to_tileid(value['z'], value['x'], value['y'])
        ):
            tile_id = zxy_to_tileid(tile['z'], tile['x'], tile['y'])
            tile_bytes = (tiles_directory / tile['file']).read_bytes()
            writer.write_tile(tile_id, gzip.compress(tile_bytes, mtime=0))
        writer.finalize(
            {
                'tile_compression': Compression.GZIP,
                'tile_type': TileType.MVT,
                'min_zoom': MIN_ZOOM,
                'max_zoom': MAX_ZOOM,
                'min_lon_e7': MIN_LONGITUDE_E7,
                'min_lat_e7': MIN_LATITUDE_E7,
                'max_lon_e7': MAX_LONGITUDE_E7,
                'max_lat_e7': MAX_LATITUDE_E7,
                'center_zoom': CENTER_ZOOM,
                'center_lon_e7': CENTER_LONGITUDE_E7,
                'center_lat_e7': CENTER_LATITUDE_E7,
            },
            metadata,
        )
    # The PMTiles writer leaves gzip timestamps implicit, which varies across Python versions.
    normalize_archive_gzip_timestamps(archive_path)
    print('PMTiles bytes', archive_path.stat().st_size)


def parse_arguments():
    """Read optional paths without changing the existing no-argument build command."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tiles-directory', type=Path, default=DEFAULT_TILES_DIRECTORY)
    parser.add_argument('--output-file', type=Path, default=DEFAULT_ARCHIVE_PATH)
    parser.add_argument('--archive-metadata-file', type=Path)
    return parser.parse_args()


def main():
    """Write and finalize the temporary archive for the release step."""
    arguments = parse_arguments()
    pack_archive(
        arguments.tiles_directory,
        arguments.output_file,
        arguments.archive_metadata_file,
    )


if __name__ == '__main__':
    main()
