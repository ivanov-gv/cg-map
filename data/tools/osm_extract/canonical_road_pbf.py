"""Read raw road, graph-node, and restriction facts from a pinned PBF."""

import hashlib
from pathlib import Path

import osmium

from .canonical_roads import MAJOR_KINDS, ROAD_NODE_KINDS, ROAD_TAGS

DETAIL_BBOX = (19.15, 42.37, 19.34, 42.51)
ROAD_NODE_IDS = frozenset(ROAD_NODE_KINDS)
SKIPPED_KINDS = {'proposed', 'construction', 'platform'}


def collect_road_sources(
    pbf_path, expected_sha256, reviewed_restriction_ids,
    detail_bbox=DETAIL_BBOX, all_details=False, *, source_corrections=None,
    bridge_relation_ids=(),
):
    """Collect selected raw OSM road records and reviewed bridge members.

    Selection matches the display extractor: all major kinds are retained,
    while other roads need at least one source node inside the detail bounds.
    Required graph nodes are read in a second pass so unrelated PBF nodes do
    not need to be retained in memory. Requested bridge relation members are
    captured during the first pass.
    """
    pbf_path, detail_bbox, input_metadata = _validate_pinned_pbf(
        pbf_path, expected_sha256, detail_bbox
    )
    bridge_relation_ids = _validated_bridge_relation_ids(
        bridge_relation_ids
    )
    raw_sources = _read_raw_source_records(
        pbf_path,
        detail_bbox,
        all_details,
        source_corrections,
        bridge_relation_ids,
    )
    reviewed_restriction_ids = _validated_restriction_ids(
        reviewed_restriction_ids
    )
    selected_sources = _select_road_sources(
        raw_sources, reviewed_restriction_ids
    )
    junction_nodes, road_node_tags, road_node_identities, node_problems = _collect_graph_sources(
        pbf_path, detail_bbox, raw_sources, selected_sources
    )
    geometry_problems = [
        *raw_sources['geometry_problems'], *node_problems
    ]
    return {
        'roads': selected_sources['roads'],
        'bridge_relations': raw_sources['bridge_relations'],
        'junction_nodes': junction_nodes,
        'associated_streets': selected_sources['associated_streets'],
        'restrictions': selected_sources['restrictions'],
        'raw_restriction_count': len(selected_sources['raw_restrictions']),
        'out_of_scope_restrictions': selected_sources['out_of_scope_restrictions'],
        'road_node_tags': road_node_tags,
        'road_node_identities': sorted(
            (
                {'identity': identity}
                for identity in road_node_identities.values()
            ),
            key=lambda record: record['identity']['entityId'],
        ),
        'source_problems': selected_sources['source_problems'],
        'reviewed_restriction_ids': list(reviewed_restriction_ids),
        'geometry_problems': sorted(
            geometry_problems, key=lambda problem: problem['entityId']
        ),
        'detail_bbox': list(detail_bbox),
        'all_details': all_details,
        'input': input_metadata,
    }


def _validate_pinned_pbf(pbf_path, expected_sha256, detail_bbox):
    """Validate the immutable input path, digest, and coverage bounds."""
    pbf_path = Path(pbf_path)
    detail_bbox = _validated_bbox(detail_bbox)
    if not pbf_path.is_file():
        raise ValueError(f'Pinned road PBF does not exist: {pbf_path}')
    if not isinstance(expected_sha256, str) or len(expected_sha256) != 64:
        raise ValueError('Pinned road PBF needs an expected SHA-256 digest')
    input_metadata = _pbf_metadata(pbf_path)
    if input_metadata['sha256'] != expected_sha256.lower():
        raise ValueError('Pinned road PBF SHA-256 does not match provenance')
    return pbf_path, detail_bbox, input_metadata


