"""Pure normalization of raw road, street, junction, and restriction facts."""

from collections import defaultdict
from math import cos, isclose, radians

from shapely.geometry import shape
from shapely.ops import transform, unary_union
from shapely.strtree import STRtree

from .canonical_road_identity import (
    deterministic_local_street_id,
    merge_source_memberships,
)
from .geometry import clipped_features, geometry_features, rounded_geometry
from .identity import content_version, feature_content_version

MAJOR_KINDS = {
    'motorway', 'trunk', 'primary', 'secondary', 'tertiary',
    'motorway_link', 'trunk_link', 'primary_link', 'secondary_link',
}
ROAD_NODE_KINDS = {
    'traffic_signals', 'crossing', 'stop', 'give_way',
    'mini_roundabout', 'turning_circle',
}
ROAD_TAGS = (
    'bridge', 'tunnel', 'layer', 'oneway', 'access', 'motor_vehicle',
    'foot', 'bicycle', 'maxspeed', 'surface', 'lit', 'sac_scale',
    'smoothness', 'parking:left', 'parking:right', 'parking:both',
    'parking:lane:left', 'parking:lane:right', 'parking:lane:both',
    'junction', 'ref',
)
SETTLEMENT_PLACE_RANKS = {
    'city': 4,
    'town': 3,
    'village': 2,
    'hamlet': 1,
}
EARTH_RADIUS_METRES = 6_371_008.8
METRE_LENGTH_TOLERANCE = 1e-6


class RoadNormalizationError(ValueError):
    """A refused canonical road candidate with a complete source report."""

    def __init__(self, message, report):
        super().__init__(message)
        self.report = report


def _street_group_memberships(group, indexes):
    """Return the exact source identities that contribute to a street."""
    source_way_ids = group['sourceWayIds']
    contributors = [indexes['roads'][way_id]['identity'] for way_id in source_way_ids]
    contributors.extend(relation['identity'] for relation in group['streetRelations'])
    return merge_source_memberships(contributors)


def allocate_initial_street_identities(
    road_sources,
    approved_street_mappings=None,
    *,
    settlement_scope_index,
):
    """Create deterministic local identities for named raw street groups."""
    indexes = _source_indexes(road_sources)
    groups, _ = _street_groups(
        indexes,
        None,
        approved_street_mappings,
        settlement_scope_index=settlement_scope_index,
    )
    assignments = {}
    for group in groups:
        if not group['hasCanonicalName'] or group['entityId'] is not None:
            continue
        source_way_ids = tuple(sorted(
            group['sourceWayIds'], key=way_id_sort_key
        ))
        settlement_id = group['settlementEntityId']
        assignment_key = (settlement_id, source_way_ids)
        entity_id = deterministic_local_street_id(
            source_way_ids, settlement_id
        )
        source_memberships = _street_group_memberships(group, indexes)
        assignments[assignment_key] = {
            'entityId': entity_id,
            'entityVersion': content_version({
                'entityId': entity_id,
                'kind': 'street',
                'sourceMemberships': source_memberships,
            }),
            'sourceMemberships': source_memberships,
        }
    return assignments


def approved_street_mappings_from_roads(road_collection):
    """Select stored street identities backed by canonical road owners."""
    road_source_ids = {
        feature.get('properties', {}).get('entityId')
        for feature in road_collection.get('features', [])
        if feature.get('properties', {}).get('kind') != 'street'
    }
    return _street_mappings_from_roads(road_collection, road_source_ids)


def _street_mappings_from_roads(road_collection, included_source_ids):
    """Select prior streets with a source membership in the given road IDs."""
    features = (
        road_collection.get('features')
        if isinstance(road_collection, dict) else None
    )
    if not isinstance(features, list):
        raise ValueError('Prior canonical roads document must contain a feature list')
    mappings = []
    for feature in features:
        if not isinstance(feature, dict):
            raise ValueError(
                'Prior canonical roads document contains an invalid feature'
            )
        properties = feature.get('properties', {})
        if not isinstance(properties, dict):
            raise ValueError(
                'Prior canonical roads feature properties must be an object'
            )
        if properties.get('kind') != 'street':
            continue
        entity_id = properties.get('entityId')
        memberships = properties.get('sourceMemberships')
        if not isinstance(entity_id, str) or not isinstance(memberships, list):
            raise ValueError('Prior canonical street is missing its identity memberships')
        source_ids = {
            membership.get('sourceEntityId')
            for membership in memberships
            if isinstance(membership, dict)
        }
        if not source_ids & included_source_ids:
            continue
        mappings.append({
            'entityId': entity_id,
            'entityVersion': properties.get('entityVersion'),
            'sourceMemberships': memberships,
            'settlementEntityId': properties.get('settlementEntityId'),
        })
    return mappings


def build_settlement_scope_index(settlements_document):
    """Index eligible settlement polygons for import-time road scoping."""
    features = (
        settlements_document.get('features')
        if isinstance(settlements_document, dict) else None
    )
    if not isinstance(features, list):
        raise ValueError('Canonical settlements document must contain features')

    settlement_metadata = _eligible_settlement_metadata(features)
    geometries_by_settlement = _settlement_scope_geometries(
        features, settlement_metadata
    )
    settlement_ids = sorted(geometries_by_settlement)
    scope_geometries = [
        unary_union(geometries_by_settlement[settlement_id])
        for settlement_id in settlement_ids
    ]
    scope_ranks = {
        settlement_id: settlement_metadata['ranksByEntityId'][settlement_id]
        for settlement_id in settlement_ids
    }
    scope_names = settlement_metadata['namesByEntityId']
    return {
        'settlementEntityIds': settlement_ids,
        'settlementRanksByEntityId': scope_ranks,
        'settlementNamesByEntityId': scope_names,
        'geometries': scope_geometries,
        'tree': STRtree(scope_geometries),
    }


def _eligible_settlement_metadata(features):
    """Return known place ranks and eligible settlement names by entity ID."""
    settlement_ranks_by_id = {}
    settlement_names_by_id = {}
    settlement_places_by_id = {}
    for feature in features:
        properties = feature.get('properties', {})
        if properties.get('kind') != 'settlement':
            continue
        place = properties.get('place')
        entity_id = properties.get('entityId')
        if isinstance(entity_id, str) and entity_id:
            settlement_places_by_id[entity_id] = place
        if (
            place not in SETTLEMENT_PLACE_RANKS
        ):
            continue
        if not isinstance(entity_id, str) or not entity_id.strip():
            raise ValueError(
                f'Eligible {place} settlement requires a string entityId'
            )
        settlement_places_by_id[entity_id] = place
        settlement_ranks_by_id[entity_id] = SETTLEMENT_PLACE_RANKS[place]
        name = properties.get('name')
        if isinstance(name, str) and name.strip():
            settlement_names_by_id[entity_id] = name

    return {
        'ranksByEntityId': settlement_ranks_by_id,
        'namesByEntityId': settlement_names_by_id,
        'placesByEntityId': settlement_places_by_id,
    }


def _settlement_scope_geometries(features, settlement_metadata):
    """Group polygon geometries by their eligible settlement entity ID."""
    eligible_settlement_ids = set(settlement_metadata['ranksByEntityId'])
    geometries_by_settlement = defaultdict(list)
    for feature in features:
        properties = feature.get('properties', {})
        settlement_id = _scope_settlement_id(
            properties, eligible_settlement_ids,
            settlement_metadata['placesByEntityId'],
        )
        if settlement_id is None:
            continue

        geometry = feature.get('geometry')
        if not isinstance(geometry, dict) or geometry.get('type') not in (
            'Polygon', 'MultiPolygon'
        ):
            continue
        geometries_by_settlement[settlement_id].append(shape(geometry))
    return geometries_by_settlement


def _scope_settlement_id(properties, eligible_settlement_ids, known_places):
    """Resolve a settlement feature or area to its eligible scope identity."""
    feature_kind = properties.get('kind')
    if feature_kind == 'settlement':
        settlement_id = properties.get('entityId')
        return settlement_id if settlement_id in eligible_settlement_ids else None
    if feature_kind != 'settlement-area':
        return None

    settlement_id = properties.get('settlementEntityId')
    if settlement_id not in known_places:
        raise ValueError(
            f'Settlement area links to unknown settlementEntityId {settlement_id!r}'
        )
    if settlement_id not in eligible_settlement_ids:
        return None
    return settlement_id


def inspect_road_inventory(
    sources,
    street_identity_assignments=None,
    approved_street_mappings=None,
    *,
    settlement_scope_index,
):
    """Report street identity needs, ambiguous names, and graph references."""
    indexes = _source_indexes(sources)
    street_groups, raw_grouping_summary = _street_groups(
        indexes,
        street_identity_assignments,
        approved_street_mappings,
        settlement_scope_index=settlement_scope_index,
    )
    diagnostics = _inventory_diagnostics(
        indexes,
        street_groups,
        street_identity_assignments,
        approved_street_mappings,
        raw_grouping_summary,
    )
    return _road_inventory_report(sources, indexes, street_groups, diagnostics)


