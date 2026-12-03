"""Validate geometry relationships owned by one canonical GeoJSON file."""

import argparse
import json
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from shapely.geometry import LineString, LinearRing, Point, Polygon, box, shape
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union
from shapely.prepared import prep
from shapely.strtree import STRtree
from shapely.validation import explain_validity

TOOLS_DIRECTORY = Path(__file__).resolve().parent
if str(TOOLS_DIRECTORY) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIRECTORY))

from contour_geometry import contour_crossing_pairs, enclosing_contour

ROAD_RECORD_KINDS = frozenset({'street', 'junction', 'restriction'})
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
    geometry: BaseGeometry | None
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
        is_geometryless_road_record = (
            filename == 'roads.geojson'
            and properties.get('kind') in {'street', 'restriction'}
            and feature.get('geometry') is None
        )
        if is_geometryless_road_record:
            # Streets and restrictions own graph facts without copying another Point geometry.
            features.append(FeatureGeometry(entity_id, properties, None, True))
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
        if feature.geometry is None:
            continue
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

    countries_by_id = _features_by_entity_id(countries)
    country_geometries = {
        entity_id: unary_union([country.geometry for country in country_parts])
        for entity_id, country_parts in countries_by_id.items()
    }
    municipalities_by_id = _features_by_entity_id(municipalities)
    for municipality in municipalities:
        country_id = municipality.properties.get('countryEntityId')
        if country_id is not None:
            country_geometry = country_geometries.get(country_id)
            if country_geometry is None:
                _add_violation(
                    violations,
                    filename,
                    municipality.entity_id,
                    'unresolved_country',
                    f'Country {country_id} is not a country polygon in this file.',
                )
                continue
            is_contained = country_geometry.covers(municipality.geometry)
        else:
            is_contained = any(
                country_geometry.covers(municipality.geometry)
                for country_geometry in country_geometries.values()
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
        label_position = municipality.properties.get('labelPoint')
        municipality_parts = municipalities_by_id[municipality.entity_id]
        municipality_geometry = unary_union([part.geometry for part in municipality_parts])
        if label_position is not None and not municipality_geometry.contains(Point(*label_position)):
            _add_violation(
                violations,
                filename,
                municipality.entity_id,
                'label_outside_municipality',
                'labelPoint is not inside its own municipality geometry.',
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
    _validate_surface_owners(features, filename, violations)


def _validate_surface_owners(features, filename, violations):
    """Resolve waterbody links and positions against this surface collection only."""
    features_by_id = {}
    for feature in features:
        features_by_id.setdefault(feature.entity_id, []).append(feature)

    for feature in features:
        properties = feature.properties
        river_id = properties.get('riverEntityId')
        if river_id is not None:
            river_features = features_by_id.get(river_id, [])
            if not river_features:
                _add_violation(
                    violations,
                    filename,
                    feature.entity_id,
                    'unresolved_river_line',
                    f'Waterbody line {river_id} is not in this surface file.',
                )
            elif any(
                river.properties.get('kind') not in {'river', 'stream', 'canal'}
                or river.geometry is None
                or river.geometry.geom_type != 'LineString'
                for river in river_features
            ):
                _add_violation(
                    violations,
                    filename,
                    feature.entity_id,
                    'invalid_river_line',
                    f'Waterbody line {river_id} must resolve to local river, stream or canal lines.',
                )

        owner_kind = properties.get('kind')
        owner_parts = [
            part for part in features_by_id[feature.entity_id]
            if part.properties.get('kind') == owner_kind
        ]
        owner_geometry = unary_union([part.geometry for part in owner_parts])
        for property_name, code in (
            ('labelPoint', 'label_outside_surface'),
            ('iconPoint', 'icon_outside_surface'),
        ):
            position = properties.get(property_name)
            if position is not None and not owner_geometry.covers(Point(*position)):
                _add_violation(
                    violations,
                    filename,
                    feature.entity_id,
                    code,
                    f'{property_name} is not on its own physical-surface geometry.',
                )


def _validate_green_areas(features, filename, violations):
    """Check green POI positions and one locally owned shade without comparing areas."""
    polygon_features = _features_with_geometry_types(
        features,
        POLYGON_GEOMETRY_TYPES,
        filename,
        violations,
        'Green-area',
    )
    features_by_id = {}
    for feature in polygon_features:
        features_by_id.setdefault(feature.entity_id, []).append(feature)

    shades = [
        feature for feature in polygon_features
        if feature.properties.get('kind') == 'shade'
        or 'greenAreaEntityId' in feature.properties
    ]
    shades_by_owner = {}
    shade_owners_by_id = {}

    for green_area in polygon_features:
        if green_area.properties.get('kind') == 'shade':
            continue
        green_area_parts = [
            part for part in features_by_id[green_area.entity_id]
            if part.properties.get('kind') == green_area.properties.get('kind')
        ]
        green_area_geometry = unary_union([part.geometry for part in green_area_parts])
        icon_position = green_area.properties.get('iconPoint')
        if icon_position is not None and not green_area_geometry.covers(Point(*icon_position)):
            _add_violation(
                violations,
                filename,
                green_area.entity_id,
                'icon_outside_green_area',
                'iconPoint is not on its own green-area geometry.',
            )
        label_line = green_area.properties.get('labelLine')
        if label_line is not None and not green_area_geometry.covers(LineString(label_line)):
            _add_violation(
                violations,
                filename,
                green_area.entity_id,
                'label_line_outside_green_area',
                'labelLine is not contained in its own green-area geometry.',
            )

    for shade in shades:
        owner_id = shade.properties.get('greenAreaEntityId')
        previous_owner_id = shade_owners_by_id.setdefault(shade.entity_id, owner_id)
        if previous_owner_id != owner_id:
            _add_violation(
                violations,
                filename,
                shade.entity_id,
                'ambiguous_green_area',
                'Split shade records do not share one green-area owner.',
            )

        owner_shade_ids = shades_by_owner.setdefault(owner_id, set())
        if shade.entity_id not in owner_shade_ids:
            owner_shade_ids.add(shade.entity_id)
            if len(owner_shade_ids) > 1:
                _add_violation(
                    violations,
                    filename,
                    shade.entity_id,
                    'duplicate_shade_owner',
                    f'Green-area owner {owner_id} has more than one shade.',
                )

        owners = features_by_id.get(owner_id, [])
        owner_kinds = {owner.properties.get('kind') for owner in owners}
        if not owners:
            _add_violation(
                violations,
                filename,
                shade.entity_id,
                'unresolved_green_area',
                f'Green-area owner {owner_id} does not resolve to this file.',
            )
            continue
        if len(owner_kinds) != 1 or 'shade' in owner_kinds:
            _add_violation(
                violations,
                filename,
                shade.entity_id,
                'ambiguous_green_area',
                f'Green-area owner {owner_id} does not resolve to one green-area kind.',
            )
            continue

        owner_geometry = unary_union([owner.geometry for owner in owners])
        # covers accepts an equal or shared outline, but not a shade crossing a hole.
        if not owner_geometry.covers(shade.geometry):
            _add_violation(
                violations,
                filename,
                shade.entity_id,
                'shade_outside_owner',
                f'Shade is not contained in green-area owner {owner_id}.',
            )


def _validate_settlements(features, filename, violations):
    """Check optional linked areas while allowing a settlement to own a polygon itself."""
    settlement_records = _features_with_geometry_types(
        _features_with_kind(features, 'settlement'),
        {'Point'} | POLYGON_GEOMETRY_TYPES,
        filename,
        violations,
        'Settlement',
    )
    settlement_areas = _features_with_geometry_types(
        _features_with_kind(features, 'settlement-area'),
        POLYGON_GEOMETRY_TYPES,
        filename,
        violations,
        'Settlement area',
    )
    points_by_id = {}
    for settlement in settlement_records:
        if settlement.geometry.geom_type == 'Point':
            points_by_id.setdefault(settlement.entity_id, []).append(settlement)
    areas_by_id = _features_by_entity_id(settlement_areas)
    area_ids_by_settlement = {}

    for area_id, area_parts in areas_by_id.items():
        settlement_ids = {area.properties.get('settlementEntityId') for area in area_parts}
        area = area_parts[0]
        if len(settlement_ids) != 1:
            _add_violation(
                violations,
                filename,
                area_id,
                'ambiguous_settlement_area',
                'Split settlement-area records do not share one settlement owner.',
            )
            continue
        settlement_id = next(iter(settlement_ids))
        if settlement_id is None:
            _add_violation(
                violations,
                filename,
                area.entity_id,
                'missing_settlement_owner',
                'Settlement area has no settlementEntityId owner.',
            )
            continue

        area_ids = area_ids_by_settlement.setdefault(settlement_id, set())
        area_ids.add(area_id)
        if len(area_ids) > 1:
            _add_violation(
                violations,
                filename,
                area_id,
                'duplicate_settlement_area',
                f'Settlement {settlement_id} has more than one area.',
            )

        settlements = points_by_id.get(settlement_id, [])
        if not settlements:
            _add_violation(
                violations,
                filename,
                area.entity_id,
                'unresolved_settlement',
                f'Settlement point {settlement_id} is not in this file.',
            )
            continue
        if len(settlements) > 1:
            first_settlement_geometry = settlements[0].geometry
            if any(not first_settlement_geometry.equals(item.geometry) for item in settlements[1:]):
                _add_violation(
                    violations,
                    filename,
                    area_id,
                    'ambiguous_settlement',
                    f'Settlement point {settlement_id} has different local positions.',
                )
                continue
        settlement = settlements[0]
        area_geometry = unary_union([part.geometry for part in area_parts])
        if not area_geometry.covers(settlement.geometry):
            _add_violation(
                violations,
                filename,
                area_id,
                'settlement_outside_area',
                f'Settlement point {settlement_id} is outside its linked area.',
            )


def _validate_building_positions(buildings, filename, violations):
    """Check explicit positions against the union of each split building footprint."""
    buildings_by_id = _features_by_entity_id(buildings)
    for building in buildings:
        owner_parts = buildings_by_id[building.entity_id]
        owner_geometry = unary_union([part.geometry for part in owner_parts])
        for property_name, code, relation in (
            ('labelPoint', 'label_outside_building', 'inside'),
            ('iconPoint', 'icon_outside_building', 'covered'),
        ):
            position = building.properties.get(property_name)
            if position is None:
                continue
            position_geometry = Point(position[0], position[1])
            if relation == 'inside':
                is_on_owner = owner_geometry.contains(position_geometry)
            else:
                is_on_owner = owner_geometry.covers(position_geometry)
            if not is_on_owner:
                _add_violation(
                    violations,
                    filename,
                    building.entity_id,
                    code,
                    f'{property_name} is not on its own building footprint.',
                )


def _validate_entrances(entrances, features, filename, violations):
    """Check each entrance's unambiguous building owner and boundary position."""
    features_by_id = _features_by_entity_id(features)
    for entrance in entrances:
        building_id = entrance.properties.get('buildingEntityId')
        building_parts = features_by_id.get(building_id, [])
        if not building_parts:
            _add_violation(
                violations,
                filename,
                entrance.entity_id,
                'unresolved_building',
                f'Building owner {building_id} is not a building in this file.',
            )
            continue
        building_kinds = {part.properties.get('kind') for part in building_parts}
        if building_kinds != {'building'} or any(
            part.geometry is None or part.geometry.geom_type not in POLYGON_GEOMETRY_TYPES
            for part in building_parts
        ):
            _add_violation(
                violations,
                filename,
                entrance.entity_id,
                'ambiguous_building',
                f'Building owner {building_id} does not resolve to one building kind.',
            )
            continue
        building_geometry = unary_union([part.geometry for part in building_parts])
        if not building_geometry.boundary.covers(entrance.geometry):
            _add_violation(
                violations,
                filename,
                entrance.entity_id,
                'entrance_not_on_boundary',
                f'Entrance is not on building boundary {building_id}.',
            )


def _validate_buildings(features, filename, violations):
    """Check owner placements and entrances against their own building footprints."""
    buildings = _features_with_geometry_types(
        _features_with_kind(features, 'building'),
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
    _validate_entrances(entrances, features, filename, violations)


def _features_by_entity_id(features):
    """Group same-file records without hiding split or ambiguous identities."""
    features_by_id = {}
    for feature in features:
        features_by_id.setdefault(feature.entity_id, []).append(feature)
    return features_by_id


def _road_endpoint_ids(road):
    """Return the graph node IDs stored at one road part's two endpoints."""
    return [road.properties.get('startNode'), road.properties.get('endNode')]


def _resolve_road_target(
    source,
    reference_name,
    target_id,
    expected_kind,
    features_by_id,
    filename,
    violations,
):
    """Resolve one road-local link by ID, kind and geometry role."""
    matches = features_by_id.get(target_id, [])
    if not matches:
        unresolved_code = f'unresolved_{expected_kind}'
        _add_violation(
            violations,
            filename,
            source.entity_id,
            unresolved_code,
            f'{reference_name} reference {target_id} is not in this roads file.',
        )
        return []

    target_kinds = {match.properties.get('kind') for match in matches}
    target_geometry_types = {
        match.geometry.geom_type if match.geometry is not None else None
        for match in matches
    }
    if len(target_kinds) > 1 or len(target_geometry_types) > 1:
        _add_violation(
            violations,
            filename,
            source.entity_id,
            'ambiguous_road_reference',
            f'{reference_name} reference {target_id} has multiple local kinds or geometry roles.',
        )
        return []

    target_kind = next(iter(target_kinds))
    target_geometry_type = next(iter(target_geometry_types))
    expected_geometry_type = {
        'junction': 'Point',
        'road': 'LineString',
        'street': None,
    }[expected_kind]
    has_expected_kind = (
        target_kind not in ROAD_RECORD_KINDS
        if expected_kind == 'road'
        else target_kind == expected_kind
    )
    if not has_expected_kind or target_geometry_type != expected_geometry_type:
        _add_violation(
            violations,
            filename,
            source.entity_id,
            'unsupported_road_reference',
            f'{reference_name} reference {target_id} is not a {expected_kind} with its required geometry.',
        )
        return []
    return matches


def _validate_restriction_via_nodes(
    restriction,
    via_node_ids,
    from_roads,
    to_roads,
    features_by_id,
    filename,
    violations,
    check_turn_junction,
):
    """Resolve via junction IDs and check a single-node turn against both road endpoints."""
    valid_via_nodes = []
    for via_node_id in via_node_ids:
        matches = _resolve_road_target(
            restriction,
            'viaNodes',
            via_node_id,
            'junction',
            features_by_id,
            filename,
            violations,
        )
        if matches:
            valid_via_nodes.append(via_node_id)
    if not check_turn_junction or len(valid_via_nodes) != len(via_node_ids) or not from_roads or not to_roads:
        return
    via_node_id = valid_via_nodes[0]
    from_endpoints = {
        node_id for road_feature in from_roads for node_id in _road_endpoint_ids(road_feature)
    }
    to_endpoints = {
        node_id for road_feature in to_roads for node_id in _road_endpoint_ids(road_feature)
    }
    if via_node_id not in from_endpoints or via_node_id not in to_endpoints:
        _add_violation(
            violations,
            filename,
            restriction.entity_id,
            'restriction_via_node_disconnected',
            'Restriction viaNodes do not connect its from and to roads.',
        )


def _validate_restriction_via_ways(restriction, via_way_ids, features_by_id, filename, violations):
    """Resolve every via road to a local road-line entity."""
    for via_way_id in via_way_ids:
        _resolve_road_target(
            restriction,
            'viaWays',
            via_way_id,
            'road',
            features_by_id,
            filename,
            violations,
        )


def _validate_road_restrictions(restrictions, features_by_id, filename, violations):
    """Check geometryless restrictions and resolve their local from/to/via targets."""
    for restriction in restrictions:
        from_roads = _resolve_road_target(
            restriction,
            'from',
            restriction.properties.get('from'),
            'road',
            features_by_id,
            filename,
            violations,
        )
        to_roads = _resolve_road_target(
            restriction,
            'to',
            restriction.properties.get('to'),
            'road',
            features_by_id,
            filename,
            violations,
        )
        via_node_ids = restriction.properties.get('viaNodes', [])
        via_way_ids = restriction.properties.get('viaWays', [])
        if not via_node_ids and not via_way_ids:
            _add_violation(
                violations,
                filename,
                restriction.entity_id,
                'restriction_missing_via',
                'Road restriction must name at least one viaNodes or viaWays reference.',
            )
            continue
        if via_node_ids:
            _validate_restriction_via_nodes(
                restriction,
                via_node_ids,
                from_roads,
                to_roads,
                features_by_id,
                filename,
                violations,
                not via_way_ids and len(via_node_ids) == 1,
            )
        if via_way_ids:
            _validate_restriction_via_ways(
                restriction,
                via_way_ids,
                features_by_id,
                filename,
                violations,
            )


def _validate_geometryless_road_records(streets, restrictions, filename, violations):
    """Require street names and restrictions to own no copied geometry."""
    geometryless_record_types = (
        (streets, 'street_has_geometry', 'A street is a geometryless road-name owner.'),
        (restrictions, 'restriction_has_geometry', 'A restriction has no copied junction geometry.'),
    )
    for records, code, message in geometryless_record_types:
        for feature in records:
            if feature.geometry is not None:
                _add_violation(violations, filename, feature.entity_id, code, message)


def _validate_nonrestriction_road_references(features, features_by_id, filename, violations):
    """Resolve road-local links outside restriction paths by their owned target roles."""
    for feature in features:
        street_id = feature.properties.get('streetEntityId')
        if street_id is not None:
            _resolve_road_target(
                feature, 'streetEntityId', street_id, 'street', features_by_id, filename, violations
            )
        if feature.properties.get('kind') in ROAD_RECORD_KINDS:
            for reference_name in ('startNode', 'endNode'):
                target_id = feature.properties.get(reference_name)
                if target_id is not None:
                    _resolve_road_target(
                        feature, reference_name, target_id, 'junction', features_by_id, filename, violations
                    )
        if feature.properties.get('kind') == 'restriction':
            continue
        for reference_name in ('from', 'to'):
            target_id = feature.properties.get(reference_name)
            if target_id is not None:
                _resolve_road_target(
                    feature, reference_name, target_id, 'road', features_by_id, filename, violations
                )
        for reference_name, expected_kind in (('viaNodes', 'junction'), ('viaWays', 'road')):
            for target_id in feature.properties.get(reference_name, []):
                _resolve_road_target(
                    feature, reference_name, target_id, expected_kind, features_by_id, filename, violations
                )


def _validate_road_endpoints(roads, features_by_id, filename, violations):
    """Match stored line endpoints to junction IDs, coordinates and levels."""
    for road_feature in roads:
        road_coordinates = list(road_feature.geometry.coords)
        road_layer = int(road_feature.properties.get('layer', '0'))
        for reference_name, coordinate_index in (('startNode', 0), ('endNode', -1)):
            junction_id = road_feature.properties.get(reference_name)
            if junction_id is None:
                continue
            junction_matches = _resolve_road_target(
                road_feature,
                reference_name,
                junction_id,
                'junction',
                features_by_id,
                filename,
                violations,
            )
            if not junction_matches:
                continue
            junction = junction_matches[0]
            road_endpoint = tuple(road_coordinates[coordinate_index][:2])
            junction_positions = {
                tuple(match.geometry.coords[0][:2])
                for match in junction_matches
            }
            if road_endpoint not in junction_positions:
                _add_violation(
                    violations,
                    filename,
                    road_feature.entity_id,
                    'junction_endpoint_mismatch',
                    f'{reference_name} does not match junction {junction_id} position.',
                )
            junction_level = junction.properties.get('level', 0)
            if road_layer != junction_level:
                _add_violation(
                    violations,
                    filename,
                    road_feature.entity_id,
                    'junction_level_mismatch',
                    f'Road layer {road_layer} does not match junction {junction_id} level {junction_level}.',
                )


def _validate_roads(features, filename, violations):
    """Check local graph IDs, road levels and geometryless turn restrictions."""
    features_by_id = _features_by_entity_id(features)
    _features_with_geometry_types(
        _features_with_kind(features, 'junction'),
        {'Point'},
        filename,
        violations,
        'Junction',
    )
    roads = _features_with_geometry_types(
        [feature for feature in features if feature.properties.get('kind') not in ROAD_RECORD_KINDS],
        {'LineString'},
        filename,
        violations,
        'Road',
    )
    streets = _features_with_kind(features, 'street')
    restrictions = _features_with_kind(features, 'restriction')
    _validate_geometryless_road_records(streets, restrictions, filename, violations)
    _validate_nonrestriction_road_references(features, features_by_id, filename, violations)
    _validate_road_endpoints(roads, features_by_id, filename, violations)
    _validate_road_restrictions(restrictions, features_by_id, filename, violations)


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
        contour_elevation = enclosing_contour(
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
    for summit in summits:
        icon_position = summit.properties.get('iconPoint')
        if icon_position is not None and not summit.geometry.covers(Point(*icon_position)):
            _add_violation(
                violations,
                filename,
                summit.entity_id,
                'icon_outside_summit',
                'iconPoint does not match its own summit position.',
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


def validate_files(collections):
    """Validate named GeoJSON collections in one process, preserving file-scoped rules."""
    if not isinstance(collections, dict):
        raise ValueError('Batch input must map canonical filenames to GeoJSON collections.')

    violations = []
    for filename in sorted(collections):
        if not isinstance(filename, str) or Path(filename).name != filename:
            raise ValueError(f'Batch filename must be a plain canonical filename: {filename!r}.')
        collection = collections[filename]
        if not isinstance(collection, dict):
            raise ValueError(f'{filename}: batch value must be a GeoJSON collection object.')
        violations.extend(validate_file(filename, collection))
    return violations


def main(argv=None):
    """Read one GeoJSON file or a batch from stdin and print structured findings."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        'filename',
        type=Path,
        nargs='?',
        help='one canonical GeoJSON file to validate',
    )
    parser.add_argument(
        '--batch',
        action='store_true',
        help='read a filename-to-GeoJSON object from stdin and validate it in one process',
    )
    arguments = parser.parse_args(argv)

    if arguments.batch:
        if arguments.filename is not None:
            parser.error('--batch reads its input from stdin and does not accept a filename')
        try:
            collections = json.loads(sys.stdin.read())
            violations = validate_files(collections)
        except (json.JSONDecodeError, TypeError, ValueError) as error:
            print(json.dumps({'error': {'message': str(error)}}, ensure_ascii=False))
            return 2
        print(json.dumps({'violations': violations}, ensure_ascii=False))
        return 0

    if arguments.filename is None:
        parser.error('a filename is required unless --batch is used')
    try:
        collection = json.loads(arguments.filename.read_text(encoding='utf-8'))
    except (OSError, json.JSONDecodeError) as error:
        parser.exit(2, f'{arguments.filename}: {error}\n')

    violations = validate_file(arguments.filename, collection)
    print(json.dumps(violations, ensure_ascii=False))
    return 1 if violations else 0


if __name__ == '__main__':
    raise SystemExit(main())