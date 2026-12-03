"""Validate geometry relationships owned by one canonical GeoJSON file."""

import argparse
import json
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from shapely.geometry import LinearRing, Point, Polygon, box, shape
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union
from shapely.prepared import prep
from shapely.strtree import STRtree
from shapely.validation import explain_validity

TOOLS_DIRECTORY = Path(__file__).resolve().parent
if str(TOOLS_DIRECTORY) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIRECTORY))

from relief.derivations import GREEN_KINDS
from relief.derivations import _enclosing_contour
from relief.terrain import contour_crossing_pairs

GREEN_AREA_KINDS = frozenset(GREEN_KINDS) | {'green-area'}
POLYGON_GEOMETRY_TYPES = {'Polygon', 'MultiPolygon'}
LINE_GEOMETRY_TYPES = {'LineString', 'MultiLineString'}
GEOMETRY_FILES = {
    'administrative.geojson',
    'surface.geojson',
    'green-areas.geojson',
    'settlements.geojson',
    'buildings.geojson',
    'roads.geojson',
    'relief.geojson',
    'canyon-rims.geojson',
    'bridges.geojson',
    'railways.geojson',
    'places.geojson',
    'transport-stops.geojson',
}


@dataclass(frozen=True)
class FeatureGeometry:
    """Keep one feature's identity, facts and parsed geometry together."""

    entity_id: str
    properties: dict[str, Any]
    geometry: BaseGeometry
    is_valid: bool


def _add_violation(violations, filename, entity_id, code, message):
    """Append one stable, feature-scoped geometry finding."""
    violations.append({
        'file': filename,
        'entityId': entity_id or '',
        'code': code,
        'message': message,
    })


def _read_features(filename, collection, violations):
    """Parse this collection's geometries and report invalid or empty shapes."""
    features = []
    for feature_index, feature in enumerate(collection.get('features', [])):
        properties = feature.get('properties', {})
        entity_id = properties.get('entityId', f'feature-{feature_index}')
        is_geometryless_street = (
            filename == 'roads.geojson'
            and properties.get('kind') == 'street'
            and feature.get('geometry') is None
        )
        if is_geometryless_street:
            # Street entities are local owners, but do not have spatial geometry.
            continue
        try:
            geometry = shape(feature['geometry'])
        except (AttributeError, KeyError, TypeError, ValueError) as error:
            _add_violation(
                violations,
                filename,
                entity_id,
                'invalid_geometry',
                f'Geometry cannot be parsed: {error}.',
            )
            continue

        is_valid = not geometry.is_empty and geometry.is_valid
        if not is_valid:
            problem = 'empty geometry' if geometry.is_empty else explain_validity(geometry)
            _add_violation(
                violations,
                filename,
                entity_id,
                'invalid_geometry',
                f'Geometry is invalid: {problem}.',
            )
        features.append(FeatureGeometry(entity_id, properties, geometry, is_valid))
    return features


def _features_with_kind(features, kind):
    """Return features whose canonical kind has the requested value."""
    return [feature for feature in features if feature.properties.get('kind') == kind]


def _features_with_geometry_types(features, geometry_types, filename, violations, role):
    """Keep valid features with allowed geometry types and report type mismatches."""
    selected = []
    for feature in features:
        if feature.geometry.geom_type not in geometry_types:
            expected_types = ', '.join(sorted(geometry_types))
            _add_violation(
                violations,
                filename,
                feature.entity_id,
                'unexpected_geometry_type',
                f'{role} geometry must be one of {expected_types}; '
                f'found {feature.geometry.geom_type}.',
            )
            continue
        if feature.is_valid:
            selected.append(feature)
    return selected


def _overlapping_pairs(features):
    """Return polygon pairs whose interiors share positive area, not just boundaries."""
    if len(features) < 2:
        return []

    geometries = [feature.geometry for feature in features]
    spatial_index = STRtree(geometries)
    overlapping_pairs = []
    for first_index, first_geometry in enumerate(geometries):
        candidate_indices = spatial_index.query(first_geometry)
        for candidate_index in candidate_indices:
            second_index = int(candidate_index)
            if second_index <= first_index:
                continue
            second_geometry = geometries[second_index]
            if first_geometry.intersection(second_geometry).area > 0:
                overlapping_pairs.append((features[first_index], features[second_index]))
    return overlapping_pairs