def _inventory_diagnostics(
    indexes, street_groups, assignments, approved_street_mappings,
    raw_grouping_summary,
):
    """Collect identity and graph findings before building the public report."""
    unresolved_restrictions = _unresolved_restriction_references(indexes)
    impossible_restrictions = _impossible_restriction_references(indexes)
    malformed_restrictions = _malformed_restrictions(indexes)
    source_name_conflicts = [
        {
            'settlementEntityId': group['settlementEntityId'],
            'sourceWayIds': group['sourceWayIds'],
            'conflictingNames': group['conflictingNames'],
        }
        for group in street_groups
        if group['conflictingNames']
    ]
    identity_conflicts = _street_identity_conflicts(street_groups, indexes)
    approved_mapping_conflicts = _approved_mapping_conflicts(
        street_groups, indexes, approved_street_mappings
    )
    unused_assignments = _unused_identity_assignments(street_groups, assignments)
    required_identities = [
        _public_group_key(group) for group in street_groups
        if group['hasCanonicalName'] and group['entityId'] is None
    ]
    english_only_names = [
        group['sourceWayIds'] for group in street_groups
        if group['sourceNames'].get('name:en')
        and not group['sourceNames'].get('name')
    ]
    ambiguous_groups = [
        _public_street_group(group)
        for group in street_groups
        if group['ambiguityReasons']
    ]
    return {
        'junctionPointIds': _junction_point_ids(indexes),
        'requiredStreetIdentities': required_identities,
        'englishOnlyStreetNames': english_only_names,
        'ambiguousSourceGroups': ambiguous_groups,
        'sourceNameConflicts': source_name_conflicts,
        'unresolvedRestrictionReferences': unresolved_restrictions,
        'impossibleRestrictionReferences': impossible_restrictions,
        'malformedRestrictions': malformed_restrictions,
        'identityConflicts': identity_conflicts,
        'approvedStreetMappingConflicts': approved_mapping_conflicts,
        'unusedStreetIdentityAssignments': unused_assignments,
        'associatedStreetConflicts': indexes['associatedStreetConflicts'],
        'scopeTies': indexes['scopeTies'],
        'waysInSeveralScopes': indexes['waysInSeveralScopes'],
        'waysResolvedByRank': indexes['waysResolvedByRank'],
        'rawGroupingSummary': raw_grouping_summary,
    }


def _road_inventory_report(sources, indexes, street_groups, diagnostics):
    """Make a JSON-ready inventory report with counts and source group IDs."""
    point_ids = diagnostics['junctionPointIds']
    required_identities = diagnostics['requiredStreetIdentities']
    english_only_names = diagnostics['englishOnlyStreetNames']
    ambiguous_groups = diagnostics['ambiguousSourceGroups']
    unresolved_restrictions = diagnostics['unresolvedRestrictionReferences']
    impossible_restrictions = diagnostics['impossibleRestrictionReferences']
    malformed_restrictions = diagnostics['malformedRestrictions']
    source_name_conflicts = diagnostics['sourceNameConflicts']
    identity_conflicts = diagnostics['identityConflicts']
    approved_mapping_conflicts = diagnostics['approvedStreetMappingConflicts']
    unused_assignments = diagnostics['unusedStreetIdentityAssignments']
    associated_street_conflicts = diagnostics['associatedStreetConflicts']
    scope_ties = diagnostics['scopeTies']
    ways_resolved_by_rank = diagnostics['waysResolvedByRank']
    raw_grouping_summary = diagnostics['rawGroupingSummary']
    out_of_scope_restrictions = sources.get('out_of_scope_restrictions', [])
    source_problems = [
        *sources.get('geometry_problems', []),
        *sources.get('source_problems', []),
    ]
    report = {
        'counts': _road_inventory_counts(
            sources, indexes, street_groups, diagnostics
        ),
        'streetGroups': [
            _public_street_group(group) for group in street_groups
        ],
        'requiredStreetIdentities': required_identities,
        'ambiguousSourceGroups': ambiguous_groups,
        'englishOnlyStreetNames': english_only_names,
        'junctionPointCandidateIds': sorted(point_ids),
        'sourceNameConflicts': source_name_conflicts,
        'unresolvedRestrictionReferences': unresolved_restrictions,
        'impossibleRestrictionReferences': impossible_restrictions,
        'malformedRestrictions': malformed_restrictions,
        'reviewedRestrictionIds': sources.get(
            'reviewed_restriction_ids', sorted(indexes['restrictions'])
        ),
        'outOfScopeRestrictionRelations': [
            {
                'entityId': source['identity']['entityId'],
                'reason': source['reason'],
            }
            for source in out_of_scope_restrictions
        ],
        'identityConflicts': identity_conflicts,
        'approvedStreetMappingConflicts': approved_mapping_conflicts,
        'unusedStreetIdentityAssignments': unused_assignments,
        'associatedStreetConflicts': associated_street_conflicts,
        'scopeTies': scope_ties,
        'waysResolvedByRank': ways_resolved_by_rank,
        'sourceProblems': source_problems,
    }
    report['isComplete'] = _inventory_has_no_blockers(diagnostics, source_problems)
    return report


def _road_inventory_counts(sources, indexes, street_groups, diagnostics):
    """Count source records and street identity findings for handoff reports."""
    restrictions = diagnostics['unresolvedRestrictionReferences']
    impossible_restrictions = diagnostics['impossibleRestrictionReferences']
    return {
        'roads': len(indexes['roads']),
        'junctionNodes': len(indexes['junction_nodes']),
        'junctionPointCandidates': len(diagnostics['junctionPointIds']),
        'streetRelations': len(indexes['associated_streets']),
        'restrictions': len(indexes['restrictions']),
        'rawRestrictionRelations': sources.get(
            'raw_restriction_count', len(indexes['restrictions'])
        ),
        'outOfScopeRestrictionRelations': len(
            sources.get('out_of_scope_restrictions', [])
        ),
        'logicalStreets': sum(
            group['hasCanonicalName'] for group in street_groups
        ),
        'scopedStreets': sum(
            group['hasCanonicalName']
            and group['settlementEntityId'] is not None
            for group in street_groups
        ),
        'unscopedStreets': sum(
            group['hasCanonicalName']
            and group['settlementEntityId'] is None
            for group in street_groups
        ),
        'waysInSeveralScopes': len(diagnostics['waysInSeveralScopes']),
        'scopeTies': len(diagnostics['scopeTies']),
        'waysResolvedByRank': len(diagnostics['waysResolvedByRank']),
        'initialStreetIdentityAllocations': len(
            diagnostics['requiredStreetIdentities']
        ),
        'ambiguousSourceGroups': len(diagnostics['ambiguousSourceGroups']),
        'unresolvedRestrictions': len(restrictions),
        'impossibleRestrictions': len(impossible_restrictions),
        'englishOnlyStreetNames': len(diagnostics['englishOnlyStreetNames']),
        'approvedStreetMappingConflicts': len(
            diagnostics['approvedStreetMappingConflicts']
        ),
        **diagnostics['rawGroupingSummary'],
    }


def _inventory_has_no_blockers(diagnostics, source_problems):
    """Require every identity, name, graph and acquisition issue be resolved."""
    blocking_findings = (
        diagnostics['requiredStreetIdentities'],
        diagnostics['sourceNameConflicts'],
        diagnostics['englishOnlyStreetNames'],
        diagnostics['unresolvedRestrictionReferences'],
        diagnostics['impossibleRestrictionReferences'],
        diagnostics['malformedRestrictions'],
        diagnostics['identityConflicts'],
        diagnostics['approvedStreetMappingConflicts'],
        diagnostics['unusedStreetIdentityAssignments'],
        diagnostics['associatedStreetConflicts'],
        diagnostics['scopeTies'],
        source_problems,
    )
    return not any(blocking_findings)


def normalize_roads(
    sources,
    street_identity_assignments=None,
    approved_street_mappings=None,
    *,
    settlement_scope_index,
):
    """Return canonical candidates only when every required fact is resolved.

    New street IDs must come from ``street_identity_assignments``. Previously
    approved street IDs are reused only when an explicit stored mapping names
    exactly the same raw way memberships.
    """
    inventory = inspect_road_inventory(
        sources,
        street_identity_assignments,
        approved_street_mappings,
        settlement_scope_index=settlement_scope_index,
    )
    if not inventory['isComplete']:
        raise RoadNormalizationError(
            'Raw road sources do not form a complete canonical candidate',
            inventory,
        )

    indexes = _source_indexes(sources)
    street_groups, _ = _street_groups(
        indexes,
        street_identity_assignments,
        approved_street_mappings,
        settlement_scope_index,
    )
    features = _road_feature_candidates(
        indexes, street_groups, inventory
    )
    features.extend(_street_features(street_groups))
    features.extend(_junction_features(indexes))
    features.extend(_restriction_features(indexes))
    features.sort(key=_feature_sort_key)
    _validate_candidate_ids(features)
    return {
        'type': 'FeatureCollection',
        'entitySchemaVersion': 2,
        'features': features,
    }


def _road_feature_candidates(indexes, street_groups, inventory):
    """Normalize ways and refuse selected roads without usable line parts."""
    features = []
    street_entity_id_by_way = _street_entity_ids_by_way(
        indexes, street_groups
    )
    for road in indexes['roads'].values():
        road_features = _road_features(
            road,
            indexes,
            indexes['detail_bbox'],
            street_entity_id_by_way,
            indexes['all_details'],
        )
        if not road_features:
            inventory['unemittedRoadGeometry'] = [
                *inventory.get('unemittedRoadGeometry', []),
                road['identity']['entityId'],
            ]
            inventory['isComplete'] = False
            raise RoadNormalizationError(
                'Selected road geometry produced no canonical line part',
                inventory,
            )
        features.extend(road_features)
    return features