def _read_raw_source_records(
    pbf_path,
    detail_bbox,
    all_details,
    source_corrections=None,
    bridge_relation_ids=frozenset(),
):
    """Read candidate ways, requested bridge members, and building membership."""
    roads = []
    associated_streets = []
    restrictions = []
    bridge_relations = {}
    geometry_problems = []
    building_node_ids = set()
    building_relation_way_ids = set()
    for entity in osmium.FileProcessor(str(pbf_path)).with_locations():
        if entity.is_way():
            if _is_building_object(_tags(entity.tags)):
                building_node_ids.update(node.ref for node in entity.nodes)
            road, problem = _road_source(
                entity, detail_bbox, all_details, source_corrections
            )
            if problem is not None:
                geometry_problems.append(problem)
            if road is not None:
                roads.append(road)
        elif entity.is_relation():
            relation_entity_id = f'relation/{entity.id}'
            if relation_entity_id in bridge_relation_ids:
                bridge_relations[relation_entity_id] = sorted(
                    f'way/{member.ref}'
                    for member in entity.members
                    if member.type == 'w'
                )
            relation_tags = _tags(entity.tags)
            if _is_building_object(relation_tags):
                building_relation_way_ids.update(
                    member.ref for member in entity.members
                    if member.type == 'w'
                )
                building_node_ids.update(
                    member.ref for member in entity.members
                    if member.type == 'n'
                )
            relation = _relation_source(entity)
            if relation is None:
                continue
            if relation['role'] == 'street':
                associated_streets.append(relation['source'])
            else:
                restrictions.append(relation['source'])
    return {
        'roads': roads,
        'bridge_relations': bridge_relations,
        'associated_streets': associated_streets,
        'restrictions': restrictions,
        'geometry_problems': geometry_problems,
        'building_node_ids': building_node_ids,
        'building_relation_way_ids': building_relation_way_ids,
    }


def collect_bridge_relation_members(pbf_path, bridge_relation_ids):
    """Read member-way IDs for reviewed OSM bridge relation owners."""
    bridge_relation_ids = _validated_bridge_relation_ids(bridge_relation_ids)
    bridge_relations = {}
    if not bridge_relation_ids:
        return bridge_relations

    for relation in osmium.FileProcessor(str(Path(pbf_path))):
        if not relation.is_relation():
            continue
        relation_entity_id = f'relation/{relation.id}'
        if relation_entity_id not in bridge_relation_ids:
            continue
        bridge_relations[relation_entity_id] = sorted(
            f'way/{member.ref}'
            for member in relation.members
            if member.type == 'w'
        )
    return bridge_relations


def _validated_bridge_relation_ids(bridge_relation_ids):
    if not isinstance(bridge_relation_ids, (list, tuple, set, frozenset)):
        raise ValueError('Bridge relation IDs must be a typed relation-ID list')
    if any(not _is_relation_id(entity_id) for entity_id in bridge_relation_ids):
        raise ValueError('Bridge decks need typed relation/N IDs')
    return frozenset(bridge_relation_ids)


def _validated_restriction_ids(restriction_ids):
    """Require the explicit reviewed restriction relation ID inventory."""
    if not isinstance(restriction_ids, (list, tuple, set, frozenset)):
        raise ValueError('Reviewed restriction IDs must be a typed relation-ID list')
    if any(not _is_relation_id(relation_id) for relation_id in restriction_ids):
        raise ValueError('Reviewed restrictions need typed relation/N IDs')
    if len(set(restriction_ids)) != len(restriction_ids):
        raise ValueError('Reviewed restriction IDs must be unique')
    return tuple(sorted(restriction_ids, key=_entity_id_number))


def _select_road_sources(raw_sources, reviewed_restriction_ids):
    """Apply local/major coverage and retain only related source relations."""
    roads = sorted(raw_sources['roads'], key=_source_id_number)
    way_ids = {_source_id_number(road) for road in roads}
    way_node_ids, endpoint_node_ids = _road_node_memberships(roads)
    restriction_sources = _select_reviewed_restrictions(
        raw_sources['restrictions'],
        reviewed_restriction_ids,
        way_ids,
        set(way_node_ids),
    )
    associated_streets = [
        relation for relation in raw_sources['associated_streets']
        if any(way_id in way_ids for way_id in relation['wayIds'])
    ]
    return {
        'roads': roads,
        'associated_streets': sorted(
            associated_streets, key=_source_id_number
        ),
        'restrictions': restriction_sources['reviewed'],
        'raw_restrictions': restriction_sources['raw'],
        'out_of_scope_restrictions': restriction_sources['outOfScope'],
        'source_problems': restriction_sources['sourceProblems'],
        'way_node_ids': way_node_ids,
        'endpoint_node_ids': endpoint_node_ids,
    }


