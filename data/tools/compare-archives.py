"""Compare PMTiles layers and tile-level feature counts for a candidate release."""

import argparse
import gzip
import hashlib
import json
import re
import sys
from pathlib import Path

from pmtiles.reader import MmapSource, Reader, all_tiles
from pmtiles.tile import Compression, TileType

SHA256_PATTERN = re.compile(r'^[a-f0-9]{64}$')
CHUNK_SIZE = 1024 * 1024
# Protobuf wire types and vector-tile field numbers follow protobuf encoding and the MVT 2.1 schema.
PROTOBUF_VARINT = 0
PROTOBUF_FIXED64 = 1
PROTOBUF_LENGTH_DELIMITED = 2
PROTOBUF_FIXED32 = 5
MVT_LAYER_NAME_FIELD = 1
MVT_LAYER_FEATURE_FIELD = 2
MVT_TILE_LAYER_FIELD = 3


def read_json(path, description):
    """Read one JSON document and add its role to parse errors."""
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except (OSError, json.JSONDecodeError) as error:
        raise ValueError(f'{description}: cannot read valid JSON at {path}') from error


def sha256_file(path):
    """Hash a release archive without loading its full tile payload into memory."""
    digest = hashlib.sha256()
    with path.open('rb') as archive_file:
        while chunk := archive_file.read(CHUNK_SIZE):
            digest.update(chunk)
    return digest.hexdigest()


def archive_path_from_release(release_path):
    """Validate release metadata and return its checksummed archive path."""
    release = read_json(release_path, 'Release metadata')
    archive = release.get('archive')
    if not isinstance(archive, dict):
        raise ValueError(f'{release_path}: archive metadata is required')

    filename = archive.get('file')
    if not isinstance(filename, str) or Path(filename).name != filename:
        raise ValueError(f'{release_path}: archive.file must be a filename')
    expected_hash = archive.get('sha256')
    if not isinstance(expected_hash, str) or not SHA256_PATTERN.fullmatch(expected_hash):
        raise ValueError(f'{release_path}: archive.sha256 must be a SHA-256 digest')
    expected_bytes = archive.get('bytes')
    if not isinstance(expected_bytes, int) or expected_bytes < 0:
        raise ValueError(f'{release_path}: archive.bytes must be a non-negative integer')

    archive_path = release_path.parent / filename
    actual_bytes = archive_path.stat().st_size
    if actual_bytes != expected_bytes:
        raise ValueError(f'{release_path}: archive byte count does not match {filename}')
    actual_hash = sha256_file(archive_path)
    if actual_hash != expected_hash:
        raise ValueError(f'{release_path}: archive SHA-256 does not match {filename}')
    return archive_path, release, actual_hash, actual_bytes


def read_varint(message, offset):
    """Decode one protobuf varint and return its value and following offset."""
    value = 0
    for byte_index in range(10):
        if offset >= len(message):
            raise ValueError('Truncated MVT protobuf varint')
        byte = message[offset]
        offset += 1
        if byte_index == 9 and byte > 1:
            raise ValueError('MVT protobuf varint exceeds 64 bits')
        value |= (byte & 0x7f) << (7 * byte_index)
        if byte < 0x80:
            return value, offset
    raise ValueError('MVT protobuf varint is longer than ten bytes')


def iter_protobuf_fields(message):
    """Yield protobuf field number, wire type, value and encoded byte length."""
    offset = 0
    while offset < len(message):
        field_start = offset
        field_key, offset = read_varint(message, offset)
        field_number = field_key >> 3
        wire_type = field_key & 0x07
        if field_number == 0:
            raise ValueError('MVT protobuf field number cannot be zero')

        if wire_type == PROTOBUF_VARINT:
            value, offset = read_varint(message, offset)
        elif wire_type == PROTOBUF_FIXED64:
            value, offset = read_fixed_field(message, offset, 8)
        elif wire_type == PROTOBUF_LENGTH_DELIMITED:
            value, offset = read_length_delimited_field(message, offset)
        elif wire_type == PROTOBUF_FIXED32:
            value, offset = read_fixed_field(message, offset, 4)
        else:
            raise ValueError(f'Unsupported MVT protobuf wire type: {wire_type}')
        yield field_number, wire_type, value, offset - field_start


def read_fixed_field(message, offset, byte_count):
    """Read a protobuf fixed-width value after checking its boundary."""
    field_end = offset + byte_count
    if field_end > len(message):
        raise ValueError('Truncated MVT protobuf fixed-width field')
    return message[offset:field_end], field_end


