"""One-time seed of version-5 shades from the reviewed shaded slopes.

This module owns the Shapely work. It reads source collections, clips every shaded slope to
each reviewed green area, unions the clipped pieces into one optional shade per green area,
and reports every source item that did not become a shade.
"""

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

TOOLS_PATH = Path(__file__).resolve().parents[1]
if str(TOOLS_PATH) not in sys.path:
    sys.path.insert(0, str(TOOLS_PATH))

from shapely import set_precision
from shapely.geometry import MultiPolygon, Point, Polygon, mapping, shape
from shapely.ops import unary_union
from shapely.prepared import prep

from geo_area import SQUARE_DEGREES_TO_SQUARE_METRES
from relief.derivations import GREEN_KINDS, entity_slug
from relief.terrain import COORDINATE_DECIMALS, rounded_coordinates, versioned_properties

UNCONVERTED_SUNLIT = 'aspect is sunlit, not shaded'
UNCONVERTED_OUTSIDE = 'shaded slope has no shared area with a reviewed green area'
UNCONVERTED_UNUSED_AREA = 'no shaded slope portion inside this green area'
UNCONVERTED_NOT_SLOPE = 'feature is not a slope'
GRID_SIZE_DEGREES = 10 ** -COORDINATE_DECIMALS
REPOSITORY_ROOT = Path(__file__).resolve().parents[3]
SOURCES_DIRECTORY = REPOSITORY_ROOT / 'data/sources'


def require(condition, message):
    """Fail before any output is written when a source cannot seed a shade."""
    if not condition:
        raise ValueError(message)


def polygon_parts(geometry):
    """Return polygonal pieces only; an edge-only intersection is not a shade."""
    if geometry.is_empty:
        return []
    if geometry.geom_type == 'Polygon':
        return [geometry]
    if hasattr(geometry, 'geoms'):
        return [part for item in geometry.geoms for part in polygon_parts(item)]
    return []


def green_areas(land, green_kinds):
    """Return the reviewed green areas that may own a shade."""
    areas = []
    configured = set(green_kinds)
    for index, feature in enumerate(land['features']):
        properties = feature['properties']
        kind = properties.get('kind')
        if kind not in configured:
            continue
        geometry = shape(feature['geometry'])
        require(
            geometry.geom_type in ('Polygon', 'MultiPolygon') and not geometry.is_empty,
            f'green area {index}: expected a non-empty polygon geometry'
        )
        identifier = properties['entityId']
        require(isinstance(identifier, str) and identifier, f'green area {index}: missing entityId')
        areas.append({
            'entityId': identifier,
            'kind': kind,
            'geometry': geometry,
            'prepared': prep(geometry),
        })
    return areas


def shaded_slopes(slopes):
    """Return shaded slope pieces and a reason for each slope left unconverted."""
    shaded = []
    unconverted = []
    for index, feature in enumerate(slopes['features']):
        properties = feature['properties']
        identifier = properties['entityId']
        if properties.get('kind') != 'slope':
            unconverted.append({
                'entityId': identifier, 'kind': properties.get('kind', ''), 'reason': UNCONVERTED_NOT_SLOPE,
            })
            continue
        if properties.get('aspect') != 'shaded':
            unconverted.append({
                'entityId': identifier, 'kind': 'slope', 'reason': UNCONVERTED_SUNLIT,
            })
            continue
        geometry = shape(feature['geometry'])
        require(
            geometry.geom_type in ('Polygon', 'MultiPolygon') and not geometry.is_empty,
            f'shade source {identifier}: expected a non-empty polygon geometry'
        )
        shaded.append({'feature': feature, 'geometry': geometry})
    return shaded, unconverted


def clip_to_green(slope_geometry, area):
    """Return the polygonal part of a slope inside one green area, or None."""
    if not area['prepared'].intersects(slope_geometry):
        return None
    clipped = slope_geometry.intersection(area['geometry'])
    parts = polygon_parts(clipped)
    return unary_union(parts) if parts else None


def source_slope_record(slope):
    """Keep the source identity and version of every slope that contributed."""
    properties = slope['feature']['properties']
    return {'entityId': properties['entityId'], 'entityVersion': properties['entityVersion']}


def nearest_inside_point(point, area):
    """Return the reviewed grid point nearest an escaping vertex that the green area covers."""
    longitude, latitude = point
    if area['prepared'].covers(Point(longitude, latitude)):
        return point
    neighbours = []
    for longitude_step in (-1, 0, 1):
        for latitude_step in (-1, 0, 1):
            candidate = (
                round(longitude + longitude_step * GRID_SIZE_DEGREES, COORDINATE_DECIMALS),
                round(latitude + latitude_step * GRID_SIZE_DEGREES, COORDINATE_DECIMALS),
            )
            if area['prepared'].covers(Point(*candidate)):
                neighbours.append((abs(longitude_step) + abs(latitude_step), candidate))
    require(neighbours, f'{area["entityId"]}: no reviewed grid point covers {point}')
    return min(neighbours)[1]