def _select_reviewed_restrictions(
    raw_restrictions, reviewed_ids, way_ids, road_node_ids
):
    """Compare reviewed IDs only with raw restrictions in road coverage."""
    relevant_raw_restrictions = [
        restriction for restriction in raw_restrictions
        if _restriction_is_relevant(
            restriction, way_ids, road_node_ids
        )
    ]
    restriction_sources = {
        source['identity']['entityId']: source
        for source in relevant_raw_restrictions
    }
    missing_restriction_ids = [
        relation_id for relation_id in reviewed_ids
        if relation_id not in restriction_sources
    ]
    restrictions = [
        restriction_sources[relation_id]
        for relation_id in reviewed_ids
        if relation_id in restriction_sources
    ]
    reviewed_id_set = set(reviewed_ids)
    out_of_scope_restrictions = [
        {
            **restriction,
            'reason': 'outside_reviewed_restriction_id_inventory',
        }
        for restriction_id, restriction in sorted(
            restriction_sources.items(),
            key=lambda item: _entity_id_number(item[0]),
        )
        if restriction_id not in reviewed_id_set
    ]
    return {
        'reviewed': restrictions,
        'raw': relevant_raw_restrictions,
        'outOfScope': out_of_scope_restrictions,
        'sourceProblems': [
            {
                'entityId': relation_id,
                'message': 'reviewed restriction ID is missing from pinned PBF',
            }
            for relation_id in missing_restriction_ids
        ],
    }


def _collect_graph_sources(pbf_path, detail_bbox, raw_sources, selected_sources):
    """Read graph node metadata and attach node-version lineage to ways."""
    building_node_ids = set(raw_sources['building_node_ids'])
    building_relation_way_ids = raw_sources['building_relation_way_ids']
    if building_relation_way_ids:
        building_node_ids.update(_building_relation_node_ids(
            pbf_path, building_relation_way_ids
        ))

    via_node_ids = {
        node_id
        for restriction in selected_sources['restrictions']
        for node_id in restriction['viaNodes']
    }
    shared_node_ids = {
        node_id
        for node_id, member_ways in selected_sources['way_node_ids'].items()
        if len(member_ways) > 1
    }
    required_node_ids = (
        selected_sources['endpoint_node_ids'] | shared_node_ids | via_node_ids
    )
    (
        junction_nodes,
        node_identities,
        road_node_tags,
        road_node_positions,
        problems,
    ) = _collect_junction_nodes(
        pbf_path,
        detail_bbox,
        selected_sources['way_node_ids'],
        required_node_ids,
        building_node_ids,
    )
    for road in selected_sources['roads']:
        for node_id, way_coordinate in zip(
            road['nodeIds'], road['geometry']['coordinates']
        ):
            node_coordinate = road_node_positions.get(node_id)
            if node_coordinate is None or not _same_pbf_position(
                node_coordinate, way_coordinate
            ):
                problems.append({
                    'entityId': road['identity']['entityId'],
                    'message': (
                        f'way node/{node_id} position {way_coordinate} disagrees '
                        f'with PBF node position {node_coordinate}'
                    ),
                })
    return junction_nodes, road_node_tags, node_identities, problems


def _validated_bbox(detail_bbox):
    """Require ordered WGS84 bounds before selecting source records."""
    if not isinstance(detail_bbox, (list, tuple)) or len(detail_bbox) != 4:
        raise ValueError('Road detail bounds must contain west, south, east, north')
    west, south, east, north = detail_bbox
    is_finite = all(
        isinstance(value, (int, float)) and value == value
        and value not in (float('inf'), float('-inf'))
        for value in detail_bbox
    )
    if not is_finite or west >= east or south >= north:
        raise ValueError('Road detail bounds must be finite and ordered')
    if west < -180 or east > 180 or south < -90 or north > 90:
        raise ValueError('Road detail bounds must be within WGS84 ranges')
    return tuple(detail_bbox)