def _street_entity_ids_by_way(indexes, street_groups):
    """Choose each way's street in its settlement with the longest share."""
    groups_by_way = defaultdict(list)
    for group in street_groups:
        if not group['hasCanonicalName'] or group['entityId'] is None:
            continue
        for way_id in group['sourceWayIds']:
            groups_by_way[way_id].append(group)

    entity_ids_by_way = {}
    scope_lengths_metres_by_way = indexes[
        'settlementIntersectionLengthsMetresByWay'
    ]
    for way_id, groups in groups_by_way.items():
        if len(groups) == 1:
            entity_ids_by_way[way_id] = groups[0]['entityId']
            continue
        intersection_lengths_metres = scope_lengths_metres_by_way[way_id]
        longest_length_metres = max(
            intersection_lengths_metres[group['settlementEntityId']]
            for group in groups
        )
        longest_groups = [
            group for group in groups
            if _same_length_metres(
                intersection_lengths_metres[group['settlementEntityId']],
                longest_length_metres,
            )
        ]
        if len(longest_groups) != 1:
            raise ValueError(f'{way_id}: settlement scope did not resolve uniquely')
        entity_ids_by_way[way_id] = longest_groups[0]['entityId']
    return entity_ids_by_way


def make_road_source_report(
    sources, inventory=None, *, settlement_scope_index
):
    """Keep raw source tags and acquisition identity in report metadata."""
    if inventory is None:
        inventory = inspect_road_inventory(
            sources, settlement_scope_index=settlement_scope_index
        )
    source_groups = (
        ('roads', 'roads'),
        ('junction_nodes', 'junctionNodes'),
        ('associated_streets', 'streetRelations'),
        ('restrictions', 'restrictions'),
        ('out_of_scope_restrictions', 'outOfScopeRestrictions'),
    )
    reported_sources = {}
    for source_key, report_key in source_groups:
        reported_sources[report_key] = [
            _reported_source(source)
            for source in sources[source_key]
        ]
    road_node_versions = {}
    for node_record in sources['road_node_identities']:
        node_identity = node_record['identity']
        membership = node_identity['sourceMemberships'][0]
        road_node_versions[membership['sourceEntityId']] = (
            membership['sourceEntityVersion']
        )
    return {
        'format': 'cg-map canonical road acquisition report v1',
        'input': sources.get('input'),
        'coverage': {
            'detailBounds': sources.get('detail_bbox'),
            'allDetails': sources.get('all_details', False),
            'majorRoadKinds': sorted(MAJOR_KINDS),
        },
        'sourceCounts': inventory['counts'],
        'sources': reported_sources,
        'roadNodeVersions': dict(sorted(road_node_versions.items())),
        'roadNodeTags': sources.get('road_node_tags', {}),
        'sourceProblems': [
            *sources.get('geometry_problems', []),
            *sources.get('source_problems', []),
        ],
        'inventory': inventory,
    }


def build_street_resolver(collection, sources):
    """Build an address resolver from explicit street lineage and raw names."""
    indexes = _source_indexes(sources)
    street_relation_ids = set(indexes['associated_streets'])
    relation_street_ids = {}
    street_ids_by_name = defaultdict(set)
    for feature in collection.get('features', []):
        properties = feature.get('properties', {})
        if properties.get('kind') != 'street':
            continue
        street_id = properties['entityId']
        memberships = properties.get('sourceMemberships', [])
        for membership in memberships:
            source_id = membership['sourceEntityId']
            if source_id in street_relation_ids:
                relation_street_ids[source_id] = street_id
        for property_name in ('name', 'name:en'):
            name = properties.get(property_name)
            if isinstance(name, str) and name.strip():
                street_ids_by_name[normalized_street_name(name)].add(street_id)
    return StreetResolver(relation_street_ids, street_ids_by_name)


class StreetResolver:
    """Resolve address references without name-only guesses or map geometry."""

    def __init__(self, relation_street_ids, street_ids_by_name):
        self._relation_street_ids = relation_street_ids
        self._street_ids_by_name = street_ids_by_name

    def resolve(self, address_name=None, address_relation_id=None):
        """Return a street ID or an explicit source conflict record."""
        if address_relation_id is not None:
            relation_id = _relation_entity_id(address_relation_id)
            street_id = self._relation_street_ids.get(relation_id)
            if street_id is not None:
                return {'streetEntityId': street_id}
            return {
                'conflict': 'unresolved_source_relation',
                'sourceRelationId': relation_id,
                'candidateStreetEntityIds': [],
            }
        if not isinstance(address_name, str) or not address_name.strip():
            return {
                'conflict': 'missing_source_street_reference',
                'sourceName': address_name,
                'candidateStreetEntityIds': [],
            }

        normalized_name = normalized_street_name(address_name)
        candidate_ids = sorted(self._street_ids_by_name.get(normalized_name, ()))
        if len(candidate_ids) == 1:
            return {'streetEntityId': candidate_ids[0]}
        conflict = (
            'ambiguous_source_name' if candidate_ids
            else 'unresolved_source_name'
        )
        return {
            'conflict': conflict,
            'sourceName': address_name,
            'candidateStreetEntityIds': candidate_ids,
        }


def _source_indexes(sources):
    """Validate raw record shape and index every source by its typed ID."""
    if not isinstance(sources, dict):
        raise ValueError('Road sources must be a mapping')
    source_keys = (
        'roads', 'road_node_identities', 'junction_nodes',
        'associated_streets', 'restrictions',
    )
    for source_key in source_keys:
        if not isinstance(sources.get(source_key), list):
            raise ValueError(f'Road sources must include a {source_key} list')
    detail_bbox = sources.get('detail_bbox')
    if not _valid_detail_bbox(detail_bbox):
        raise ValueError('Road sources must include valid detail bounds')

    roads = _index_records(sources['roads'], 'way', 'road')
    road_node_identities = _index_records(
        sources['road_node_identities'], 'node', 'road node membership'
    )
    junction_nodes = _index_records(
        sources['junction_nodes'], 'node', 'junction node'
    )
    associated_streets = _index_records(
        sources['associated_streets'], 'relation', 'associated street'
    )
    restrictions = _index_records(
        sources['restrictions'], 'relation', 'restriction'
    )
    _validate_road_records(roads, road_node_identities)
    _validate_junction_records(junction_nodes)
    _validate_road_node_positions(roads, junction_nodes)
    _validate_associated_streets(associated_streets, roads)
    _validate_restriction_records(restrictions)
    return {
        'roads': roads,
        'road_node_identities': road_node_identities,
        'junction_nodes': junction_nodes,
        'associated_streets': associated_streets,
        'restrictions': restrictions,
        'detail_bbox': tuple(detail_bbox),
        'all_details': bool(sources.get('all_details', False)),
    }


def _index_records(records, expected_kind, record_name):
    """Validate source identity and reject repeated raw objects."""
    indexed = {}
    for record in records:
        identity = record.get('identity') if isinstance(record, dict) else None
        entity_id, _ = _source_identity_fields(
            identity, expected_kind, record_name
        )
        if entity_id in indexed:
            raise ValueError(f'{entity_id}: duplicate raw {record_name}')
        indexed[entity_id] = record
    return indexed


def _source_identity_fields(identity, expected_kind, record_name):
    """Require typed OSM identity, source version, and explicit lineage."""
    if not isinstance(identity, dict):
        raise ValueError(f'Raw {record_name} has no identity')
    entity_id = identity.get('entityId')
    if not isinstance(entity_id, str):
        raise ValueError(f'Raw {record_name} has no typed entityId')
    prefix, separator, raw_id = entity_id.partition('/')
    if prefix != expected_kind or not separator or not raw_id.isdecimal():
        raise ValueError(f'{entity_id}: invalid raw {record_name} identity')
    numeric_id = int(raw_id)
    version = identity.get('entityVersion')
    if not isinstance(version, int) or isinstance(version, bool) or version < 1:
        raise ValueError(f'{entity_id}: invalid raw entityVersion')
    _validate_memberships(
        identity.get('sourceMemberships'), entity_id, version
    )
    return entity_id, numeric_id


def _validate_memberships(memberships, entity_id, entity_version):
    """Require explicit, complete, deterministically ordered source lineage."""
    if not isinstance(memberships, list) or not memberships:
        raise ValueError(f'{entity_id}: sourceMemberships must be nonempty')
    keys = []
    source_ids = []
    for membership in memberships:
        if not isinstance(membership, dict):
            raise ValueError(f'{entity_id}: source membership must be a mapping')
        source_id = membership.get('sourceEntityId')
        version = membership.get('sourceEntityVersion')
        if not isinstance(source_id, str) or not source_id:
            raise ValueError(f'{entity_id}: source membership has no entity ID')
        if not isinstance(version, int) or isinstance(version, bool) or version < 1:
            raise ValueError(f'{entity_id}: source membership has invalid version')
        keys.append((source_id, str(version)))
        source_ids.append(source_id)
    if keys != sorted(set(keys)):
        raise ValueError(f'{entity_id}: source memberships must be unique and sorted')
    if len(source_ids) != len(set(source_ids)):
        raise ValueError(f'{entity_id}: source entity has conflicting memberships')
    own_version = _entity_version(memberships, entity_id)
    if own_version != entity_version:
        raise ValueError(f'{entity_id}: source memberships omit its own identity')


def _entity_version(memberships, entity_id):
    """Return the version attached to a raw identity's direct membership."""
    for membership in memberships:
        if membership['sourceEntityId'] == entity_id:
            return membership['sourceEntityVersion']
    return None