def snap_escaping_vertices(geometry, area):
    """Keep a rounded shade inside its green area without insetting the whole shape.

    Green area vertices already sit on the reviewed grid, so rounding leaves a shared outline
    segment on the reviewed boundary. Only a slope vertex clipped against that outline can land
    up to half a grid cell outside after rounding; snapping that vertex to the nearest covered
    grid point corrects the crossing without shifting the shared edge.
    """
    def snap_ring(ring):
        return [nearest_inside_point(point, area) for point in ring.coords[:-1]]

    polygons = [geometry] if geometry.geom_type == 'Polygon' else list(geometry.geoms)
    snapped = [
        Polygon(snap_ring(polygon.exterior), [snap_ring(hole) for hole in polygon.interiors])
        for polygon in polygons
    ]
    result = snapped[0] if len(snapped) == 1 else MultiPolygon(snapped)
    require(result.is_valid, f'{area["entityId"]}: snapping produced an invalid shade')
    return result


def published_geometry(polygons, area):
    """Return a rounded shade and measurements against the unrounded clipped union.

    Precision reduction keeps green area outline vertices exactly on the reviewed boundary;
    snapping corrects only the crossing vertices that rounding pushed outside. Containment is
    then checked on the serialized geometry, which is the one #514 receives.
    """
    exact = unary_union(polygons)
    rounded = set_precision(exact, GRID_SIZE_DEGREES, mode='valid_output')
    contained = snap_escaping_vertices(rounded, area)
    pieces = polygon_parts(contained)
    require(pieces, f'{area["entityId"]}: shade collapses at {COORDINATE_DECIMALS} decimals')
    geometry = rounded_coordinates({
        'type': 'MultiPolygon',
        'coordinates': [mapping(part)['coordinates'] for part in pieces],
    })
    published = shape(geometry)
    require(
        area['geometry'].covers(published),
        f'derived:shade-{entity_slug(area["entityId"])}: shade is not inside {area["entityId"]}'
    )
    boundary = published.boundary
    shared = boundary.intersection(area['geometry'].boundary).length
    return geometry, {
        'areaDifferenceSquareMetres': (
            published.symmetric_difference(exact).area * SQUARE_DEGREES_TO_SQUARE_METRES
        ),
        'sharedBoundaryLength': shared,
        'boundaryLength': boundary.length,
    }


def shade_feature(area, geometry):
    """Build one derived shade whose content version binds identity and geometry."""
    identifier = f'derived:shade-{entity_slug(area["entityId"])}'
    properties = versioned_properties({
        'entityId': identifier,
        'kind': 'shade',
        'greenAreaEntityId': area['entityId'],
    }, geometry)
    return {
        'type': 'Feature',
        'id': identifier,
        'geometry': geometry,
        'properties': properties,
    }


def collect_contributions(areas, shaded):
    """Group clipped slope pieces by green area and report slopes with no green area."""
    groups = {
        area['entityId']: {'area': area, 'pieces': [], 'sourceSlopes': []}
        for area in areas
    }
    unconverted = []
    for slope in shaded:
        matched = False
        for area in areas:
            clipped = clip_to_green(slope['geometry'], area)
            if clipped is None:
                continue
            matched = True
            group = groups[area['entityId']]
            group['pieces'].append(clipped)
            group['sourceSlopes'].append(source_slope_record(slope))
        if not matched:
            unconverted.append({
                'entityId': slope['feature']['properties']['entityId'],
                'kind': 'slope',
                'reason': UNCONVERTED_OUTSIDE,
            })
    return groups, unconverted


def geometry_precision_report(measurements):
    """Summarise rounded shade geometry per shade and over the whole run."""
    by_shade = {
        identifier: {
            'areaDifferenceSquareMetres': round(
                metrics['areaDifferenceSquareMetres'], 6
            ),
            'greenOutlineBoundaryShare': round(
                metrics['sharedBoundaryLength'] / metrics['boundaryLength'], 12
            ),
        }
        for identifier, metrics in sorted(measurements.items())
    }
    total_shared = sum(metrics['sharedBoundaryLength'] for metrics in measurements.values())
    total_boundary = sum(metrics['boundaryLength'] for metrics in measurements.values())
    return {
        'reference': 'exact clipped union and reviewed green area outline',
        'byShade': by_shade,
        'total': {
            'areaDifferenceSquareMetres': round(sum(
                metrics['areaDifferenceSquareMetres'] for metrics in measurements.values()
            ), 6),
            'greenOutlineBoundaryShare': round(total_shared / total_boundary, 12),
        },
    }


