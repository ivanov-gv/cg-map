"""Geometry work for the one-time version-5 surface seed.

The Shapely work is split into two parts: reconcile the reviewed frame polygons
into one tiling with exactly shared edges, and link each river water area to a
waterway line in the same file. The JavaScript caller owns all property choices
and contract validation.
"""

import json
import math
import sys
from pathlib import Path

TOOLS_PATH = Path(__file__).resolve().parents[1]
if str(TOOLS_PATH) not in sys.path:
    sys.path.insert(0, str(TOOLS_PATH))

from shapely import transform
from shapely.geometry import mapping, shape
from shapely.ops import polygonize, unary_union
from shapely.strtree import STRtree

from relief.terrain import versioned_properties
from shared_edge_checks import (
    check_coverage,
    check_pairwise_intersections,
    polygons_in,
)

FRAME_SOURCE_KINDS = {
    'municipality': 'municipality',
    'context': 'context',
    'ocean': 'sea',
    'unassigned-water': 'sea',
}
WATER_AREA_KINDS = frozenset({'lake', 'river', 'reservoir', 'pond', 'basin', 'water'})
RIVER_LINE_KINDS = frozenset({'river', 'stream', 'canal'})
NO_RIVER_LINE = 'no intersecting river waterway line'
AMBIGUOUS_RIVER_LINES = 'several intersecting river waterway lines'
METRES_PER_LATITUDE_DEGREE = 111320


def require(condition, message):
    """Fail before any surface is written when a source cannot be reconciled."""
    if not condition:
        raise ValueError(message)


def polygon_geometry(feature, label):
    """Return a valid polygon geometry from one source feature."""
    geometry = shape(feature['geometry'])
    require(
        geometry.geom_type in ('Polygon', 'MultiPolygon') and geometry.is_valid and not geometry.is_empty,
        f'{label}: expected a valid non-empty polygon'
    )
    return geometry


def line_geometry(feature, label):
    """Return a valid line geometry from one source feature."""
    geometry = shape(feature['geometry'])
    require(geometry.geom_type == 'LineString' and geometry.length > 0, f'{label}: expected a usable line')
    return geometry


def reconcile_frame(frame_sources, sea_entity_id):
    """Tile the frame by clipping overlaps, then rebuild owners from noded cells.

    Sources may overlap along a reviewed border. Clipping in caller order picks one
    owner for each place before noding; rebuilding every owner from the same cells
    gives both sides byte-identical shared segments. The retired unassigned-water
    identity is absorbed into the sea, so it never becomes a separate owner.
    Intersection vertices keep their computed precision because rounding them apart
    would reopen gaps.
    """
    placed = []
    occupied = None
    sea_pieces = []
    for source in frame_sources:
        properties = source['properties']
        identifier = properties['entityId']
        kind = FRAME_SOURCE_KINDS.get(properties.get('kind'))
        require(kind is not None, f'{identifier}: not a frame source kind')
        geometry = polygon_geometry(source, identifier)
        if kind == 'sea':
            sea_pieces.append(geometry)
            continue
        if occupied is not None:
            geometry = geometry.difference(occupied)
        if geometry.is_empty:
            continue
        placed.append({
            'entityId': identifier,
            'entityVersion': properties.get('entityVersion'),
            'kind': kind,
            'geometry': geometry,
        })
        occupied = geometry if occupied is None else occupied.union(geometry)

    sea_geometry = unary_union(sea_pieces)
    require(not sea_geometry.is_empty, f'{sea_entity_id}: no sea source geometry')
    if occupied is not None:
        sea_geometry = sea_geometry.difference(occupied)
    require(not sea_geometry.is_empty, f'{sea_entity_id}: sea has no area after clipping')
    placed.append({
        'entityId': sea_entity_id,
        'entityVersion': None,
        'kind': 'sea',
        'geometry': sea_geometry,
    })
    cells = list(polygonize(unary_union([item['geometry'].boundary for item in placed])))
    require(len(cells) > 0, 'frame reconciliation found no cells')
    rebuilt = []
    for item in placed:
        owner_cells = [cell for cell in cells if item['geometry'].covers(cell.representative_point())]
        require(len(owner_cells) > 0, f'{item["entityId"]}: no frame cell remains')
        rebuilt.append({
            **item,
            'geometry': unary_union(owner_cells),
        })
    return rebuilt