def read_length_delimited_field(message, offset):
    """Read a length-delimited protobuf value after checking its boundary."""
    byte_count, value_start = read_varint(message, offset)
    value_end = value_start + byte_count
    if value_end > len(message):
        raise ValueError('Truncated MVT protobuf length-delimited field')
    return message[value_start:value_end], value_end


def read_layer_summary(layer_message):
    """Read the MVT layer name and count its encoded feature records."""
    layer_name = None
    feature_count = 0
    for field_number, wire_type, value, _ in iter_protobuf_fields(layer_message):
        if field_number == MVT_LAYER_NAME_FIELD and wire_type == PROTOBUF_LENGTH_DELIMITED:
            if layer_name is not None:
                raise ValueError('MVT layer contains multiple names')
            layer_name = value.decode('utf-8')
        elif field_number == MVT_LAYER_FEATURE_FIELD and wire_type == PROTOBUF_LENGTH_DELIMITED:
            feature_count += 1
    if not layer_name:
        raise ValueError('MVT layer has no name')
    return layer_name, feature_count


def layer_summary_for_metadata(metadata):
    """Create zero-filled counters for each layer advertised by TileJSON."""
    vector_layers = metadata.get('vector_layers')
    if not isinstance(vector_layers, list):
        raise ValueError('PMTiles metadata must advertise vector_layers')

    layers = {}
    for vector_layer in vector_layers:
        layer_name = vector_layer.get('id') if isinstance(vector_layer, dict) else None
        if not isinstance(layer_name, str) or not layer_name:
            raise ValueError('PMTiles metadata contains a vector layer without an id')
        if layer_name in layers:
            raise ValueError(f'PMTiles metadata contains duplicate vector layer {layer_name}')
        layers[layer_name] = {'featuresByZoom': {}, 'bytesByZoom': {}, 'featureCount': 0, 'bytes': 0}
    return layers


def archive_metadata_summary(metadata):
    """Require and retain the metadata that describes each compared archive."""
    field_names = ('name', 'description', 'attribution')
    for field_name in field_names:
        value = metadata.get(field_name)
        if not isinstance(value, str) or not value.strip():
            raise ValueError(f'PMTiles metadata must include {field_name}')
    return {field_name: metadata[field_name] for field_name in field_names}


def tile_payload(tile_bytes, tile_compression):
    """Decode the archive's declared tile compression before reading MVT fields."""
    if tile_compression == Compression.NONE:
        return tile_bytes
    if tile_compression == Compression.GZIP:
        try:
            return gzip.decompress(tile_bytes)
        except OSError as error:
            raise ValueError('PMTiles tile payload is not valid gzip data') from error
    raise ValueError(f'Unsupported PMTiles tile compression: {tile_compression}')


def count_archive_layers(release_path):
    """Count MVT records and encoded layer bytes per zoom from a verified archive."""
    archive_path, release, archive_hash, archive_bytes = archive_path_from_release(release_path)
    with archive_path.open('rb') as archive_file:
        byte_source = MmapSource(archive_file)
        reader = Reader(byte_source)
        header = reader.header()
        if header['tile_type'] != TileType.MVT:
            raise ValueError(f'{archive_path}: archive tile type is not MVT')
        metadata = reader.metadata()
        layers = layer_summary_for_metadata(metadata)

        for (zoom, _tile_x, _tile_y), compressed_tile in all_tiles(byte_source):
            tile = tile_payload(compressed_tile, header['tile_compression'])
            for field_number, wire_type, layer_message, encoded_layer_bytes in iter_protobuf_fields(tile):
                if field_number != MVT_TILE_LAYER_FIELD or wire_type != PROTOBUF_LENGTH_DELIMITED:
                    continue
                layer_name, feature_count = read_layer_summary(layer_message)
                if layer_name not in layers:
                    raise ValueError(f'{archive_path}: tile layer {layer_name} is absent from TileJSON metadata')
                layer = layers[layer_name]
                zoom_key = str(zoom)
                layer['featuresByZoom'][zoom_key] = layer['featuresByZoom'].get(zoom_key, 0) + feature_count
                layer['bytesByZoom'][zoom_key] = layer['bytesByZoom'].get(zoom_key, 0) + encoded_layer_bytes
                layer['featureCount'] += feature_count
                layer['bytes'] += encoded_layer_bytes

    return {
        'file': release['archive']['file'],
        'sha256': archive_hash,
        'bytes': archive_bytes,
        'metadata': archive_metadata_summary(metadata),
        'layers': layers
    }