def build_report(areas, slopes, shaded, features, shades_by_kind, unconverted,
                 source_slopes_by_shade, configured, geometry_measurements):
    """Return deterministic counts, slope provenance and geometry precision metrics."""
    green_counts = Counter(area['kind'] for area in areas)
    aspect_counts = Counter(
        feature['properties'].get('aspect') for feature in slopes['features']
    )
    unconverted_counts = Counter({
        UNCONVERTED_SUNLIT: 0,
        UNCONVERTED_OUTSIDE: 0,
        UNCONVERTED_UNUSED_AREA: 0,
        UNCONVERTED_NOT_SLOPE: 0,
    })
    unconverted_counts.update(item['reason'] for item in unconverted)
    return {
        'inputs': {
            'greenAreas': len(areas),
            'greenAreasByKind': dict(sorted(green_counts.items())),
            'greenKinds': sorted(configured),
            'slopes': len(slopes['features']),
            'slopesByAspect': dict(sorted(aspect_counts.items(), key=lambda item: str(item[0]))),
            'shadedSlopes': len(shaded),
        },
        'outputs': {
            'shades': len(features),
            'shadesByKind': dict(sorted(shades_by_kind.items())),
            'geometry': 'one six-decimal MultiPolygon shade per green area with shaded slope area',
            'coordinateDecimals': COORDINATE_DECIMALS,
            'containment': 'published shade must be covered by its green area',
        },
        'sourceSlopesByShade': {
            identifier: source_slopes_by_shade[identifier]
            for identifier in sorted(source_slopes_by_shade)
        },
        'geometryPrecision': geometry_precision_report(geometry_measurements),
        'unconverted': unconverted,
        'unconvertedByReason': dict(sorted(unconverted_counts.items())),
    }


def seed_shades(land, slopes, green_kinds=None):
    """Return version-5 shade features and a deterministic report of the seed."""
    configured = tuple(green_kinds) if green_kinds is not None else GREEN_KINDS
    require(
        set(configured) == set(GREEN_KINDS),
        f'greenKinds must match the relief GREEN_KINDS: {sorted(GREEN_KINDS)}'
    )
    areas = green_areas(land, configured)
    shaded, unconverted = shaded_slopes(slopes)
    groups, outside_slopes = collect_contributions(areas, shaded)
    unconverted.extend(outside_slopes)

    features = []
    shades_by_kind = Counter()
    source_slopes_by_shade = {}
    geometry_measurements = {}
    for area in areas:
        group = groups[area['entityId']]
        if not group['pieces']:
            unconverted.append({
                'entityId': area['entityId'], 'kind': area['kind'], 'reason': UNCONVERTED_UNUSED_AREA,
            })
            continue
        geometry, measurements = published_geometry(group['pieces'], area)
        feature = shade_feature(area, geometry)
        features.append(feature)
        geometry_measurements[feature['properties']['entityId']] = measurements
        source_slopes_by_shade[feature['properties']['entityId']] = sorted(
            group['sourceSlopes'], key=lambda slope: slope['entityId']
        )
        shades_by_kind[area['kind']] += 1

    features.sort(key=lambda feature: feature['properties']['entityId'])
    unconverted.sort(key=lambda item: (item['kind'], item['entityId'], item['reason']))
    report = build_report(
        areas, slopes, shaded, features, shades_by_kind, unconverted,
        source_slopes_by_shade, configured, geometry_measurements,
    )
    return {'features': features, 'report': report}


def assert_output_path(output):
    """Refuse a helper output path inside the reviewed sources directory."""
    if not output:
        return None
    resolved = Path(output).resolve()
    require(
        resolved != SOURCES_DIRECTORY and SOURCES_DIRECTORY not in resolved.parents,
        f'--output must never write into {SOURCES_DIRECTORY}'
    )
    return resolved


def main():
    """Read one seed job from a file or stdin and write its result without logging noise."""
    parser = argparse.ArgumentParser(description='Seed version-5 shades from reviewed sources')
    parser.add_argument('--input', help='JSON file holding land, slopes and greenKinds; stdin when omitted')
    parser.add_argument('--output', help='JSON file for the seed result; stdout when omitted')
    arguments = parser.parse_args()

    if arguments.input:
        with open(arguments.input, encoding='utf8') as input_file:
            sources = json.load(input_file)
    else:
        sources = json.load(sys.stdin)
    output_path = assert_output_path(arguments.output)
    result = seed_shades(sources['land'], sources['slopes'], sources.get('greenKinds'))
    serialized = json.dumps(result, ensure_ascii=False, separators=(',', ':'))
    if output_path:
        with open(output_path, 'w', encoding='utf8') as output_file:
            output_file.write(serialized)
    else:
        sys.stdout.write(serialized)
    print(
        f'Seeded {len(result["features"])} shades from '
        f'{result["report"]["inputs"]["shadedSlopes"]} shaded slopes',
        file=sys.stderr,
    )


if __name__ == '__main__':
    main()