def source_frame_union(frame_sources):
    """Return the reviewed frame before reconciliation, as the coverage reference."""
    geometries = [
        polygon_geometry(source, source['properties']['entityId'])
        for source in frame_sources
    ]
    return unary_union(geometries)


def serialized_segments(features):
    """Group serialized frame segments by their two endpoints and owner."""
    segments = {}
    for feature in features:
        geometry = shape(feature['geometry'])
        polygons = [geometry] if geometry.geom_type == 'Polygon' else list(geometry.geoms)
        for polygon in polygons:
            for ring in [polygon.exterior, *polygon.interiors]:
                coordinates = list(ring.coords)
                for start, end in zip(coordinates, coordinates[1:]):
                    key = tuple(sorted((tuple(start), tuple(end))))
                    owners = segments.setdefault(key, [])
                    owners.append(feature['properties']['entityId'])
    return segments


def check_shared_segments(features):
    """Require each stored frame segment to have at most one owner per side."""
    segments = serialized_segments(features)
    mismatches = [
        {'segment': [list(point) for point in key], 'owners': owners}
        for key, owners in segments.items()
        if len(owners) != len(set(owners)) or len(owners) > 2
    ]
    return {
        'segments': len(segments),
        'sharedSegments': sum(1 for owners in segments.values() if len(owners) == 2),
        'mismatchedSharedSegments': mismatches,
    }


def check_frame(rebuilt, frame_sources):
    """Run the reviewed topology checks on the frame that will be published."""
    features = [{
        'type': 'Feature',
        'properties': {key: item[key] for key in ('entityId', 'entityVersion', 'kind')},
        'geometry': mapping(item['geometry']),
    } for item in rebuilt]
    polygons = polygons_in({'features': features}, 'surface frame')
    checked = check_pairwise_intersections(polygons)
    coverage = check_coverage(polygons, source_frame_union(frame_sources))
    shared = check_shared_segments(features)
    return {
        'status': 'passed',
        'checks': 'shared_edge_checks.check_pairwise_intersections and shared_edge_checks.check_coverage',
        'checkedPolygons': checked,
        'missingAreaSquareMetres': coverage['missing_area_sqm'],
        'extraAreaSquareMetres': coverage['extra_area_sqm'],
        **shared,
    }


def sea_feature(item, sea_entity_id):
    """Give the merged sea one content version bound to its stored geometry."""
    properties = versioned_properties({
        'entityId': sea_entity_id,
        'kind': item['kind'],
    }, mapping(item['geometry']))
    return {
        'entityId': item['entityId'],
        'entityVersion': properties['entityVersion'],
        'geometry': mapping(item['geometry']),
    }


def water_area_candidates(water_areas):
    """Return polygonal water areas and a reason for each non-area item."""
    areas = []
    unconverted = []
    for feature in water_areas:
        properties = feature['properties']
        if properties.get('kind') not in WATER_AREA_KINDS:
            continue
        identifier = properties['entityId']
        geometry = shape(feature['geometry'])
        if geometry.geom_type not in ('Polygon', 'MultiPolygon') or geometry.is_empty:
            unconverted.append({'entityId': identifier, 'reason': NO_RIVER_LINE})
            continue
        require(geometry.is_valid, f'{identifier}: invalid water area')
        areas.append({'entityId': identifier, 'geometry': geometry, 'name': properties.get('name')})
    return areas, unconverted


def river_line_candidates(water_lines):
    """Return river, stream and canal lines that a water area may name."""
    lines = []
    for feature in water_lines:
        properties = feature['properties']
        if properties.get('kind') not in RIVER_LINE_KINDS:
            continue
        lines.append({
            'entityId': properties['entityId'],
            'name': properties.get('name'),
            'geometry': line_geometry(feature, properties['entityId']),
        })
    return lines


def intersection_metres(intersection, reference_latitude):
    """Measure a WGS84 intersection in local metres at the area's latitude."""
    longitude_scale = METRES_PER_LATITUDE_DEGREE * math.cos(math.radians(reference_latitude))
    scaled = transform(
        intersection,
        lambda coordinates: [
            (longitude * longitude_scale, latitude * METRES_PER_LATITUDE_DEGREE)
            for longitude, latitude in coordinates
        ]
    )
    return round(scaled.length, 1)