def _report_overlaps(features, filename, violations, code, description):
    """Report each positive-area overlap once with the other entity named."""
    for first, second in _overlapping_pairs(features):
        _add_violation(
            violations,
            filename,
            first.entity_id,
            code,
            f'{description} {first.entity_id} overlaps {second.entity_id}.',
        )


def _validate_administrative(features, filename, violations):
    """Check country and municipality geometry without requiring full coverage."""
    countries = _features_with_geometry_types(
        _features_with_kind(features, 'country'),
        POLYGON_GEOMETRY_TYPES,
        filename,
        violations,
        'Country',
    )
    municipalities = _features_with_geometry_types(
        _features_with_kind(features, 'municipality'),
        POLYGON_GEOMETRY_TYPES,
        filename,
        violations,
        'Municipality',
    )
    _report_overlaps(
        countries,
        filename,
        violations,
        'country_overlap',
        'Country polygon',
    )
    _report_overlaps(
        municipalities,
        filename,
        violations,
        'municipality_overlap',
        'Municipality polygon',
    )

    countries_by_id = {country.entity_id: country for country in countries}
    for municipality in municipalities:
        country_id = municipality.properties.get('countryEntityId')
        if country_id is not None:
            country = countries_by_id.get(country_id)
            if country is None:
                _add_violation(
                    violations,
                    filename,
                    municipality.entity_id,
                    'unresolved_country',
                    f'Country {country_id} is not a country polygon in this file.',
                )
                continue
            is_contained = country.geometry.covers(municipality.geometry)
        else:
            is_contained = any(
                country.geometry.covers(municipality.geometry)
                for country in countries
            )

        if not is_contained:
            _add_violation(
                violations,
                filename,
                municipality.entity_id,
                'municipality_outside_country',
                'Municipality is not contained in an actual country polygon '
                'in this file.',
            )


def _validate_surface(features, collection, filename, violations):
    """Check surface separation and coverage against its declared rectangle."""
    coverage_extent = collection.get('coverageExtent')
    coverage_rectangle = None
    if coverage_extent is None:
        _add_violation(
            violations,
            filename,
            '',
            'missing_coverage_extent',
            'The surface collection has no declared coverageExtent rectangle.',
        )
    else:
        coverage_rectangle = box(*coverage_extent)
        for feature in features:
            if feature.is_valid and not coverage_rectangle.covers(feature.geometry):
                _add_violation(
                    violations,
                    filename,
                    feature.entity_id,
                    'outside_coverage',
                    'Surface geometry extends outside its declared '
                    'coverageExtent rectangle.',
                )

    surface_geometries = _features_with_geometry_types(
        features,
        POLYGON_GEOMETRY_TYPES | LINE_GEOMETRY_TYPES,
        filename,
        violations,
        'Surface',
    )
    areas = [
        feature for feature in surface_geometries
        if feature.geometry.geom_type in POLYGON_GEOMETRY_TYPES
    ]
    if coverage_rectangle is not None:
        physical_surface = unary_union([feature.geometry for feature in areas])
        if not physical_surface.covers(coverage_rectangle):
            _add_violation(
                violations,
                filename,
                '',
                'uncovered_coverage',
                'Surface areas do not fully cover their declared coverageExtent rectangle.',
            )
    _report_overlaps(
        areas,
        filename,
        violations,
        'surface_overlap',
        'Physical surface area',
    )


def _validate_green_areas(features, filename, violations):
    """Check shade ownership and containment without comparing unrelated areas."""
    polygon_features = _features_with_geometry_types(
        features,
        POLYGON_GEOMETRY_TYPES,
        filename,
        violations,
        'Green-area',
    )
    features_by_id = {feature.entity_id: feature for feature in polygon_features}
    shades = [
        feature for feature in polygon_features
        if feature.properties.get('kind') in {'shade', 'shade-area'}
        or 'greenAreaEntityId' in feature.properties
    ]

    for shade in shades:
        owner_id = shade.properties.get('greenAreaEntityId')
        owner = features_by_id.get(owner_id)
        owner_kind = owner.properties.get('kind') if owner is not None else None
        if owner is None or owner_kind not in GREEN_AREA_KINDS:
            _add_violation(
                violations,
                filename,
                shade.entity_id,
                'unresolved_green_area',
                f'Green-area owner {owner_id} does not resolve to a local green area.',
            )
            continue

        # covers accepts an equal or shared outline, but not a shade crossing a hole.
        if not owner.geometry.covers(shade.geometry):
            _add_violation(
                violations,
                filename,
                shade.entity_id,
                'shade_outside_owner',
                f'Shade is not contained in green-area owner {owner_id}.',
            )


