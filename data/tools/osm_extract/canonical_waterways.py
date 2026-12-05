"""Assign one waterway owner to connected source lines and their areas."""

import hashlib
import json
from collections import defaultdict

from shapely.geometry import shape

from .canonical_road_identity import deterministic_local_entity_id

OWNED_KINDS = frozenset({'river', 'stream', 'canal'})


def normalize_waterways(surface_features, relations):
    """Return surface features with waterway parts and exact area owner links.

    Waterway relations take identity precedence. Other named lines join only
    when their exact source endpoints connect; unnamed lines remain owners.
    Areas use the uniquely longest intersecting owner and report no/tied links.
    """
    features = [
        {**feature, 'properties': dict(feature['properties'])}
        for feature in surface_features
    ]
    lines = [
        feature for feature in features
        if feature['properties'].get('kind') in OWNED_KINDS
        and feature['geometry'].get('type') in ('LineString', 'MultiLineString')
    ]
    owners, problems = _waterway_owners(lines, relations)
    _apply_line_owners(lines, owners)
    report = _attach_area_owners(features, lines, problems)
    return features, report


def _waterway_owners(lines, relations):
    """Choose relation or connected-name ownership for each source line."""
    relations_by_way = defaultdict(list)
    for relation in relations or []:
        if relation.get('tags', {}).get('type') != 'waterway':
            continue
        identity = relation.get('identity', {})
        relation_id = identity.get('entityId')
        if not isinstance(relation_id, str) or not relation_id.startswith('relation/'):
            continue
        for way_id in relation.get('wayIds', []):
            relations_by_way[f'way/{way_id}'].append(relation)
    owners = {}
    problems = {'nameConflicts': [], 'ambiguousRelations': []}
    unassigned = []
    for line in lines:
        source_id = line['properties']['entityId']
        candidates = relations_by_way.get(source_id, [])
        if len(candidates) > 1:
            problems['ambiguousRelations'].append(source_id)
            continue
        if candidates:
            relation = candidates[0]
            relation_kind = relation['tags'].get('waterway')
            owners[source_id] = {
                'entityId': relation['identity']['entityId'],
                'entityVersion': relation['identity']['entityVersion'],
                'sourceMemberships': relation['identity']['sourceMemberships'],
                'kind': (
                    relation_kind if relation_kind in OWNED_KINDS
                    else line['properties']['kind']
                ),
                'facts': _relation_facts(relation),
            }
            _report_relation_name_conflict(line, relation, problems)
            continue
        unassigned.append(line)
    for component in _connected_name_components(unassigned):
        names = {
            line['properties'].get('name') for line in component
            if isinstance(line['properties'].get('name'), str)
            and line['properties']['name'].strip()
        }
        if len(names) > 1:
            problems['nameConflicts'].append(sorted(
                line['properties']['entityId'] for line in component
            ))
            continue
        owner_id = _local_owner_id(component)
        source_memberships = _memberships(component)
        owner = {
            'entityId': owner_id,
            'entityVersion': _owner_version(
                owner_id, component[0]['properties']['kind'], source_memberships
            ),
            'sourceMemberships': [],
            'kind': component[0]['properties']['kind'],
            'facts': {},
        }
        for line in component:
            owners[line['properties']['entityId']] = owner
    return owners, problems


def _connected_name_components(lines):
    """Group named lines of one kind by an exact shared component endpoint."""
    remaining = set(range(len(lines)))
    components = []
    while remaining:
        pending = [remaining.pop()]
        component = []
        while pending:
            index = pending.pop()
            line = lines[index]
            component.append(line)
            endpoints = _endpoints(line)
            connected = [
                candidate for candidate in remaining
                if _can_join_lines(line, lines[candidate])
                and endpoints & _endpoints(lines[candidate])
            ]
            for candidate in connected:
                remaining.remove(candidate)
                pending.append(candidate)
        components.append(component)
    return components


def _endpoints(feature):
    """Return every exact component endpoint for a source line feature."""
    coordinates = feature['geometry']['coordinates']
    geometry_type = feature['geometry']['type']
    if geometry_type == 'LineString':
        components = [coordinates]
    else:
        components = coordinates
    return {
        tuple(endpoint)
        for component in components
        for endpoint in (component[0], component[-1])
    }


def _can_join_lines(line, candidate):
    """Return whether two named source lines have one logical owner kind."""
    line_name = line['properties'].get('name')
    candidate_name = candidate['properties'].get('name')
    return (
        isinstance(line_name, str)
        and bool(line_name.strip())
        and line_name == candidate_name
        and line['properties']['kind'] == candidate['properties']['kind']
    )