def _road_source(way, detail_bbox, all_details, source_corrections=None):
    """Return one selected raw way and an error record for unusable geometry."""
    tags = _tags(way.tags)
    correction_entries = []
    if source_corrections is not None:
        correction_entries = source_corrections.apply_to_tags(
            f'way/{way.id}',
            way.version,
            tags,
            where='roads',
            eligible_tags=ROAD_TAGS,
        )
    highway = tags.get('highway')
    if not highway or highway in SKIPPED_KINDS:
        return None, None

    nodes = list(way.nodes)
    coordinates = [
        [node.lon, node.lat]
        for node in nodes if node.location.valid()
    ]
    if len(coordinates) < 2 or len(coordinates) != len(nodes):
        return None, {
            'entityId': f'way/{way.id}',
            'message': 'road way has missing or insufficient node locations',
            'tags': tags,
            'nodeIds': [node.ref for node in nodes],
        }

    is_local = all_details or any(
        _contains(detail_bbox, coordinate) for coordinate in coordinates
    )
    if not is_local and highway not in MAJOR_KINDS:
        return None, None

    identity = _source_identity('way', way.id, way.version)
    source = {
        'identity': identity,
        'geometry': {'type': 'LineString', 'coordinates': coordinates},
        'nodeIds': [node.ref for node in nodes],
        'tags': tags,
    }
    if correction_entries:
        source['sourceCorrections'] = correction_entries
    return source, None


def _relation_source(relation):
    """Keep associatedStreet and restriction relation roles as raw IDs."""
    tags = _tags(relation.tags)
    relation_type = tags.get('type')
    members = [
        {'type': member.type, 'ref': member.ref, 'role': member.role}
        for member in relation.members
    ]
    if relation_type in ('associatedStreet', 'street'):
        way_ids = [
            member.ref for member in relation.members
            if member.type == 'w' and member.role == 'street'
        ]
        if not way_ids:
            return None
        return {
            'role': 'street',
            'source': {
                'identity': _source_identity(
                    'relation', relation.id, relation.version
                ),
                'wayIds': way_ids,
                'members': members,
                'tags': tags,
            },
        }
    if relation_type != 'restriction':
        return None

    from_ways = []
    to_ways = []
    via_nodes = []
    via_ways = []
    for member in relation.members:
        if member.role == 'from' and member.type == 'w':
            from_ways.append(member.ref)
        elif member.role == 'to' and member.type == 'w':
            to_ways.append(member.ref)
        elif member.role == 'via' and member.type == 'n':
            via_nodes.append(member.ref)
        elif member.role == 'via' and member.type == 'w':
            via_ways.append(member.ref)

    return {
        'role': 'restriction',
        'source': {
            'identity': _source_identity(
                'relation', relation.id, relation.version
            ),
            'fromWays': from_ways,
            'toWays': to_ways,
            'viaNodes': via_nodes,
            'viaWays': via_ways,
            'members': members,
            'tags': tags,
        },
    }


def _road_node_memberships(roads):
    """Index raw way topology and endpoints without coordinate matching."""
    way_node_ids = {}
    endpoint_node_ids = set()
    for road in roads:
        entity_id = road['identity']['entityId']
        way_id = int(entity_id.split('/')[1])
        node_ids = road['nodeIds']
        for node_id in set(node_ids):
            way_node_ids.setdefault(node_id, set()).add(way_id)
        endpoint_node_ids.update((node_ids[0], node_ids[-1]))
    return way_node_ids, endpoint_node_ids


def _restriction_is_relevant(restriction, way_ids, road_node_ids):
    """Select only rules whose raw members touch the retained road coverage."""
    referenced_way_ids = {
        *restriction['fromWays'], *restriction['toWays'],
        *restriction['viaWays'],
    }
    referenced_node_ids = set(restriction['viaNodes'])
    return bool(
        referenced_way_ids & way_ids or referenced_node_ids & road_node_ids
    )


def _building_relation_node_ids(pbf_path, building_relation_way_ids):
    """Resolve building relation members to raw node IDs, without geometry."""
    building_node_ids = set()
    for way in osmium.FileProcessor(str(pbf_path)):
        if way.is_way() and way.id in building_relation_way_ids:
            building_node_ids.update(node.ref for node in way.nodes)
    return building_node_ids