def _validate_settlements(features, filename, violations):
    """Check optional settlement areas against their local point owners."""
    settlement_points = _features_with_geometry_types(
        [feature for feature in features if feature.geometry.geom_type == 'Point'],
        {'Point'},
        filename,
        violations,
        'Settlement point',
    )
    settlement_areas = _features_with_geometry_types(
        [feature for feature in features if feature.geometry.geom_type != 'Point'],
        POLYGON_GEOMETRY_TYPES,
        filename,
        violations,
        'Settlement area',
    )
    points_by_id = {settlement.entity_id: settlement for settlement in settlement_points}
    area_counts = {}

    for area in settlement_areas:
        settlement_id = area.properties.get('settlementEntityId')
        if settlement_id is None:
            _add_violation(
                violations,
                filename,
                area.entity_id,
                'missing_settlement_owner',
                'Settlement area has no settlementEntityId owner.',
            )
            continue

        area_counts[settlement_id] = area_counts.get(settlement_id, 0) + 1
        if area_counts[settlement_id] > 1:
            _add_violation(
                violations,
                filename,
                area.entity_id,
                'duplicate_settlement_area',
                f'Settlement {settlement_id} has more than one area.',
            )

        settlement = points_by_id.get(settlement_id)
        if settlement is None:
            _add_violation(
                violations,
                filename,
                area.entity_id,
                'unresolved_settlement',
                f'Settlement point {settlement_id} is not in this file.',
            )
        elif not area.geometry.covers(settlement.geometry):
            _add_violation(
                violations,
                filename,
                area.entity_id,
                'settlement_outside_area',
                f'Settlement point {settlement_id} is outside its linked area.',
            )


def _validate_building_positions(buildings, filename, violations):
    """Check each explicit label and icon position against its building footprint."""
    for building in buildings:
        for property_name, code, relation in (
            ('labelPoint', 'label_outside_building', 'inside'),
            ('iconPoint', 'icon_outside_building', 'covered'),
        ):
            position = building.properties.get(property_name)
            if position is None:
                continue
            position_geometry = Point(position[0], position[1])
            if relation == 'inside':
                is_on_owner = building.geometry.contains(position_geometry)
            else:
                is_on_owner = building.geometry.covers(position_geometry)
            if not is_on_owner:
                _add_violation(
                    violations,
                    filename,
                    building.entity_id,
                    code,
                    f'{property_name} is not on its own building footprint.',
                )


def _validate_entrances(entrances, buildings, filename, violations):
    """Check each entrance's local building owner and boundary position."""
    buildings_by_id = {building.entity_id: building for building in buildings}
    for entrance in entrances:
        building_id = entrance.properties.get('buildingEntityId')
        building = buildings_by_id.get(building_id)
        if building is None:
            _add_violation(
                violations,
                filename,
                entrance.entity_id,
                'unresolved_building',
                f'Building owner {building_id} is not a building in this file.',
            )
            continue
        if not building.geometry.boundary.covers(entrance.geometry):
            _add_violation(
                violations,
                filename,
                entrance.entity_id,
                'entrance_not_on_boundary',
                f'Entrance is not on building boundary {building_id}.',
            )


def _validate_buildings(features, filename, violations):
    """Check owner placements and entrances against their own building footprints."""
    building_features = [
        feature for feature in features
        if feature.geometry.geom_type in POLYGON_GEOMETRY_TYPES
    ]
    buildings = _features_with_geometry_types(
        building_features,
        POLYGON_GEOMETRY_TYPES,
        filename,
        violations,
        'Building',
    )
    entrance_features = [
        feature for feature in features
        if feature.geometry.geom_type not in POLYGON_GEOMETRY_TYPES
    ]
    entrances = _features_with_geometry_types(
        entrance_features,
        {'Point'},
        filename,
        violations,
        'Entrance',
    )
    _validate_building_positions(buildings, filename, violations)
    _validate_entrances(entrances, buildings, filename, violations)