def _validate_road_records(roads, road_node_identities):
    """Require way geometry and exact source identities for all member nodes."""
    for entity_id, road in roads.items():
        tags = road.get('tags')
        geometry = road.get('geometry')
        node_ids = road.get('nodeIds')
        if not isinstance(tags, dict) or not tags.get('highway'):
            raise ValueError(f'{entity_id}: raw road is missing highway tags')
        coordinates = (
            geometry.get('coordinates')
            if isinstance(geometry, dict) else None
        )
        if (
            not isinstance(geometry, dict)
            or geometry.get('type') != 'LineString'
            or not isinstance(coordinates, list)
            or len(coordinates) < 2
        ):
            raise ValueError(f'{entity_id}: raw road needs a LineString')
        if not isinstance(node_ids, list) or len(node_ids) != len(coordinates):
            raise ValueError(f'{entity_id}: raw way nodes do not match its geometry')
        if any(not _valid_osm_id(node_id) for node_id in node_ids):
            raise ValueError(f'{entity_id}: raw way has an invalid node ID')
        if any(not _valid_coordinate(coordinate) for coordinate in coordinates):
            raise ValueError(f'{entity_id}: raw road has an invalid coordinate')
        expected_node_ids = {
            f'node/{node_id}' for node_id in node_ids
        }
        if any(node_id not in road_node_identities for node_id in expected_node_ids):
            raise ValueError(
                f'{entity_id}: node memberships do not match raw way nodes'
            )


def _validate_junction_records(junction_nodes):
    """Require raw point metadata for every emitted graph node."""
    for entity_id, node in junction_nodes.items():
        coordinates = node.get('coordinates')
        if (
            not isinstance(node.get('tags'), dict)
            or not _valid_coordinate(coordinates)
        ):
            raise ValueError(f'{entity_id}: raw junction needs valid point facts')
        if node.get('id') != _numeric_entity_id(entity_id):
            raise ValueError(f'{entity_id}: raw junction ID does not match identity')


def _validate_road_node_positions(roads, junction_nodes):
    """Require one exact PBF coordinate per raw node ID across selected ways."""
    coordinates_by_node = {}
    for road in roads.values():
        for node_id, coordinate in zip(
            road['nodeIds'], road['geometry']['coordinates']
        ):
            previous_coordinate = coordinates_by_node.get(node_id)
            if previous_coordinate is not None and not _same_pbf_position(
                previous_coordinate, coordinate
            ):
                raise ValueError(
                    f'node/{node_id}: selected ways disagree on source position'
                )
            coordinates_by_node[node_id] = coordinate
    for entity_id, node in junction_nodes.items():
        source_position = coordinates_by_node.get(_numeric_entity_id(entity_id))
        if source_position is not None and not _same_pbf_position(
            source_position, node['coordinates']
        ):
            raise ValueError(f'{entity_id}: node position disagrees with raw ways')


def _validate_associated_streets(associated_streets, roads):
    """Require relation way members and raw tags, without name inference."""
    road_ids = {
        _numeric_entity_id(entity_id) for entity_id in roads
    }
    for entity_id, relation in associated_streets.items():
        if not isinstance(relation.get('tags'), dict):
            raise ValueError(f'{entity_id}: associatedStreet has no raw tags')
        way_ids = relation.get('wayIds')
        if not isinstance(way_ids, list) or any(
            not _valid_osm_id(way_id) for way_id in way_ids
        ):
            raise ValueError(f'{entity_id}: associatedStreet has invalid way IDs')
        if not set(way_ids) & road_ids:
            raise ValueError(f'{entity_id}: associatedStreet has no selected roads')


def _validate_restriction_records(restrictions):
    """Require preserved raw member roles, even when they are unresolved."""
    for entity_id, restriction in restrictions.items():
        if not isinstance(restriction.get('tags'), dict):
            raise ValueError(f'{entity_id}: restriction has no raw tags')
        for field in ('fromWays', 'toWays', 'viaNodes', 'viaWays'):
            ids = restriction.get(field)
            if not isinstance(ids, list) or any(
                not _valid_osm_id(raw_id) for raw_id in ids
            ):
                raise ValueError(f'{entity_id}: restriction has invalid {field}')


def _street_groups(
    indexes, assignments, approved_mappings, settlement_scope_index
):
    """Group named ways within their highest-ranked intersected settlements."""
    assignments = _normalized_assignments(assignments)
    approved_mappings = _normalized_approved_mappings(approved_mappings)
    way_group_keys = {}
    way_scope_lengths_metres = {}
    candidate_scope_lengths_metres_by_way = {}
    ways_resolved_by_rank = []
    group_way_ids = defaultdict(list)
    for way_id, road in indexes['roads'].items():
        name = road['tags'].get('name')
        if not isinstance(name, str) or not name.strip():
            continue
        candidate_lengths_metres = _settlement_intersection_lengths(
            road, settlement_scope_index
        )
        candidate_scope_lengths_metres_by_way[way_id] = candidate_lengths_metres
        scope_lengths_metres = _highest_rank_scope_lengths(
            candidate_lengths_metres, settlement_scope_index
        )
        if len(scope_lengths_metres) < len(candidate_lengths_metres):
            ways_resolved_by_rank.append(way_id)
        way_scope_lengths_metres[way_id] = scope_lengths_metres
        scope_ids = sorted(scope_lengths_metres) or [None]
        normalized_name = normalized_street_name(name)
        group_keys = [(scope_id, normalized_name) for scope_id in scope_ids]
        way_group_keys[way_id] = group_keys
        for group_key in group_keys:
            group_way_ids[group_key].append(way_id)

    groups, relation_conflicts = _build_named_street_groups(
        indexes, group_way_ids, way_group_keys
    )
    _append_english_only_groups(groups, indexes)
    indexes['settlementIntersectionLengthsMetresByWay'] = (
        way_scope_lengths_metres
    )
    indexes['waysInSeveralScopes'] = sorted(
        way_id for way_id, lengths_metres in (
            candidate_scope_lengths_metres_by_way.items()
        )
        if len(lengths_metres) > 1
    )
    indexes['scopeTies'] = _settlement_scope_ties(way_scope_lengths_metres)
    indexes['waysResolvedByRank'] = sorted(ways_resolved_by_rank)
    indexes['associatedStreetConflicts'] = relation_conflicts
    raw_grouping_summary = _raw_grouping_summary(groups)
    _assign_street_identities(groups, indexes, assignments, approved_mappings)
    return groups, raw_grouping_summary


def _highest_rank_scope_lengths(candidate_lengths_metres, scope_index):
    """Keep intersections for only the highest-ranked eligible place."""
    if not candidate_lengths_metres:
        return {}
    settlement_ranks_by_id = scope_index['settlementRanksByEntityId']
    highest_rank = max(
        settlement_ranks_by_id[settlement_id]
        for settlement_id in candidate_lengths_metres
    )
    return {
        settlement_id: length_metres
        for settlement_id, length_metres in candidate_lengths_metres.items()
        if settlement_ranks_by_id[settlement_id] == highest_rank
    }


def _build_named_street_groups(indexes, group_way_ids, way_group_keys):
    """Build normalized groups and report relation assignment conflicts."""
    relations_by_group, relation_conflicts = _associated_street_group_assignments(
        indexes, way_group_keys
    )
    groups = []
    for group_key, way_ids in sorted(
        group_way_ids.items(), key=lambda item: _group_sort_key(item[0], item[1])
    ):
        settlement_id, _ = group_key
        group = _street_group(
            way_ids,
            relations_by_group.get(group_key, []),
            indexes,
            settlement_id,
        )
        if len(group['streetRelationIds']) > 1:
            relation_conflicts.append({
                'entityId': group['streetRelationIds'][0],
                'reason': 'multiple_associated_street_relations_for_group',
                **_public_group_key(group),
                'associatedStreetRelationIds': group['streetRelationIds'],
            })
        groups.append(group)
    return groups, relation_conflicts


def _settlement_intersection_lengths(road, settlement_scope_index):
    """Return positive settlement intersection lengths in local metres."""
    road_geometry = shape(road['geometry'])
    candidate_indexes = settlement_scope_index['tree'].query(road_geometry)
    intersection_lengths_metres = {}
    reference_latitude = road_geometry.centroid.y
    for candidate_index in candidate_indexes:
        settlement_id = settlement_scope_index['settlementEntityIds'][candidate_index]
        settlement_geometry = settlement_scope_index['geometries'][candidate_index]
        intersection = road_geometry.intersection(settlement_geometry)
        if intersection.is_empty:
            continue
        length_metres = _local_equirectangular_length_metres(
            intersection, reference_latitude
        )
        if length_metres > 0:
            intersection_lengths_metres[settlement_id] = length_metres
    return dict(sorted(intersection_lengths_metres.items()))


def _local_equirectangular_length_metres(geometry, reference_latitude):
    """Project a nearby WGS84 geometry to local equirectangular metres."""
    longitude_scale = cos(radians(reference_latitude))

    def project_coordinates(longitude, latitude):
        return (
            EARTH_RADIUS_METRES * radians(longitude) * longitude_scale,
            EARTH_RADIUS_METRES * radians(latitude),
        )

    return transform(project_coordinates, geometry).length


def _associated_street_group_assignments(indexes, way_group_keys):
    """Reuse a relation only when all its ways resolve to one street group."""
    relations_by_group = defaultdict(list)
    way_ids_by_group = defaultdict(list)
    conflicts = []
    for way_id, group_keys in way_group_keys.items():
        for group_key in group_keys:
            way_ids_by_group[group_key].append(way_id)
    for relation in indexes['associated_streets'].values():
        way_ids = [f'way/{way_id}' for way_id in relation['wayIds']]
        group_keys = {
            group_key
            for way_id in way_ids
            for group_key in way_group_keys.get(way_id, ())
        }
        if (
            not way_ids
            or any(way_id not in way_group_keys for way_id in way_ids)
            or len(group_keys) != 1
        ):
            conflicts.append({
                'entityId': relation['identity']['entityId'],
                'reason': 'associated_street_spans_street_groups',
                'sourceWayIds': way_ids,
                'currentGroups': [
                    {
                        'settlementEntityId': group_key[0],
                        'normalizedName': group_key[1],
                        'sourceWayIds': sorted(
                            way_ids_by_group[group_key], key=way_id_sort_key
                        ),
                    }
                    for group_key in sorted(
                        group_keys, key=lambda key: (key[0] or '', key[1])
                    )
                ],
            })
            continue
        group_key = next(iter(group_keys))
        relations_by_group[group_key].append(relation)
    return relations_by_group, conflicts


