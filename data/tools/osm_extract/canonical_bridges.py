"""Link bridge-tagged transport parts to stored bridge deck owners."""

from collections import defaultdict
from math import cos
from math import radians

from shapely.affinity import scale
from shapely.geometry import shape
from shapely.ops import unary_union


# OSM ways and separately drawn deck outlines commonly differ by a few metres.
MAPPING_TOLERANCE_METRES = 3
ROAD_PART_GEOMETRY_TYPES = frozenset({'LineString', 'MultiLineString'})
RAILWAY_PART_GEOMETRY_TYPES = frozenset({'Point', 'LineString', 'Polygon'})


def assign_bridge_links(
    road_document,
    railway_document,
    bridge_document,
    bridge_relation_members=None,
):
    """Set unambiguous bridgeEntityId links and report unresolved candidates.

    OSM bridge relations own their member ways. Other stored deck outlines are
    matched geometrically inside a local three-metre mapping tolerance.
    """
    bridge_relation_members = bridge_relation_members or {}
    deck_geometries = _bridge_deck_geometries(bridge_document)
    relation_deck_members = {
        entity_id: set(bridge_relation_members.get(entity_id, []))
        for entity_id in deck_geometries
        if entity_id.startswith('relation/')
    }
    buffered_deck_geometries = {
        entity_id: _buffer_deck_geometry(geometry)
        for entity_id, geometry in deck_geometries.items()
    }
    report = {
        'linkedCount': 0,
        'unlinkedWithoutDeckCount': 0,
        'reportedCases': [],
        'byDeck': {
            entity_id: {'linkedCount': 0, 'reportedCount': 0}
            for entity_id in sorted(deck_geometries)
        },
    }

    for document, geometry_types in (
        (road_document, ROAD_PART_GEOMETRY_TYPES),
        (railway_document, RAILWAY_PART_GEOMETRY_TYPES),
    ):
        for feature in document['features']:
            _assign_feature_bridge_link(
                feature,
                geometry_types,
                relation_deck_members,
                buffered_deck_geometries,
                report,
            )

    report['reportedCases'].sort(
        key=lambda item: (
            item['entityId'], item.get('entityPart', -1), item['reason']
        )
    )
    return report


def _bridge_deck_geometries(bridge_document):
    geometries_by_id = defaultdict(list)
    for feature in bridge_document['features']:
        properties = feature['properties']
        if properties.get('kind') != 'bridge' or feature.get('geometry') is None:
            continue
        geometries_by_id[properties['entityId']].append(shape(feature['geometry']))
    return {
        entity_id: unary_union(geometries)
        for entity_id, geometries in geometries_by_id.items()
    }


def _buffer_deck_geometry(deck_geometry):
    """Expand one WGS84 deck by the mapping tolerance in local metric units."""
    reference_latitude_radians = radians(deck_geometry.centroid.y)
    metres_per_longitude_degree = (
        111_412.84 * cos(reference_latitude_radians)
        - 93.5 * cos(3 * reference_latitude_radians)
        + 0.118 * cos(5 * reference_latitude_radians)
    )
    metres_per_latitude_degree = (
        111_132.92
        - 559.82 * cos(2 * reference_latitude_radians)
        + 1.175 * cos(4 * reference_latitude_radians)
        - 0.0023 * cos(6 * reference_latitude_radians)
    )
    local_deck_geometry = scale(
        deck_geometry,
        xfact=metres_per_longitude_degree,
        yfact=metres_per_latitude_degree,
        origin=(0, 0),
    )
    buffered_local_deck_geometry = local_deck_geometry.buffer(
        MAPPING_TOLERANCE_METRES
    )
    return scale(
        buffered_local_deck_geometry,
        xfact=1 / metres_per_longitude_degree,
        yfact=1 / metres_per_latitude_degree,
        origin=(0, 0),
    )


def _has_bridge_tag(properties):
    bridge_value = properties.get('bridge')
    return isinstance(bridge_value, str) and bridge_value not in ('', 'no')


def _source_entity_ids(properties):
    source_entity_ids = {properties.get('entityId')}
    source_entity_ids.update(
        membership.get('sourceEntityId')
        for membership in properties.get('sourceMemberships', [])
        if isinstance(membership, dict)
    )
    source_entity_ids.discard(None)
    return source_entity_ids


def _assign_feature_bridge_link(
    feature, geometry_types, relation_deck_members, buffered_deck_geometries, report
):
    properties = feature['properties']
    properties.pop('bridgeEntityId', None)
    if not _has_bridge_tag(properties):
        return

    geometry_value = feature.get('geometry')
    if (
        not isinstance(geometry_value, dict)
        or geometry_value.get('type') not in geometry_types
    ):
        return

    part_geometry = shape(geometry_value)
    source_entity_ids = _source_entity_ids(properties)
    relation_candidates = sorted(
        entity_id
        for entity_id, member_way_ids in relation_deck_members.items()
        if source_entity_ids & member_way_ids
    )
    if relation_candidates:
        _apply_candidates(
            feature, relation_candidates, 'multiple_candidate_decks', report
        )
        return

    intersecting_candidates = sorted(
        entity_id
        for entity_id, deck_geometry in buffered_deck_geometries.items()
        if deck_geometry.intersects(part_geometry)
    )
    contained_candidates = [
        entity_id
        for entity_id in intersecting_candidates
        if buffered_deck_geometries[entity_id].covers(part_geometry)
    ]
    partial_candidates = [
        entity_id
        for entity_id in intersecting_candidates
        if entity_id not in contained_candidates
    ]
    if partial_candidates:
        reason = (
            'multiple_candidate_decks'
            if len(intersecting_candidates) > 1
            else 'partially_on_deck'
        )
        _record_reported_case(
            feature, intersecting_candidates, reason, report
        )
        return

    if contained_candidates:
        _apply_candidates(
            feature, contained_candidates, 'multiple_candidate_decks', report
        )
        return

    report['unlinkedWithoutDeckCount'] += 1


def _apply_candidates(feature, candidate_entity_ids, ambiguous_reason, report):
    if len(candidate_entity_ids) == 1:
        feature['properties']['bridgeEntityId'] = candidate_entity_ids[0]
        report['linkedCount'] += 1
        report['byDeck'][candidate_entity_ids[0]]['linkedCount'] += 1
        return

    _record_reported_case(
        feature, candidate_entity_ids, ambiguous_reason, report
    )


def _record_reported_case(feature, candidate_entity_ids, reason, report):
    properties = feature['properties']
    case = {
        'entityId': properties['entityId'],
        'reason': reason,
        'candidateDeckEntityIds': candidate_entity_ids,
    }
    if 'entityPart' in properties:
        case['entityPart'] = properties['entityPart']
    report['reportedCases'].append(case)
    for entity_id in candidate_entity_ids:
        report['byDeck'][entity_id]['reportedCount'] += 1