def zoom_differences(committed_layers, canonical_layers, value_name):
    """List non-zero per-layer, per-zoom differences for one counter."""
    differences = []
    layer_names = sorted(set(committed_layers) | set(canonical_layers))
    for layer_name in layer_names:
        committed_zooms = committed_layers.get(layer_name, {}).get(value_name, {})
        canonical_zooms = canonical_layers.get(layer_name, {}).get(value_name, {})
        zoom_levels = sorted(set(committed_zooms) | set(canonical_zooms), key=int)
        for zoom in zoom_levels:
            committed_value = committed_zooms.get(zoom, 0)
            canonical_value = canonical_zooms.get(zoom, 0)
            if committed_value == canonical_value:
                continue
            differences.append({
                'layer': layer_name,
                'zoom': int(zoom),
                'committed': committed_value,
                'canonical': canonical_value,
                'delta': canonical_value - committed_value
            })
    return differences


def build_comparison(committed, canonical):
    """Compare archive size, layer names, tile features and encoded layer bytes."""
    committed_layers = committed['layers']
    canonical_layers = canonical['layers']
    committed_names = set(committed_layers)
    canonical_names = set(canonical_layers)
    feature_differences = zoom_differences(committed_layers, canonical_layers, 'featuresByZoom')
    layer_byte_differences = zoom_differences(committed_layers, canonical_layers, 'bytesByZoom')
    return {
        'format': 'cg-map archive comparison v1',
        'countMeaning': 'Feature counts are MVT tile records, not unique source entities.',
        'archives': {'committed': committed, 'canonical': canonical},
        'differences': {
            'layerNames': {
                'added': sorted(canonical_names - committed_names),
                'removed': sorted(committed_names - canonical_names)
            },
            'featureCounts': feature_differences,
            'mvtLayerBytes': layer_byte_differences,
            'archiveBytes': {
                'committed': committed['bytes'],
                'canonical': canonical['bytes'],
                'delta': canonical['bytes'] - committed['bytes']
            }
        }
    }


def markdown_report(comparison):
    """Render a short summary while leaving complete per-zoom differences in JSON."""
    committed = comparison['archives']['committed']
    canonical = comparison['archives']['canonical']
    differences = comparison['differences']
    all_layer_names = sorted(set(committed['layers']) | set(canonical['layers']))
    changed_layer_names = [
        name for name in all_layer_names
        if committed['layers'].get(name, {}).get('featureCount', 0)
        != canonical['layers'].get(name, {}).get('featureCount', 0)
    ]
    lines = [
        '# Canonical archive comparison',
        '',
        f"- Committed: `{committed['file']}` ({committed['bytes']:,} bytes).",
        f"- Canonical: `{canonical['file']}` ({canonical['bytes']:,} bytes).",
        f"- Archive byte delta: {differences['archiveBytes']['delta']:+,}.",
        f"- Added layers: {', '.join(differences['layerNames']['added']) or 'none'}.",
        f"- Removed layers: {', '.join(differences['layerNames']['removed']) or 'none'}.",
        f"- Changed layer totals: {len(changed_layer_names)}; changed layer/zoom feature counts: "
        f"{len(differences['featureCounts'])}.",
        '',
        'Feature counts are tile record occurrences, not unique source entities. See the JSON report for each zoom '
        'and encoded layer-byte differences.'
    ]
    return '\n'.join(lines) + '\n'


def parse_arguments():
    """Require both release records and separate JSON/Markdown output paths."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--committed-release', type=Path, required=True)
    parser.add_argument('--candidate-release', type=Path, required=True)
    parser.add_argument('--output-json', type=Path, required=True)
    parser.add_argument('--output-markdown', type=Path, required=True)
    return parser.parse_args()


def main():
    """Verify both archives, then write deterministic comparison artifacts."""
    arguments = parse_arguments()
    committed = count_archive_layers(arguments.committed_release)
    canonical = count_archive_layers(arguments.candidate_release)
    comparison = build_comparison(committed, canonical)
    arguments.output_json.write_text(
        json.dumps(comparison, ensure_ascii=False, indent=2, sort_keys=True) + '\n',
        encoding='utf-8'
    )
    arguments.output_markdown.write_text(markdown_report(comparison), encoding='utf-8')
    print('Wrote archive comparison:', arguments.output_json)
    print('Wrote archive comparison summary:', arguments.output_markdown)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError) as error:
        print(f'compare-archives: {error}', file=sys.stderr)
        raise SystemExit(1) from error