def _append_english_only_groups(groups, indexes):
    """Keep the existing adoption blocker for ways with no primary name."""
    for way_id, road in indexes['roads'].items():
        tags = road['tags']
        if (
            not isinstance(tags.get('name:en'), str)
            or not tags['name:en'].strip()
            or (isinstance(tags.get('name'), str) and tags['name'].strip())
        ):
            continue
        groups.append(_street_group([way_id], [], indexes, None))


def _settlement_scope_ties(way_scope_lengths_metres):
    """List ways with equal longest intersections among top-ranked scopes."""
    ties = []
    for way_id, lengths_metres in sorted(way_scope_lengths_metres.items()):
        if len(lengths_metres) < 2:
            continue
        longest_length_metres = max(lengths_metres.values())
        longest_settlement_ids = [
            settlement_id for settlement_id, length_metres in lengths_metres.items()
            if _same_length_metres(length_metres, longest_length_metres)
        ]
        if len(longest_settlement_ids) < 2:
            continue
        ties.append({
            'wayId': way_id,
            'settlementEntityIds': longest_settlement_ids,
            'intersectionLengthsMetres': [
                {
                    'settlementEntityId': settlement_id,
                    'lengthMetres': lengths_metres[settlement_id],
                }
                for settlement_id in longest_settlement_ids
            ],
        })
    return ties


def _same_length_metres(first_length_metres, second_length_metres):
    """Treat one micrometre or less of projection noise as an equal share."""
    return isclose(
        first_length_metres,
        second_length_metres,
        rel_tol=1e-12,
        abs_tol=METRE_LENGTH_TOLERANCE,
    )


def _group_sort_key(group_key, way_ids):
    """Sort scoped groups deterministically before source membership assembly."""
    settlement_id, normalized_name = group_key
    return (
        settlement_id or '',
        normalized_name,
        tuple(way_id_sort_key(way_id) for way_id in way_ids),
    )


def _raw_grouping_summary(raw_groups):
    """Count name groups and exact source name sets before identity allocation."""
    named_groups = [group for group in raw_groups if group['normalizedNameKeys']]
    unique_name_sets = {
        tuple(sorted(
            (property_name, tuple(values))
            for property_name, values in group['sourceNames'].items()
        ))
        for group in named_groups
    }
    ambiguous_group_count = sum(
        bool(group['ambiguityReasons']) for group in named_groups
    )
    ambiguity_reason_count = sum(
        len(set(group['ambiguityReasons'])) for group in named_groups
    )
    return {
        'rawNamedSourceComponents': len(named_groups),
        'uniqueRawNameSets': len(unique_name_sets),
        'rawAmbiguousSourceGroups': ambiguous_group_count,
        'rawAmbiguityReasons': ambiguity_reason_count,
    }


def _street_group(way_ids, relations, indexes, settlement_id):
    """Describe one same-name street group and its source contributors."""
    source_way_ids = sorted(way_ids, key=way_id_sort_key)
    relations.sort(key=lambda relation: _numeric_entity_id(
        relation['identity']['entityId']
    ))
    names = _group_names(source_way_ids, relations, indexes)
    normalized_name_keys = {
        (property_name, normalized_street_name(value))
        for property_name, values in names.items()
        for value in values
    }
    conflicts = _conflicting_names(source_way_ids, relations, indexes)
    name_properties = _street_name_properties(
        source_way_ids, relations, indexes
    )
    relation_ids = [
        relation['identity']['entityId'] for relation in relations
    ]
    return {
        'sourceWayIds': source_way_ids,
        'settlementEntityId': settlement_id,
        'sourceNames': names,
        'normalizedNameKeys': normalized_name_keys,
        'streetRelationIds': relation_ids,
        'streetRelations': relations,
        'conflictingNames': conflicts,
        'hasCanonicalName': bool(name_properties.get('name')),
        'ambiguityReasons': [],
        'entityId': None,
        'entityVersion': None,
        'identitySource': None,
        'sourceMemberships': [],
        'nameProperties': name_properties,
    }


def _group_names(source_way_ids, relations, indexes):
    """Collect exact source name values for honest report metadata."""
    values_by_property = {'name': set(), 'name:en': set()}
    for way_id in source_way_ids:
        road = indexes['roads'][way_id]
        _add_name_values(values_by_property, road['tags'])
    for relation in relations:
        _add_name_values(values_by_property, relation['tags'])
    return {
        property_name: sorted(values)
        for property_name, values in values_by_property.items()
        if values
    }


def _add_name_values(values_by_property, tags):
    """Keep nonblank raw name values without normalizing their spelling."""
    for property_name in values_by_property:
        value = tags.get(property_name)
        if isinstance(value, str) and value.strip():
            values_by_property[property_name].add(value)


def _conflicting_names(source_way_ids, relations, indexes):
    """Flag incompatible raw names rather than selecting one source silently."""
    values_by_property = {'name': [], 'name:en': []}
    for way_id in source_way_ids:
        _append_names(values_by_property, indexes['roads'][way_id]['tags'])
    for relation in relations:
        _append_names(values_by_property, relation['tags'])
    return {
        property_name: sorted(values)
        for property_name, values in values_by_property.items()
        if len({normalized_street_name(value) for value in values}) > 1
    }


def _append_names(values_by_property, tags):
    """Append nonblank name facts to the component's consistency check."""
    for property_name in values_by_property:
        value = tags.get(property_name)
        if isinstance(value, str) and value.strip():
            values_by_property[property_name].append(value)


def _street_name_properties(source_way_ids, relations, indexes):
    """Choose normalized street labels only when raw names agree."""
    properties = {}
    for property_name in ('name', 'name:en'):
        relation_values = [
            relation['tags'][property_name]
            for relation in relations
            if isinstance(relation['tags'].get(property_name), str)
            and relation['tags'][property_name].strip()
        ]
        way_values = [
            indexes['roads'][way_id]['tags'][property_name]
            for way_id in source_way_ids
            if isinstance(
                indexes['roads'][way_id]['tags'].get(property_name), str
            ) and indexes['roads'][way_id]['tags'][property_name].strip()
        ]
        values = relation_values or way_values
        normalized_values = {normalized_street_name(value) for value in values}
        if len(normalized_values) == 1:
            properties[property_name] = min(values)
    return properties


def _street_assignment_key(group):
    """Address an identity assignment by scope and exact member ways."""
    return (
        group['settlementEntityId'],
        tuple(group['sourceWayIds']),
    )


def _assign_street_identities(groups, indexes, assignments, approved_mappings):
    """Use explicit relation IDs or complete caller-owned identity mappings."""
    road_ids = set(indexes['roads'])
    raw_entity_ids = (
        road_ids | set(indexes['junction_nodes']) | set(indexes['restrictions'])
    )
    for group in groups:
        if not group['hasCanonicalName']:
            continue
        group_key = _street_assignment_key(group)
        caller_identity = assignments.get(group_key)
        expected_memberships = _street_memberships(group, indexes)
        expected_source_ids = {
            member['sourceEntityId'] for member in expected_memberships
        }
        approved = _matching_approved_mapping(
            expected_source_ids,
            approved_mappings,
            group['settlementEntityId'],
        )
        if caller_identity is not None:
            _validate_street_identity(
                caller_identity, expected_memberships, group_key
            )
        selected_identity, identity_source = _select_street_identity(
            group,
            indexes,
            caller_identity,
            approved,
            expected_memberships,
        )
        if selected_identity is None:
            continue
        _record_street_identity(
            group,
            selected_identity,
            expected_source_ids,
            expected_memberships,
            group_key,
            identity_source,
            raw_entity_ids,
        )


def _select_street_identity(
    group, indexes, caller_identity, approved, expected_memberships
):
    """Apply explicit relation, prior membership, and caller identity precedence."""
    relation_ids = group['streetRelationIds']
    if len(relation_ids) == 1:
        relation_id = relation_ids[0]
        relation = indexes['associated_streets'][relation_id]
        selected_identity = {
            'entityId': relation_id,
            'entityVersion': relation['identity']['entityVersion'],
            'sourceMemberships': expected_memberships,
        }
        if caller_identity and caller_identity['entityId'] != relation_id:
            group['ambiguityReasons'].append(
                'caller_identity_conflicts_with_explicit_street_relation'
            )
        if len(approved) > 1:
            group['ambiguityReasons'].append('multiple_approved_street_mappings')
        elif approved and approved[0]['entityId'] != relation_id:
            group['ambiguityReasons'].append(
                'approved_mapping_conflicts_with_explicit_street_relation'
            )
        return selected_identity, 'street_relation'

    if len(approved) == 1:
        selected_identity = {
            'entityId': approved[0]['entityId'],
            'entityVersion': approved[0]['entityVersion'],
            'sourceMemberships': expected_memberships,
        }
        if caller_identity and caller_identity['entityId'] != selected_identity['entityId']:
            group['ambiguityReasons'].append(
                'caller_identity_conflicts_with_approved_mapping'
            )
        return selected_identity, 'approved_source_membership'
    if len(approved) > 1:
        group['ambiguityReasons'].append('multiple_approved_street_mappings')
        return caller_identity, 'caller_assignment'
    if len(relation_ids) > 1:
        return caller_identity, 'caller_assignment'
    return caller_identity, 'caller_assignment'


