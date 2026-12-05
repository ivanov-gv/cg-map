"""Seed reviewed still-water label points from one bootstrap canonical stage."""

import argparse
import hashlib
import json
from pathlib import Path

from shapely.geometry import shape
from shapely.ops import polylabel


STILL_WATER_KINDS = frozenset({
    'lake', 'pond', 'reservoir', 'water', 'basin',
})
POLYLABEL_TOLERANCE_DEGREES = 0.0000001
DERIVATION_RULE = (
    'shapely.ops.polylabel on largest owner polygon part, rounded to six decimals'
)


def sha256_file(path):
    """Return the SHA-256 digest of one input file's exact bytes."""
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def largest_owner_polygon(features):
    """Return the largest Polygon across one still-water owner's geometry parts."""
    polygons = []
    for feature in features:
        geometry = shape(feature['geometry'])
        if geometry.geom_type == 'Polygon':
            polygons.append(geometry)
        elif geometry.geom_type == 'MultiPolygon':
            polygons.extend(geometry.geoms)
    if not polygons:
        raise ValueError('Still-water owner has no polygon geometry')
    return max(polygons, key=lambda polygon: polygon.area)


def create_surface_label_point_seed(surface_collection, stage_document_hash):
    """Return sorted six-decimal label placements for named still-water owners."""
    owners = {}
    for feature in surface_collection.get('features', []):
        properties = feature.get('properties', {})
        name = properties.get('name')
        if (
            properties.get('kind') not in STILL_WATER_KINDS
            or not isinstance(name, str)
            or not name.strip()
        ):
            continue
        entity_id = properties.get('entityId')
        if not isinstance(entity_id, str) or not entity_id:
            raise ValueError('Named still-water feature has no entityId')
        owners.setdefault(entity_id, []).append(feature)

    placements = []
    for entity_id, features in sorted(owners.items()):
        point = polylabel(
            largest_owner_polygon(features),
            tolerance=POLYLABEL_TOLERANCE_DEGREES,
        )
        placements.append({
            'entityId': entity_id,
            'labelPoint': [round(point.x, 6), round(point.y, 6)],
        })
    return {
        'format': 'cg-map/surface-label-points/v1',
        'derivedFrom': {
            'rule': DERIVATION_RULE,
            'stageDocument': {
                'file': 'surface.geojson',
                'sha256': stage_document_hash,
            },
        },
        'ownerPlacements': placements,
    }


def read_stage_surface(stage_directory):
    """Read a bootstrap surface and require its report to bind its exact bytes."""
    stage_directory = Path(stage_directory)
    surface_path = stage_directory / 'surface.geojson'
    report_path = stage_directory / 'stage-report.json'
    surface_hash = sha256_file(surface_path)
    report = json.loads(report_path.read_text(encoding='utf-8'))
    if report.get('documentHashes', {}).get('surface.geojson') != surface_hash:
        raise ValueError('Bootstrap surface hash does not match stage-report.json')
    return json.loads(surface_path.read_text(encoding='utf-8')), surface_hash


def main():
    """Write one reviewed seed from an explicitly supplied bootstrap stage."""
    parser = argparse.ArgumentParser()
    parser.add_argument('--stage', required=True)
    parser.add_argument('--output', required=True)
    arguments = parser.parse_args()
    surface_collection, surface_hash = read_stage_surface(arguments.stage)
    seed = create_surface_label_point_seed(surface_collection, surface_hash)
    output_path = Path(arguments.output)
    output_path.write_text(
        json.dumps(seed, ensure_ascii=False, indent=2) + '\n',
        encoding='utf-8',
    )
    print(
        f'Wrote {len(seed["ownerPlacements"])} canonical still-water label points '
        f'to {output_path}'
    )


if __name__ == '__main__':
    main()