def _validate_roads(features, filename, violations):
    """Check road endpoint references against local junction points."""
    # Restriction points are not road endpoints; their graph rules are checked elsewhere.
    endpoint_features = [
        feature for feature in features
        if feature.properties.get('kind') != 'restriction'
    ]
    road_geometries = _features_with_geometry_types(
        endpoint_features,
        {'Point', 'LineString'},
        filename,
        violations,
        'Road or junction',
    )
    junctions = [
        feature for feature in road_geometries
        if feature.geometry.geom_type == 'Point'
    ]
    roads = [
        feature for feature in road_geometries
        if feature.geometry.geom_type == 'LineString'
    ]
    junctions_by_id = {junction.entity_id: junction for junction in junctions}

    for road in roads:
        road_coordinates = list(road.geometry.coords)
        for reference_name, coordinate_index in (('startNode', 0), ('endNode', -1)):
            junction_id = road.properties.get(reference_name)
            if junction_id is None:
                continue
            junction = junctions_by_id.get(junction_id)
            if junction is None:
                _add_violation(
                    violations,
                    filename,
                    road.entity_id,
                    'unresolved_junction',
                    f'{reference_name} junction {junction_id} is not in this file.',
                )
                continue
            road_endpoint = tuple(road_coordinates[coordinate_index][:2])
            junction_position = tuple(junction.geometry.coords[0][:2])
            if road_endpoint != junction_position:
                _add_violation(
                    violations,
                    filename,
                    road.entity_id,
                    'junction_endpoint_mismatch',
                    f'{reference_name} does not match junction {junction_id} position.',
                )


def _contour_features(features, filename, violations):
    """Return valid contour lines and report a contour with a non-line geometry."""
    contours = _features_with_kind(features, 'contour')
    return _features_with_geometry_types(
        contours,
        {'LineString'},
        filename,
        violations,
        'Contour',
    )


def _closed_contours(contours, filename, violations):
    """Return valid rings and report closed contour lines that cannot form polygons."""
    closed = []
    for contour in contours:
        coordinates = list(contour.geometry.coords)
        if len(coordinates) < 4 or coordinates[0] != coordinates[-1]:
            continue
        polygon = Polygon(coordinates)
        if polygon.is_empty or not polygon.is_valid or polygon.area == 0:
            problem = 'zero area' if polygon.area == 0 else explain_validity(polygon)
            _add_violation(
                violations,
                filename,
                contour.entity_id,
                'invalid_contour_ring',
                f'Closed contour cannot form a valid ring: {problem}.',
            )
            continue
        # Do not buffer invalid source lines into replacement summit-check polygons.
        closed.append((contour, polygon, LinearRing(coordinates)))
    return closed


def _report_contour_crossings(contours, filename, violations):
    """Reuse the relief terrain check for different-elevation line crossings."""
    segments = []
    for contour in contours:
        coordinates = list(contour.geometry.coords)
        elevation = contour.properties.get('elevation')
        for start, end in zip(coordinates, coordinates[1:]):
            segments.append({
                'entityId': contour.entity_id,
                'level': elevation,
                'path': [start, end],
            })

    reported_pairs = set()
    for first, second in contour_crossing_pairs(segments):
        contour_pair = tuple(sorted((first['entityId'], second['entityId'])))
        if contour_pair in reported_pairs:
            continue
        reported_pairs.add(contour_pair)
        _add_violation(
            violations,
            filename,
            first['entityId'],
            'contour_crossing',
            f'Contour at {first["level"]} m crosses contour '
            f'{second["entityId"]} at {second["level"]} m.',
        )


def _ring_interior_is_higher(contour, polygon, closed_contours, summits):
    """Infer a ring's high side only when enclosed contour or summit facts agree."""
    elevation = contour.properties.get('elevation')
    interior_evidence = set()
    for other_contour, other_polygon, _ in closed_contours:
        if other_contour.entity_id == contour.entity_id:
            continue
        if not polygon.contains(other_polygon):
            continue
        other_elevation = other_contour.properties.get('elevation')
        if other_elevation > elevation:
            interior_evidence.add(True)
        elif other_elevation < elevation:
            interior_evidence.add(False)

    for summit in summits:
        summit_elevation = summit.properties.get('ele')
        if summit_elevation is None or summit_elevation <= elevation:
            continue
        if polygon.contains(summit.geometry):
            interior_evidence.add(True)

    if len(interior_evidence) != 1:
        return None
    return interior_evidence.pop()