def _record_street_identity(
    group, identity, expected_source_ids, expected_memberships, group_key,
    identity_source, raw_entity_ids,
):
    """Keep the chosen street ID and attach current raw memberships."""
    _validate_street_identity(identity, expected_memberships, group_key)
    entity_id = identity['entityId']
    if entity_id in raw_entity_ids:
        group['ambiguityReasons'].append(
            f'canonical_street_id_collides_with_raw_entity:{entity_id}'
        )
    if entity_id.startswith(('node/', 'way/', 'relation/')) and entity_id not in expected_source_ids:
        group['ambiguityReasons'].append(
            f'canonical_street_id_is_not_a_source_member:{entity_id}'
        )
    group['entityId'] = entity_id
    group['entityVersion'] = identity['entityVersion']
    group['identitySource'] = identity_source
    group['identity'] = {
        'entityId': identity['entityId'],
        'entityVersion': identity['entityVersion'],
        'sourceMemberships': expected_memberships,
    }
    group['sourceMemberships'] = expected_memberships


def _street_memberships(group, indexes):
    """Retain each raw way and relation that contributed to one street."""
    source_way_ids = group['sourceWayIds']
    contributors = [indexes['roads'][way_id]['identity'] for way_id in source_way_ids]
    contributors.extend(relation['identity'] for relation in group['streetRelations'])
    return merge_source_memberships(contributors)


def _validate_identity_shape(identity, source_group):
    """Require caller identity fields and explicit source memberships."""
    if not isinstance(identity, dict):
        raise ValueError(f'{source_group}: street identity must be a mapping')
    entity_id = identity.get('entityId')
    if not isinstance(entity_id, str) or not entity_id.strip():
        raise ValueError(f'{source_group}: street identity needs an entityId')
    if 'kind' in identity and identity['kind'] != 'street':
        raise ValueError(f'{entity_id}: street identity kind must be street')
    if 'entityVersion' not in identity:
        raise ValueError(f'{entity_id}: street identity needs an entityVersion')
    memberships = identity.get('sourceMemberships')
    if not isinstance(memberships, list) or not memberships:
        raise ValueError(f'{entity_id}: street identity needs source memberships')
    for membership in memberships:
        if not isinstance(membership, dict):
            raise ValueError(f'{entity_id}: invalid street source membership')
        source_id = membership.get('sourceEntityId')
        source_version = membership.get('sourceEntityVersion')
        if (
            not isinstance(source_id, str)
            or not source_id.strip()
            or not isinstance(source_version, int)
            or isinstance(source_version, bool)
            or source_version < 1
        ):
            raise ValueError(f'{entity_id}: invalid street source membership')


def _validate_street_identity(identity, expected_memberships, source_group):
    """Require exact current source IDs and versions for a street identity."""
    _validate_identity_shape(identity, source_group)
    if identity['sourceMemberships'] != expected_memberships:
        raise ValueError(
            f"{identity['entityId']}: street source memberships do not match "
            f'{source_group}'
        )


def _normalized_assignments(assignments):
    """Normalize legacy and settlement-scoped assignment keys."""
    if assignments is None:
        return {}
    if not isinstance(assignments, dict):
        raise ValueError('Street identity assignments must be a mapping')
    normalized = {}
    for raw_key, identity in assignments.items():
        settlement_id, raw_way_ids = _split_assignment_key(raw_key)
        if not raw_way_ids:
            raise ValueError('Street assignment keys must be nonempty way-ID tuples')
        if any(not _is_way_entity_id(way_id) for way_id in raw_way_ids):
            raise ValueError('Street assignment keys must use typed way IDs')
        if len(set(raw_way_ids)) != len(raw_way_ids):
            raise ValueError('Street assignment keys must contain unique way IDs')
        source_way_ids = tuple(sorted(raw_way_ids, key=way_id_sort_key))
        group_key = (settlement_id, source_way_ids)
        if group_key in normalized:
            raise ValueError(f'{group_key}: duplicate street identity assignment')
        _validate_identity_shape(identity, group_key)
        normalized[group_key] = identity
    return normalized


def _split_assignment_key(raw_key):
    """Require the scoped settlement-ID and way-ID tuple shape."""
    if (
        isinstance(raw_key, tuple)
        and len(raw_key) == 2
        and isinstance(raw_key[1], tuple)
    ):
        settlement_id, way_ids = raw_key
        if settlement_id is not None and not _is_typed_entity_id(settlement_id):
            raise ValueError('Street assignment scope must be a typed entity ID')
        if not way_ids:
            raise ValueError('Street assignment keys must contain way IDs')
        return settlement_id, way_ids
    raise ValueError(
        'Street assignment keys must be (settlementEntityId, way-ID tuple)'
    )


def _normalized_approved_mappings(approved_mappings):
    """Validate stored street IDs and their explicit raw way membership."""
    if approved_mappings is None:
        return []
    if not isinstance(approved_mappings, list):
        raise ValueError('Approved street mappings must be a list')
    normalized = []
    for mapping in approved_mappings:
        identity = mapping
        _validate_identity_shape(identity, 'approved street mapping')
        settlement_id = identity.get('settlementEntityId')
        if settlement_id is not None and not _is_typed_entity_id(settlement_id):
            raise ValueError(
                f"{identity['entityId']}: invalid approved settlement identity"
            )
        source_ids = [
            membership['sourceEntityId']
            for membership in identity['sourceMemberships']
        ]
        if len(set(source_ids)) != len(source_ids):
            raise ValueError(
                f"{identity['entityId']}: approved mapping repeats source IDs"
            )
        normalized.append({
            'identity': identity,
            'sourceEntityIds': tuple(sorted(source_ids)),
            'settlementEntityId': identity.get('settlementEntityId'),
        })
    return normalized


def _matching_approved_mapping(
    source_entity_ids, approved_mappings, settlement_id
):
    """Match exact stored source memberships, never geometry or names."""
    source_ids = tuple(sorted(source_entity_ids))
    return [
        mapping['identity']
        for mapping in approved_mappings
        if mapping['sourceEntityIds'] == source_ids
        and mapping['settlementEntityId'] == settlement_id
    ]


def _unused_identity_assignments(groups, assignments):
    """Report assignments that do not match a discovered raw source group."""
    normalized = _normalized_assignments(assignments)
    known_groups = {
        _street_assignment_key(group) for group in groups
        if group['hasCanonicalName']
    }
    return [
        _public_group_key({
            'settlementEntityId': group_key[0],
            'sourceWayIds': list(group_key[1]),
        })
        for group_key in sorted(
            normalized, key=lambda key: (key[0] or '', key[1])
        )
        if group_key not in known_groups
    ]


def _street_identity_conflicts(groups, indexes):
    """Report duplicate or raw-ID-colliding canonical street IDs."""
    raw_ids = (
        set(indexes['roads']) | set(indexes['junction_nodes'])
        | set(indexes['restrictions'])
    )
    owners = defaultdict(list)
    conflicts = []
    for group in groups:
        entity_id = group['entityId']
        if entity_id is None:
            continue
        owners[entity_id].append(_street_assignment_key(group))
        if entity_id in raw_ids:
            conflicts.append({
                'entityId': entity_id,
                'settlementEntityId': group['settlementEntityId'],
                'sourceWayIds': group['sourceWayIds'],
                'reason': 'canonical_street_id_collides_with_raw_entity',
            })
        for reason in group['ambiguityReasons']:
            if reason.startswith((
                'caller_identity_conflicts_',
                'approved_mapping_conflicts_',
                'multiple_approved_street_mappings',
                'canonical_street_id_is_not_a_source_member:',
            )):
                conflicts.append({
                    'entityId': entity_id,
                    'settlementEntityId': group['settlementEntityId'],
                    'sourceWayIds': group['sourceWayIds'],
                    'reason': reason,
                })
    for entity_id, groups_for_id in owners.items():
        if len(groups_for_id) > 1:
            conflicts.append({
                'entityId': entity_id,
                'streetGroups': groups_for_id,
                'reason': 'canonical_street_id_is_reused',
            })
    return conflicts