def _collect_junction_nodes(
    pbf_path, detail_bbox, way_node_ids, required_node_ids,
    building_node_ids,
):
    """Read exact node versions and tags for graph and control-point nodes."""
    required_by_id = {node_id: None for node_id in required_node_ids}
    node_identities = {}
    road_node_tags = {}
    road_node_positions = {}
    junction_nodes = []
    problems = []
    for node in osmium.FileProcessor(str(pbf_path)):
        if not node.is_node():
            continue
        is_required = node.id in required_by_id
        is_on_selected_road = node.id in way_node_ids
        identity = _source_identity('node', node.id, node.version)
        if is_on_selected_road:
            node_identities[node.id] = identity
        tags = _tags(node.tags)
        if is_on_selected_road and tags:
            road_node_tags[f'node/{node.id}'] = tags
        is_road_tagged = _has_road_node_metadata(
            tags, is_on_selected_road
        )
        is_location_valid = node.location.valid()
        if not is_location_valid:
            if is_required or is_on_selected_road:
                problems.append({
                    'entityId': f'node/{node.id}',
                    'message': 'selected road node has no valid location',
                    'tags': tags,
                })
            continue

        coordinate = [node.location.lon, node.location.lat]
        if is_on_selected_road:
            road_node_positions[node.id] = coordinate
        if not is_required and not is_road_tagged:
            continue
        is_in_detail = _contains(detail_bbox, coordinate)
        if not is_required and not (is_on_selected_road or is_in_detail):
            continue

        junction_nodes.append({
            'id': node.id,
            'identity': identity,
            'coordinates': coordinate,
            'tags': tags,
            'buildingMember': node.id in building_node_ids,
        })
        if is_required:
            required_by_id[node.id] = coordinate

    for node_id, coordinate in required_by_id.items():
        if coordinate is None:
            problems.append({
                'entityId': f'node/{node_id}',
                'message': 'road graph references a missing PBF node',
            })
    for node_id in way_node_ids:
        if node_id not in node_identities:
            problems.append({
                'entityId': f'node/{node_id}',
                'message': 'road way membership references a missing PBF node',
            })

    junction_nodes.sort(key=lambda node: node['id'])
    return (
        junction_nodes,
        node_identities,
        road_node_tags,
        road_node_positions,
        problems,
    )


def _source_identity(kind, osm_id, version):
    """Attach the exact OSM source membership to its raw identity."""
    entity_id = f'{kind}/{osm_id}'
    membership = {
        'sourceEntityId': entity_id,
        'sourceEntityVersion': version,
    }
    return {
        'entityId': entity_id,
        'entityVersion': version,
        'sourceMemberships': [membership],
    }


def _pbf_metadata(pbf_path):
    """Record reproducible PBF identity without leaking a local path."""
    digest = hashlib.sha256()
    with pbf_path.open('rb') as source_file:
        for chunk in iter(lambda: source_file.read(1024 * 1024), b''):
            digest.update(chunk)
    return {
        'fileName': pbf_path.name,
        'sizeBytes': pbf_path.stat().st_size,
        'sha256': digest.hexdigest(),
    }


def _tags(tag_list):
    """Copy source tags without dropping unmapped facts."""
    return {tag.k: tag.v for tag in tag_list}


def _has_road_node_metadata(tags, is_on_selected_road):
    """Keep explicit road controls and selected-road node attributes."""
    has_explicit_road_control = (
        tags.get('highway', '') in ROAD_NODE_IDS
        or any(tags.get(tag) for tag in ('crossing', 'traffic_signals'))
    )
    if has_explicit_road_control:
        return True
    return is_on_selected_road and any(tags.get(tag) for tag in (
        'crossing:signals', 'level', 'layer', 'entrance', 'junction', 'ref',
    ))


def _is_building_object(tags):
    """Recognize direct OSM building ways and building relations by source tags."""
    return (
        tags.get('building') not in (None, '', 'no')
        or tags.get('building:part') not in (None, '', 'no')
        or tags.get('type') == 'building'
    )


def _contains(detail_bbox, coordinate):
    """Check source coordinates against inclusive detail bounds."""
    west, south, east, north = detail_bbox
    longitude, latitude = coordinate
    return west <= longitude <= east and south <= latitude <= north


def _same_pbf_position(first, second):
    """Compare coordinates at the PBF format's 1e-7 degree precision."""
    return all(
        round(first_value * 10_000_000) == round(second_value * 10_000_000)
        for first_value, second_value in zip(first, second)
    )


def _source_id_number(source):
    """Sort source objects by numeric OSM ID rather than lexical spelling."""
    return int(source['identity']['entityId'].split('/')[1])


def _entity_id_number(entity_id):
    """Return the numeric component of a typed OSM relation ID."""
    return int(entity_id.split('/')[1])


def _is_relation_id(entity_id):
    """Recognize a positive typed OSM relation ID."""
    if not isinstance(entity_id, str):
        return False
    prefix, separator, raw_id = entity_id.partition('/')
    return (
        prefix == 'relation' and bool(separator)
        and raw_id.isdecimal() and int(raw_id) > 0
    )