def _relation_facts(relation):
    """Return the nonblank owner facts declared directly on a relation."""
    tags = relation.get('tags', {})
    return {
        field: tags[field]
        for field in ('name', 'name:en', 'wikidata')
        if isinstance(tags.get(field), str) and tags[field].strip()
    }


def _report_relation_name_conflict(line, relation, problems):
    """Record a member name that differs from its relation owner's name."""
    relation_name = _relation_facts(relation).get('name')
    member_name = line['properties'].get('name')
    if (
        relation_name is not None
        and isinstance(member_name, str)
        and member_name.strip()
        and member_name != relation_name
    ):
        problems['nameConflicts'].append({
            'relationEntityId': relation['identity']['entityId'],
            'memberEntityId': line['properties']['entityId'],
            'relationName': relation_name,
            'memberName': member_name,
        })


def _local_owner_id(lines):
    """Create a deterministic local ID from exact source memberships."""
    source_ids = sorted(line['properties']['entityId'] for line in lines)
    return deterministic_local_entity_id(source_ids, 'waterway')


def _apply_line_owners(lines, owners):
    """Replace source-line identities with one owner and numbered parts."""
    grouped = defaultdict(list)
    for line in lines:
        owner = owners.get(line['properties']['entityId'])
        if owner is not None:
            grouped[owner['entityId']].append((line, owner))
    for owner_id, owned_lines in grouped.items():
        owner_lines = [line for line, _ in owned_lines]
        owner = owned_lines[0][1]
        owner_lines.sort(key=lambda feature: feature['properties']['entityId'])
        memberships = _memberships(
            owner_lines, owner['sourceMemberships']
        )
        facts = {**_shared_names(owner_lines), **owner['facts']}
        for entity_part, line in enumerate(owner_lines):
            properties = line['properties']
            properties['entityId'] = owner_id
            properties['entityPart'] = entity_part
            properties['sourceMemberships'] = memberships
            properties['entityVersion'] = owner['entityVersion']
            properties['kind'] = owner['kind']
            for field in ('name', 'name:en', 'wikidata'):
                properties.pop(field, None)
            for field, value in facts.items():
                properties[field] = value


def _memberships(lines, owner_memberships=()):
    """Merge each source line's direct lineage once in stable order."""
    memberships = {}
    for line in lines:
        for membership in line['properties']['sourceMemberships']:
            memberships[membership['sourceEntityId']] = membership
    for membership in owner_memberships:
        memberships[membership['sourceEntityId']] = membership
    return [memberships[key] for key in sorted(memberships)]


def _shared_names(lines):
    """Require one name value for all pieces of a logical waterway."""
    names = {}
    for field in ('name', 'name:en', 'wikidata'):
        values = {
            line['properties'][field] for line in lines
            if field in line['properties']
        }
        if len(values) == 1:
            names[field] = values.pop()
    return names


def _owner_version(owner_id, kind, memberships):
    """Make merged local and relation owners change with their membership."""
    return 'sha256:' + hashlib.sha256(json.dumps({
        'entityId': owner_id, 'kind': kind, 'sourceMemberships': memberships,
    }, sort_keys=True).encode()).hexdigest()


def _attach_area_owners(features, lines, problems):
    """Link riverbank polygons only when one owner crosses them longest."""
    lines_by_owner = defaultdict(list)
    for line in lines:
        lines_by_owner[line['properties']['entityId']].append(shape(line['geometry']))
    reported_areas = []
    linked = 0
    for feature in features:
        if feature['properties'].get('kind') not in OWNED_KINDS:
            continue
        if feature['geometry'].get('type') not in ('Polygon', 'MultiPolygon'):
            continue
        area = shape(feature['geometry'])
        lengths = {
            owner_id: sum(area.intersection(line).length for line in owner_lines)
            for owner_id, owner_lines in lines_by_owner.items()
        }
        lengths = {owner_id: length for owner_id, length in lengths.items() if length > 0}
        if not lengths:
            reported_areas.append({'entityId': feature['properties']['entityId'], 'reason': 'no-waterway'})
            continue
        longest = max(lengths.values())
        candidates = sorted(owner_id for owner_id, length in lengths.items() if length == longest)
        if len(candidates) != 1:
            reported_areas.append({'entityId': feature['properties']['entityId'], 'reason': 'ambiguous-waterway', 'candidateEntityIds': candidates})
            continue
        feature['properties']['riverEntityId'] = candidates[0]
        linked += 1
    return {**problems, 'linkedAreas': linked, 'reportedAreas': reported_areas}