def _approved_mapping_conflicts(groups, indexes, approved_mappings):
    """Report stored identities split, merged, or changed by raw memberships."""
    if not approved_mappings:
        return []
    mappings = _normalized_approved_mappings(approved_mappings)
    group_source_ids = []
    group_way_ids = []
    group_settlement_ids = []
    for group in groups:
        memberships = _street_memberships(group, indexes)
        group_source_ids.append({
            member['sourceEntityId'] for member in memberships
        })
        group_way_ids.append(set(group['sourceWayIds']))
        group_settlement_ids.append(group['settlementEntityId'])

    unmatched_mappings = []
    mapping_matches_by_group = defaultdict(list)
    conflicts = []
    for mapping in mappings:
        source_ids = set(mapping['sourceEntityIds'])
        exact_group_exists = any(
            source_ids == group_ids
            and mapping['settlementEntityId'] == group_settlement_ids[index]
            for index, group_ids in enumerate(group_source_ids)
        )
        if exact_group_exists:
            continue

        source_way_ids = {
            source_id for source_id in source_ids
            if _is_way_entity_id(source_id)
        }
        matching_group_indexes = [
            group_index for group_index, way_ids in enumerate(group_way_ids)
            if source_way_ids & way_ids
            and mapping['settlementEntityId'] == group_settlement_ids[group_index]
        ]
        unmatched_mappings.append((mapping, matching_group_indexes))
        for group_index in matching_group_indexes:
            mapping_matches_by_group[group_index].append(mapping)

    for mapping, matching_group_indexes in unmatched_mappings:
        entity_id = mapping['identity']['entityId']
        if len(matching_group_indexes) > 1:
            conflicts.append({
                'entityId': entity_id,
                'reason': 'approved_identity_split_across_current_street_groups',
                'currentSourceWayGroups': [
                    groups[index]['sourceWayIds']
                    for index in matching_group_indexes
                ],
            })
        elif not matching_group_indexes:
            conflicts.append({
                'entityId': entity_id,
                'reason': 'approved_identity_matches_no_current_source_group',
                'sourceEntityIds': list(mapping['sourceEntityIds']),
            })
        else:
            group_index = matching_group_indexes[0]
            overlapping_mappings = mapping_matches_by_group[group_index]
            if len(overlapping_mappings) > 1:
                conflicts.append({
                    'entityId': entity_id,
                    'reason': 'approved_identities_merge_into_current_street_group',
                    'currentSourceWayIds': groups[group_index]['sourceWayIds'],
                    'approvedEntityIds': sorted({
                        item['identity']['entityId']
                        for item in overlapping_mappings
                    }),
                })
            else:
                conflicts.append({
                    'entityId': entity_id,
                    'reason': 'approved_identity_source_membership_changed',
                    'currentSourceWayIds': groups[group_index]['sourceWayIds'],
                    'sourceEntityIds': list(mapping['sourceEntityIds']),
                })
    return conflicts


def _unresolved_restriction_references(indexes):
    """List raw restriction IDs that do not resolve within the road file."""
    road_ids = {
        _numeric_entity_id(entity_id) for entity_id in indexes['roads']
    }
    node_ids = {
        _numeric_entity_id(entity_id)
        for entity_id in indexes['junction_nodes']
    }
    unresolved = []
    for restriction in indexes['restrictions'].values():
        missing_ways = sorted({
            *restriction['fromWays'], *restriction['toWays'],
            *restriction['viaWays'],
        } - road_ids)
        missing_nodes = sorted(set(restriction['viaNodes']) - node_ids)
        if not missing_ways and not missing_nodes:
            continue
        unresolved.append({
            'entityId': restriction['identity']['entityId'],
            'missingWayIds': missing_ways,
            'missingNodeIds': missing_nodes,
        })
    return unresolved


def _impossible_restriction_references(indexes):
    """Report turn restrictions whose raw member ways share no graph vertex."""
    impossible = []
    for restriction in indexes['restrictions'].values():
        if len(restriction['fromWays']) != 1 or len(restriction['toWays']) != 1:
            continue
        from_way_id = restriction['fromWays'][0]
        to_way_id = restriction['toWays'][0]
        route_way_ids = [from_way_id, *restriction['viaWays'], to_way_id]
        if any(f'way/{way_id}' not in indexes['roads'] for way_id in route_way_ids):
            continue

        disconnected_way_transitions = []
        for left_way_id, right_way_id in zip(route_way_ids, route_way_ids[1:]):
            left_way = indexes['roads'][f'way/{left_way_id}']
            right_way = indexes['roads'][f'way/{right_way_id}']
            shared_node_ids = set(left_way['nodeIds']) & set(right_way['nodeIds'])
            if not shared_node_ids:
                disconnected_way_transitions.append([
                    f'way/{left_way_id}', f'way/{right_way_id}'
                ])

        way_node_ids = {
            node_id
            for way_id in route_way_ids
            for node_id in indexes['roads'][f'way/{way_id}']['nodeIds']
        }
        unconnected_via_node_ids = sorted({
            node_id for node_id in restriction['viaNodes']
            if node_id not in way_node_ids
        })
        if restriction['viaNodes'] and not restriction['viaWays']:
            from_node_ids = set(
                indexes['roads'][f'way/{from_way_id}']['nodeIds']
            )
            to_node_ids = set(
                indexes['roads'][f'way/{to_way_id}']['nodeIds']
            )
            unconnected_via_node_ids = sorted({
                node_id for node_id in restriction['viaNodes']
                if node_id not in from_node_ids or node_id not in to_node_ids
            })

        if not disconnected_way_transitions and not unconnected_via_node_ids:
            continue
        impossible.append({
            'entityId': restriction['identity']['entityId'],
            'unconnectedViaNodeIds': unconnected_via_node_ids,
            'disconnectedWayTransitions': disconnected_way_transitions,
        })
    return impossible


def _malformed_restrictions(indexes):
    """Report restrictions whose raw roles cannot map to canonical fields."""
    malformed = []
    for restriction in indexes['restrictions'].values():
        tags = restriction['tags']
        problems = []
        if len(restriction['fromWays']) != 1:
            problems.append('expected_one_from_way')
        if len(restriction['toWays']) != 1:
            problems.append('expected_one_to_way')
        if not restriction['viaNodes'] and not restriction['viaWays']:
            problems.append('missing_via_member')
        if not isinstance(tags.get('restriction'), str) or not tags['restriction'].strip():
            problems.append('missing_restriction_tag')
        if problems:
            malformed.append({
                'entityId': restriction['identity']['entityId'],
                'problems': problems,
            })
    return malformed


def _road_features(
    road, indexes, detail_bbox, street_entity_id_by_way, all_details
):
    """Normalize one selected way and retain clipped parts under its ID."""
    identity = road['identity']
    tags = road['tags']
    source_memberships = _road_source_memberships(road, indexes)
    properties = {
        'kind': tags['highway'],
        'sourceMemberships': source_memberships,
    }
    street_entity_id = street_entity_id_by_way.get(identity['entityId'])
    if street_entity_id is not None:
        properties['streetEntityId'] = street_entity_id
    for tag in ROAD_TAGS:
        value = tags.get(tag)
        if isinstance(value, str) and value:
            properties[tag] = value
    source_identity = {
        'entityId': identity['entityId'],
        'entityVersion': identity['entityVersion'],
        'sourceMemberships': source_memberships,
    }
    all_inside_detail = all(
        _contains(detail_bbox, coordinate)
        for coordinate in road['geometry']['coordinates']
    )
    if all_details or tags['highway'] in MAJOR_KINDS or all_inside_detail:
        features = geometry_features(road['geometry'], source_identity, properties)
    else:
        features = clipped_features(
            road['geometry'], detail_bbox, source_identity, properties
        )
    _add_way_endpoint_ids(features, road)
    return features


def _add_way_endpoint_ids(features, road):
    """Retain raw way endpoint IDs only where the output endpoint is exact."""
    first_source_point = rounded_geometry(road['geometry']['coordinates'][0])
    last_source_point = rounded_geometry(road['geometry']['coordinates'][-1])
    for feature in features:
        coordinates = feature['geometry']['coordinates']
        properties = feature['properties']
        if coordinates[0] == first_source_point:
            properties['startNode'] = f"node/{road['nodeIds'][0]}"
        if coordinates[-1] == last_source_point:
            properties['endNode'] = f"node/{road['nodeIds'][-1]}"


def _road_source_memberships(road, indexes):
    """Retain the selected way and every raw node contributing its geometry."""
    return merge_source_memberships(_road_source_identities(road, indexes))


def _road_source_identities(road, indexes):
    """Return the way identity and its exact raw node identities."""
    node_identities = [
        indexes['road_node_identities'][f'node/{node_id}']['identity']
        for node_id in sorted(set(road['nodeIds']))
    ]
    return [road['identity'], *node_identities]


def _street_features(street_groups):
    """Emit geometryless street owners with all raw way/relation lineage."""
    features = []
    for group in street_groups:
        if not group['hasCanonicalName']:
            continue
        properties = {
            'kind': 'street',
            **group['identity'],
            **group['nameProperties'],
        }
        if group['settlementEntityId'] is not None:
            properties['settlementEntityId'] = group['settlementEntityId']
        feature = {
            'type': 'Feature',
            'geometry': None,
            'properties': properties,
        }
        properties['entityVersion'] = feature_content_version(feature)
        features.append(feature)
    return features


def _road_node_memberships_by_node(indexes):
    """Index selected-way ownership for each raw graph node."""
    memberships_by_node = defaultdict(list)
    for road in indexes['roads'].values():
        for node_id in set(road['nodeIds']):
            memberships_by_node[node_id].append(road['identity'])
    return memberships_by_node


def _junction_features(indexes):
    """Emit actual PBF graph nodes with node-owned tags and lineage."""
    way_memberships_by_node = _road_node_memberships_by_node(indexes)

    features = []
    for node in indexes['junction_nodes'].values():
        identity = node['identity']
        road_memberships = way_memberships_by_node.get(node['id'], ())
        has_selected_road_membership = bool(road_memberships)
        if not _has_explicit_junction_point(
            node['tags'],
            node['buildingMember'],
            has_selected_road_membership,
        ):
            continue
        properties = {
            'kind': 'junction',
            'entityId': identity['entityId'],
            'entityVersion': identity['entityVersion'],
            'sourceMemberships': merge_source_memberships([
                identity,
                *road_memberships,
            ]),
        }
        junction_kind = _junction_kind(node['tags'])
        if junction_kind is not None:
            properties['junctionKind'] = junction_kind
        node_level = _explicit_node_level(node['tags'])
        if node_level is not None:
            properties['level'] = node_level
        for tag in ('crossing', 'traffic_signals', 'entrance', 'junction', 'ref', 'layer'):
            if tag == 'entrance' and node['buildingMember']:
                continue
            value = node['tags'].get(tag)
            if isinstance(value, str) and value:
                properties[tag] = value
        features.append({
            'type': 'Feature',
            'geometry': {
                'type': 'Point',
                'coordinates': rounded_geometry(node['coordinates']),
            },
            'properties': properties,
        })
    return features


