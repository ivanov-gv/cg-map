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
from shapely.geometry import mapping, shape
from shapely.ops import unary_union
from shapely.prepared import prep

from relief.derivations import GREEN_KINDS, entity_slug
from relief.terrain import rounded_coordinates, versioned_properties

UNCONVERTED_SUNLIT = 'aspect is sunlit, not shaded'
UNCONVERTED_OUTSIDE = 'shaded slope has no shared area with a reviewed green area'
UNCONVERTED_UNUSED_AREA = 'no shaded slope portion inside this green area'
UNCONVERTED_NOT_SLOPE = 'feature is not a slope'
COORDINATE_PRECISION_DEGREES = 1e-6
# Intersection vertices fall off the reviewed six-decimal grid. Clipping one grid cell inside
# the green area before rounding keeps every published vertex inside the reviewed boundary.
INWARD_MARGIN_DEGREES = COORDINATE_PRECISION_DEGREES
# Intersection vertices can sit a fraction outside a source ring while the outside area is zero.
CONTAINMENT_AREA_TOLERANCE = 1e-15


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


def published_geometry(polygons, area):
    """Return one six-decimal MultiPolygon safely inside a green area."""
    precise = set_precision(
        unary_union(polygons), COORDINATE_PRECISION_DEGREES, mode='valid_output'
    )
    inset = area['geometry'].buffer(-INWARD_MARGIN_DEGREES)
    require(not inset.is_empty, f'{area["entityId"]}: no six-decimal interior for a shade')
    pieces = polygon_parts(precise.intersection(inset))
    require(pieces, f'{area["entityId"]}: shade collapses at six decimals')
    geometry = {
        'type': 'MultiPolygon',
        'coordinates': [mapping(part)['coordinates'] for part in pieces],
    }
    return rounded_coordinates(geometry)


def is_inside(geometry, area):
    """Report whether a published shade lies inside its reviewed green area."""
    outside = shape(geometry).difference(area['geometry'])
    return outside.is_empty or outside.area <= CONTAINMENT_AREA_TOLERANCE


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


def build_report(areas, slopes, shaded, features, shades_by_kind, unconverted,
                 source_slopes_by_shade, configured):
    """Return deterministic input, output and skipped-item counts with slope provenance."""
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
        },
        'sourceSlopesByShade': {
            identifier: source_slopes_by_shade[identifier]
            for identifier in sorted(source_slopes_by_shade)
        },
        'unconverted': unconverted,
        'unconvertedByReason': dict(sorted(unconverted_counts.items())),
    }


def seed_shades(land, slopes, green_kinds=None):
    """Return version-5 shade features and a deterministic report of the seed."""
    configured = tuple(green_kinds) if green_kinds is not None else GREEN_KINDS
    areas = green_areas(land, configured)
    shaded, unconverted = shaded_slopes(slopes)
    groups, outside_slopes = collect_contributions(areas, shaded)
    unconverted.extend(outside_slopes)

    features = []
    shades_by_kind = Counter()
    source_slopes_by_shade = {}
    for area in areas:
        group = groups[area['entityId']]
        if not group['pieces']:
            unconverted.append({
                'entityId': area['entityId'], 'kind': area['kind'], 'reason': UNCONVERTED_UNUSED_AREA,
            })
            continue
        geometry = published_geometry(group['pieces'], area)
        require(
            is_inside(geometry, area),
            f'derived:shade-{entity_slug(area["entityId"])}: shade is not inside {area["entityId"]}'
        )
        feature = shade_feature(area, geometry)
        features.append(feature)
        source_slopes_by_shade[feature['properties']['entityId']] = sorted(
            group['sourceSlopes'], key=lambda slope: slope['entityId']
        )
        shades_by_kind[area['kind']] += 1

    features.sort(key=lambda feature: feature['properties']['entityId'])
    unconverted.sort(key=lambda item: (item['kind'], item['entityId'], item['reason']))
    report = build_report(
        areas, slopes, shaded, features, shades_by_kind, unconverted,
        source_slopes_by_shade, configured,
    )
    return {'features': features, 'report': report}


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
    result = seed_shades(sources['land'], sources['slopes'], sources.get('greenKinds'))
    serialized = json.dumps(result, ensure_ascii=False, separators=(',', ':'))
    if arguments.output:
        with open(arguments.output, 'w', encoding='utf8') as output_file:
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