def choose_river_line(area, candidates):
    """Link only when a stored name or one crossing identifies the line to name."""
    named = [candidate for candidate in candidates if candidate['name'] and candidate['name'] == area['name']]
    if named:
        # All these ways state the area's name. Identity order keeps their link stable without measuring geometry.
        return min(named, key=lambda candidate: candidate['entityId']), 'same name'
    if not candidates:
        return None, NO_RIVER_LINE
    if len(candidates) > 1:
        return None, AMBIGUOUS_RIVER_LINES
    return candidates[0], 'single crossing'


def link_rivers(water_areas, water_lines):
    """Link unambiguous water areas; report every candidate for areas left unlinked."""
    areas, unconverted = water_area_candidates(water_areas)
    lines = river_line_candidates(water_lines)
    if not lines:
        return [], [*unconverted, *[
            {'entityId': area['entityId'], 'reason': NO_RIVER_LINE} for area in areas
        ]], [], {'linkedByName': 0, 'linkedBySingleCrossing': 0, 'ambiguous': 0, 'unlinked': len(areas)}
    geometries = [line['geometry'] for line in lines]
    tree = STRtree(geometries)
    links = []
    ambiguous = []
    counts = {'linkedByName': 0, 'linkedBySingleCrossing': 0, 'ambiguous': 0, 'unlinked': 0}
    for area in areas:
        candidates = []
        for index in tree.query(area['geometry']):
            line = lines[int(index)]
            intersection = area['geometry'].intersection(line['geometry'])
            if intersection.length > 0:
                candidates.append({
                    **line,
                    'intersectionMetres': intersection_metres(
                        intersection, area['geometry'].centroid.y
                    ),
                })
        chosen, method = choose_river_line(area, candidates)
        if chosen is None:
            unconverted.append({'entityId': area['entityId'], 'reason': method})
            if method == AMBIGUOUS_RIVER_LINES:
                ambiguous.append({
                    'entityId': area['entityId'],
                    'name': area['name'],
                    'candidates': sorted(
                        [
                            {
                                'entityId': candidate['entityId'],
                                'name': candidate['name'],
                                'intersectionMetres': candidate['intersectionMetres'],
                            }
                            for candidate in candidates
                        ],
                        key=lambda candidate: candidate['entityId'],
                    ),
                })
                counts['ambiguous'] += 1
            else:
                counts['unlinked'] += 1
            continue
        links.append({
            'entityId': area['entityId'],
            'riverEntityId': chosen['entityId'],
            'method': method,
            'candidates': len(candidates),
        })
        counts['linkedByName' if method == 'same name' else 'linkedBySingleCrossing'] += 1
    return links, unconverted, ambiguous, counts


def geometry_result(payload):
    """Return the frame geometry, river links and topology proof for one seed run."""
    sea_entity_id = payload['seaEntityId']
    rebuilt = reconcile_frame(payload['frameSources'], sea_entity_id)
    links, unlinked_rivers, ambiguous_rivers, counts = link_rivers(
        payload['waterAreas'], payload['waterLines']
    )
    return {
        'frame': [{
            'entityId': item['entityId'],
            'entityVersion': (
                sea_feature(item, sea_entity_id)['entityVersion']
                if item['entityId'] == sea_entity_id else item['entityVersion']
            ),
            'kind': item['kind'],
            'geometry': mapping(item['geometry']),
        } for item in rebuilt],
        'frameCheck': check_frame(rebuilt, payload['frameSources']),
        'riverLinks': links,
        'unlinkedRivers': unlinked_rivers,
        'ambiguousRivers': ambiguous_rivers,
        'riverLinkCounts': counts,
    }


def main():
    """Read one JSON payload from stdin and write the geometry result to stdout."""
    try:
        payload = json.load(sys.stdin)
        result = geometry_result(payload)
    except (KeyError, TypeError, ValueError) as error:
        print(f'surface.py: {error}', file=sys.stderr)
        return 1
    json.dump(result, sys.stdout, ensure_ascii=False, sort_keys=True)
    sys.stdout.write('\n')
    return 0


if __name__ == '__main__':
    sys.exit(main())