def _junction_point_ids(indexes):
    """List nodes with explicit source metadata owned by the road file."""
    way_memberships_by_node = _road_node_memberships_by_node(indexes)
    return {
        entity_id
        for entity_id, node in indexes['junction_nodes'].items()
        if _has_explicit_junction_point(
            node['tags'],
            node['buildingMember'],
            bool(way_memberships_by_node.get(node['id'])),
        )
    }


def _restriction_features(indexes):
    """Emit geometryless restrictions with raw local OSM member IDs."""
    features = []
    for restriction in indexes['restrictions'].values():
        identity = restriction['identity']
        from_way_id = restriction['fromWays'][0]
        to_way_id = restriction['toWays'][0]
        contributors = [identity]
        referenced_way_ids = {
            *restriction['fromWays'], *restriction['toWays'],
            *restriction['viaWays'],
        }
        contributors.extend(
            identity
            for way_id in sorted(referenced_way_ids)
            for identity in _road_source_identities(
                indexes['roads'][f'way/{way_id}'], indexes
            )
        )
        contributors.extend(
            indexes['junction_nodes'][f'node/{node_id}']['identity']
            for node_id in sorted(set(restriction['viaNodes']))
        )
        properties = {
            'kind': 'restriction',
            'entityId': identity['entityId'],
            'entityVersion': identity['entityVersion'],
            'sourceMemberships': merge_source_memberships(contributors),
            'from': f'way/{from_way_id}',
            'to': f'way/{to_way_id}',
            'restriction': restriction['tags']['restriction'],
        }
        if restriction['viaNodes']:
            properties['viaNodes'] = [
                f'node/{node_id}' for node_id in restriction['viaNodes']
            ]
        if restriction['viaWays']:
            properties['viaWays'] = [
                f'way/{way_id}' for way_id in restriction['viaWays']
            ]
        features.append({
            'type': 'Feature',
            'geometry': None,
            'properties': properties,
        })
    return features


def _validate_candidate_ids(features):
    """Reject duplicate entity IDs while allowing declared split road parts."""
    seen = set()
    entity_kinds = defaultdict(set)
    for feature in features:
        properties = feature['properties']
        entity_id = properties['entityId']
        entity_part = properties.get('entityPart')
        identity_key = (entity_id, entity_part)
        if identity_key in seen:
            raise ValueError(f'{entity_id}: duplicate canonical entity part')
        seen.add(identity_key)
        entity_kinds[entity_id].add(properties['kind'])
    duplicated_ids = [
        entity_id for entity_id, kinds in entity_kinds.items()
        if len(kinds) > 1
    ]
    if duplicated_ids:
        raise ValueError(
            'Canonical entity IDs have multiple owners: '
            + ', '.join(sorted(duplicated_ids))
        )


def _feature_sort_key(feature):
    """Sort by typed entity ID, part, and stable canonical JSON bytes."""
    properties = feature['properties']
    return (
        properties['entityId'],
        properties.get('entityPart', -1),
        str(properties['kind']),
    )


def _public_street_group(group):
    """Return JSON-ready street lineage and identity diagnostics."""
    return {
        'sourceWayIds': list(group['sourceWayIds']),
        'settlementEntityId': group['settlementEntityId'],
        'sourceNames': group['sourceNames'],
        'streetRelationIds': list(group['streetRelationIds']),
        'entityId': group['entityId'],
        'identitySource': group['identitySource'],
        'ambiguityReasons': sorted(set(group['ambiguityReasons'])),
        'conflictingNames': group['conflictingNames'],
    }


def _public_group_key(group):
    """Return the scoped street key used in blockers and reports."""
    public_key = {
        'settlementEntityId': group.get('settlementEntityId'),
        'sourceWayIds': list(group.get('sourceWayIds', [])),
    }
    if 'normalizedName' in group:
        public_key['normalizedName'] = group['normalizedName']
    return public_key


def _reported_source(source):
    """Retain source IDs, tags, and way membership outside canonical facts."""
    report = {
        'entityId': source['identity']['entityId'],
        'entityVersion': source['identity']['entityVersion'],
        'sourceMemberships': source['identity']['sourceMemberships'],
        'tags': source['tags'],
    }
    if 'sourceCorrections' in source:
        report['sourceCorrections'] = source['sourceCorrections']
    if 'reason' in source:
        report['reason'] = source['reason']
    if 'nodeIds' in source:
        report['nodeIds'] = source['nodeIds']
    if 'wayIds' in source:
        report['wayIds'] = source['wayIds']
    if 'id' in source:
        report['id'] = source['id']
    if 'coordinates' in source:
        report['coordinates'] = source['coordinates']
    if 'buildingMember' in source:
        report['buildingMember'] = source['buildingMember']
    if 'members' in source:
        report['members'] = source['members']
    for field in ('fromWays', 'toWays', 'viaNodes', 'viaWays'):
        if field in source:
            report[field] = source[field]
    return report


def _has_explicit_junction_point(
    tags, is_building_member=False, has_selected_road_membership=False
):
    """Emit points only for node facts the road contract gives point ownership."""
    return (
        _junction_kind(tags) is not None
        or (
            has_selected_road_membership
            and (
                _explicit_node_level(tags) is not None
                or (bool(tags.get('entrance')) and not is_building_member)
            )
        )
    )


def _junction_kind(tags):
    """Map explicit OSM road-node subtypes to the canonical junction kind."""
    highway_kind = tags.get('highway')
    if highway_kind in ROAD_NODE_KINDS:
        return highway_kind
    if tags.get('crossing'):
        return 'crossing'
    if tags.get('traffic_signals'):
        return 'traffic_signals'
    return None


def _explicit_node_level(tags):
    """Keep a node-owned integer level without substituting a way layer."""
    raw_level = tags.get('level')
    if not isinstance(raw_level, str):
        return None
    try:
        return int(raw_level)
    except ValueError:
        return None


def normalized_street_name(name):
    """Fold case and whitespace without transliteration or punctuation loss."""
    return ' '.join(name.split()).lower()


def way_id_sort_key(entity_id):
    """Sort way identities by their numeric source ID."""
    return int(entity_id.split('/')[1])


def _is_way_entity_id(entity_id):
    """Recognize a typed raw way identity."""
    if not isinstance(entity_id, str):
        return False
    prefix, separator, raw_id = entity_id.partition('/')
    return prefix == 'way' and bool(separator) and raw_id.isdecimal()


def _is_typed_entity_id(entity_id):
    """Recognize a typed raw OSM entity identity."""
    if not isinstance(entity_id, str):
        return False
    prefix, separator, raw_id = entity_id.partition('/')
    return (
        prefix in {'node', 'way', 'relation'}
        and bool(separator)
        and raw_id.isdecimal()
    )


def _valid_osm_id(osm_id):
    """Require a positive integer OSM reference, excluding booleans."""
    return isinstance(osm_id, int) and not isinstance(osm_id, bool) and osm_id > 0


def _numeric_entity_id(entity_id):
    """Return the numeric component of a typed source entity ID."""
    return int(entity_id.split('/')[1])


def _valid_coordinate(coordinate):
    """Require a finite WGS84 longitude/latitude pair."""
    if not isinstance(coordinate, (list, tuple)) or len(coordinate) != 2:
        return False
    longitude, latitude = coordinate
    return (
        isinstance(longitude, (int, float))
        and not isinstance(longitude, bool)
        and isinstance(latitude, (int, float))
        and not isinstance(latitude, bool)
        and -180 <= longitude <= 180
        and -90 <= latitude <= 90
        and longitude == longitude
        and latitude == latitude
        and longitude not in (float('inf'), float('-inf'))
        and latitude not in (float('inf'), float('-inf'))
    )


def _valid_detail_bbox(detail_bbox):
    """Check that detail bounds are finite and ordered within WGS84."""
    if not isinstance(detail_bbox, (list, tuple)) or len(detail_bbox) != 4:
        return False
    west, south, east, north = detail_bbox
    return (
        all(
            isinstance(value, (int, float)) and not isinstance(value, bool)
            and value == value and value not in (float('inf'), float('-inf'))
            for value in detail_bbox
        )
        and -180 <= west < east <= 180
        and -90 <= south < north <= 90
    )


def _contains(detail_bbox, coordinate):
    """Check whether a raw coordinate lies inside the detail rectangle."""
    west, south, east, north = detail_bbox
    longitude, latitude = coordinate
    return west <= longitude <= east and south <= latitude <= north


def _same_pbf_position(first, second):
    """Compare coordinates at the PBF format's 1e-7 degree precision."""
    return all(
        round(first_value * 10_000_000) == round(second_value * 10_000_000)
        for first_value, second_value in zip(first, second)
    )


def _relation_entity_id(relation_id):
    """Return the canonical typed spelling for a raw associatedStreet ID."""
    if isinstance(relation_id, int) and not isinstance(relation_id, bool):
        return f'relation/{relation_id}'
    if isinstance(relation_id, str) and relation_id.isdecimal():
        return f'relation/{relation_id}'
    if _is_typed_relation_id(relation_id):
        return relation_id
    return str(relation_id)


def _is_typed_relation_id(entity_id):
    """Recognize a typed raw relation identity."""
    if not isinstance(entity_id, str):
        return False
    prefix, separator, raw_id = entity_id.partition('/')
    return prefix == 'relation' and bool(separator) and raw_id.isdecimal()