def _report_contour_orientations(closed_contours, summits, filename, violations):
    """Check closed contour direction when same-file elevations identify its high side."""
    for contour, polygon, ring in closed_contours:
        interior_is_higher = _ring_interior_is_higher(
            contour,
            polygon,
            closed_contours,
            summits,
        )
        if interior_is_higher is None or ring.is_ccw == interior_is_higher:
            continue
        _add_violation(
            violations,
            filename,
            contour.entity_id,
            'contour_orientation',
            'Closed contour direction does not keep higher ground on its left.',
        )


def _report_summit_heights(summits, closed_contours, filename, violations):
    """Report only stored summit elevations contradicted by a higher enclosing contour."""
    contour_rings = [
        (contour.properties['elevation'], prep(polygon))
        for contour, polygon, _ in closed_contours
    ]
    for summit in summits:
        elevation = summit.properties.get('ele')
        if elevation is None:
            continue
        longitude, latitude = summit.geometry.coords[0][:2]
        contour_elevation = _enclosing_contour(
            contour_rings,
            longitude,
            latitude,
        )
        if contour_elevation is None or contour_elevation <= elevation:
            continue
        _add_violation(
            violations,
            filename,
            summit.entity_id,
            'summit_below_contour',
            f'Summit elevation {elevation} m is below enclosing contour '
            f'{contour_elevation} m.',
        )


def _validate_relief(features, filename, violations):
    """Check contour topology, supported orientation facts and summit elevations."""
    contours = _contour_features(features, filename, violations)
    summits = _features_with_geometry_types(
        _features_with_kind(features, 'summit'),
        {'Point'},
        filename,
        violations,
        'Summit',
    )
    closed_contours = _closed_contours(contours, filename, violations)
    _report_contour_crossings(contours, filename, violations)
    _report_contour_orientations(closed_contours, summits, filename, violations)
    _report_summit_heights(summits, closed_contours, filename, violations)


def _validate_canyon_rims(features, filename, violations):
    """Require independent, simple line geometry without river relationships."""
    rims = _features_with_geometry_types(
        features,
        {'LineString'},
        filename,
        violations,
        'Canyon rim',
    )
    for rim in rims:
        if not rim.geometry.is_simple:
            _add_violation(
                violations,
                filename,
                rim.entity_id,
                'invalid_rim_line',
                'Canyon-rim LineString is not simple.',
            )


def validate_file(filename, collection):
    """Return local geometry violations for one already structurally validated file."""
    file_name = Path(filename).name
    if file_name == 'transit-routes.json':
        return []
    if file_name not in GEOMETRY_FILES:
        return [{
            'file': file_name,
            'entityId': '',
            'code': 'unsupported_file',
            'message': 'No canonical geometry checks are defined for this file.',
        }]

    violations = []
    features = _read_features(file_name, collection, violations)
    if file_name == 'administrative.geojson':
        _validate_administrative(features, file_name, violations)
    elif file_name == 'surface.geojson':
        _validate_surface(features, collection, file_name, violations)
    elif file_name == 'green-areas.geojson':
        _validate_green_areas(features, file_name, violations)
    elif file_name == 'settlements.geojson':
        _validate_settlements(features, file_name, violations)
    elif file_name == 'buildings.geojson':
        _validate_buildings(features, file_name, violations)
    elif file_name == 'roads.geojson':
        _validate_roads(features, file_name, violations)
    elif file_name == 'relief.geojson':
        _validate_relief(features, file_name, violations)
    elif file_name == 'canyon-rims.geojson':
        _validate_canyon_rims(features, file_name, violations)

    violations.sort(key=lambda violation: (
        violation['entityId'],
        violation['code'],
        violation['message'],
    ))
    return violations


def main(argv=None):
    """Read and validate one GeoJSON file, returning a nonzero status on findings."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        'filename',
        type=Path,
        help='one canonical GeoJSON file to validate',
    )
    arguments = parser.parse_args(argv)

    try:
        collection = json.loads(arguments.filename.read_text(encoding='utf-8'))
    except (OSError, json.JSONDecodeError) as error:
        parser.exit(2, f'{arguments.filename}: {error}\n')

    violations = validate_file(arguments.filename, collection)
    print(json.dumps(violations, ensure_ascii=False))
    return 1 if violations else 0


if __name__ == '__main__':
    raise SystemExit(main())