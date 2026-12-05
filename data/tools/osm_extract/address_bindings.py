"""Resolve address street bindings from reviewed evidence and local scope.

Bindings come from existing reviewed links, explicit reviewed keyed bindings,
or an exact settlement-scoped name match. Ambiguous or missing bindings are
reported, never guessed.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from dataclasses import dataclass
import json
from pathlib import Path

from shapely.geometry import shape

from .canonical_road_identity import (
    deterministic_local_street_id,
    merge_source_memberships,
)
from .canonical_roads import (
    _feature_sort_key,
    build_settlement_scope_index,
    normalized_street_name,
)
from .identity import content_version, feature_content_version


ADDRESS_OWNER_FILES = ('buildings.geojson', 'places.geojson')
REVIEWED_ADDRESS_FILES = (
    'buildings.geojson', 'building-labels.geojson',
    'building-entrances.geojson', 'places.geojson',
)


@dataclass(frozen=True)
class _AddressBindingContext:
    """Hold the evidence indexes used to resolve address-owner street IDs."""
    explicit_bindings: dict
    street_way_index: dict
    street_entity_ids: set
    street_ids_by_scoped_name: dict
    settlement_scope_index: dict
    reviewed_links: dict
    reviewed_address_sources: dict
    raw_address_streets: dict


def build_street_way_index(road_collection):
    """Map each source way/member ID to the canonical street IDs that contain it."""
    street_ids_by_source_id = {}
    for feature in road_collection.get('features', []):
        properties = feature.get('properties', {})
        if properties.get('kind') != 'street':
            continue
        street_id = properties['entityId']
        for membership in properties.get('sourceMemberships', []):
            source_id = membership.get('sourceEntityId')
            if not isinstance(source_id, str):
                continue
            street_ids_by_source_id.setdefault(source_id, set()).add(street_id)
    return {
        source_id: sorted(street_ids)
        for source_id, street_ids in street_ids_by_source_id.items()
    }


def load_explicit_bindings(bindings_path):
    """Load reviewed keyed bindings keyed by exact source entity ID."""
    if bindings_path is None:
        return {}
    path = Path(bindings_path)
    payload = json.loads(path.read_text(encoding='utf-8'))
    if not isinstance(payload, dict):
        raise ValueError('Explicit address bindings must be a JSON object keyed by entityId')
    bindings = {}
    for entity_id, value in payload.items():
        if not isinstance(entity_id, str) or not entity_id:
            raise ValueError('Explicit address binding keys must be nonempty strings')
        if isinstance(value, str):
            bindings[entity_id] = {'streetEntityId': value, 'source': 'explicit_binding'}
            continue
        if not isinstance(value, dict):
            raise ValueError(f'{entity_id}: explicit binding must be a string or object')
        street_id = value.get('streetEntityId')
        if not isinstance(street_id, str) or not street_id:
            raise ValueError(f'{entity_id}: explicit binding needs streetEntityId')
        bindings[entity_id] = {
            'streetEntityId': street_id,
            'source': value.get('source', 'explicit_binding'),
        }
    return bindings


def _reviewed_link_bindings(reviewed_sources, source_files, field_name='addr:streetEntityId'):
    """Read existing reviewed links from source files without inventing bindings."""
    links = {}
    for filename in source_files:
        collection = reviewed_sources.get(filename)
        if not isinstance(collection, dict):
            continue
        for feature in collection.get('features', []):
            properties = feature.get('properties', {})
            entity_id = properties.get('entityId')
            street_ref = properties.get(field_name)
            if not isinstance(entity_id, str) or not isinstance(street_ref, str):
                continue
            if not street_ref.strip():
                continue
            links.setdefault(entity_id, []).append({
                'streetRef': street_ref,
                'sourceFile': filename,
                'addrStreet': properties.get('addr:street'),
            })
    return links


def _resolve_reviewed_link(entity_id, link_records, street_way_index, street_entity_ids=None):
    """Resolve an existing reviewed link through exact street source memberships."""
    refs = sorted({record['streetRef'] for record in link_records})
    street_entity_ids = street_entity_ids or set()
    if len(refs) != 1:
        return None, {
            'entityId': entity_id,
            'conflict': 'conflicting_reviewed_links',
            'reviewedRefs': refs,
            'candidateStreetEntityIds': [],
            'sourceFiles': sorted({r['sourceFile'] for r in link_records}),
        }
    street_ref = refs[0]
    if street_ref in street_entity_ids:
        return {
            'streetEntityId': street_ref,
            'source': 'reviewed_link',
            'reviewedRef': street_ref,
        }, None
    candidate_ids = street_way_index.get(street_ref, [])
    if len(candidate_ids) == 1:
        return {
            'streetEntityId': candidate_ids[0],
            'source': 'reviewed_link',
            'reviewedRef': street_ref,
        }, None
    if not candidate_ids:
        return None, {
            'entityId': entity_id,
            'conflict': 'reviewed_link_unresolved',
            'reviewedRef': street_ref,
            'candidateStreetEntityIds': [],
            'sourceFiles': sorted({r['sourceFile'] for r in link_records}),
        }
    return None, {
        'entityId': entity_id,
        'conflict': 'reviewed_link_ambiguous',
        'reviewedRef': street_ref,
        'candidateStreetEntityIds': candidate_ids,
        'sourceFiles': sorted({r['sourceFile'] for r in link_records}),
    }


def apply_address_bindings(
    candidate_documents,
    road_collection,
    reviewed_sources,
    explicit_bindings_path=None,
    *,
    entity_report,
    approved_address_only_mappings=None,
):
    """Bind address owners by reviewed evidence or exact settlement-scoped name."""
    binding_context = _build_address_binding_context(
        candidate_documents,
        road_collection,
        reviewed_sources,
        explicit_bindings_path,
        entity_report,
    )
    report = {
        'applied': [],
        'conflicts': [],
        'unresolved': [],
        'addressOnlyStreets': [],
        'summary': {},
    }
    address_only_groups = defaultdict(list)

    for filename in ADDRESS_OWNER_FILES:
        document = candidate_documents.get(filename)
        if not isinstance(document, dict):
            continue
        for feature in document.get('features', []):
            _bind_address_owner(
                feature,
                filename,
                binding_context,
                address_only_groups,
                report,
            )

    _create_address_only_streets(
        address_only_groups,
        road_collection,
        report,
        approved_address_only_mappings,
    )
    road_collection['features'].sort(key=_feature_sort_key)
    report['summary'] = _address_binding_summary(report)
    return report


def _build_address_binding_context(
    candidate_documents,
    road_collection,
    reviewed_sources,
    explicit_bindings_path,
    entity_report,
):
    """Prepare street, settlement, and reviewed-evidence indexes for binding."""
    settlements_document = candidate_documents.get('settlements.geojson')
    if not isinstance(settlements_document, dict):
        raise ValueError('Address binding requires canonical settlements')
    settlement_scope_index = build_settlement_scope_index(settlements_document)
    explicit_bindings = load_explicit_bindings(explicit_bindings_path)
    street_way_index = build_street_way_index(road_collection)
    street_entity_ids = {
        feature.get('properties', {}).get('entityId')
        for feature in road_collection.get('features', [])
        if feature.get('properties', {}).get('kind') == 'street'
    }
    street_entity_ids.discard(None)
    street_ids_by_scoped_name = _road_streets_by_scoped_name(road_collection)
    reviewed_links = _reviewed_link_bindings(
        reviewed_sources, REVIEWED_ADDRESS_FILES,
    )
    reviewed_address_sources = _index_reviewed_address_sources(reviewed_sources)
    raw_address_streets = _entity_report_address_streets(entity_report)
    binding_context = _AddressBindingContext(
        explicit_bindings=explicit_bindings,
        street_way_index=street_way_index,
        street_entity_ids=street_entity_ids,
        street_ids_by_scoped_name=street_ids_by_scoped_name,
        settlement_scope_index=settlement_scope_index,
        reviewed_links=reviewed_links,
        reviewed_address_sources=reviewed_address_sources,
        raw_address_streets=raw_address_streets,
    )
    return binding_context


def _address_binding_summary(report):
    """Summarize how owner street IDs were applied or left unresolved."""
    applied_bindings = report['applied']
    return {
        'applied': len(applied_bindings),
        'conflicts': len(report['conflicts']),
        'unresolved': len(report['unresolved']),
        'boundByReviewedLink': sum(
            binding['source'] in ('reviewed_link', 'existing_binding')
            for binding in applied_bindings
        ),
        'boundByExplicitBinding': sum(
            binding['source'] == 'explicit_binding'
            for binding in applied_bindings
        ),
        'boundByScope': sum(
            binding['source'] == 'settlement_scope'
            for binding in applied_bindings
        ),
        'addressOnlyStreetsCreated': len(report['addressOnlyStreets']),
        'unresolvedByReason': _count_unresolved_reasons(report['unresolved']),
    }


def _bind_address_owner(
    feature,
    filename,
    binding_context,
    address_only_groups,
    report,
):
    """Bind one address owner or record why no street can be selected."""
    properties = feature.get('properties', {})
    entity_id = properties.get('entityId')
    if not isinstance(entity_id, str):
        return

    street_name, city_name = _address_names(
        properties,
        binding_context.reviewed_address_sources.get(entity_id),
        binding_context.raw_address_streets.get(entity_id),
    )
    existing_binding, is_blocked = _apply_reviewed_binding(
        feature,
        filename,
        binding_context,
        report,
    )
    if is_blocked:
        return

    if not isinstance(street_name, str) or not street_name.strip():
        return

    settlement_id, unresolved_reason, candidate_settlement_ids = (
        _settlement_scope_for_address(
            feature, city_name, binding_context.settlement_scope_index
        )
    )
    if unresolved_reason is not None:
        if existing_binding is None:
            _record_unresolved_binding(
                entity_id, filename, street_name, unresolved_reason,
                candidate_settlement_ids, report,
            )
        return

    _bind_scoped_address(
        entity_id,
        filename,
        properties,
        street_name,
        settlement_id,
        existing_binding,
        binding_context.street_ids_by_scoped_name,
        address_only_groups,
        report,
    )


def _bind_scoped_address(
    entity_id,
    filename,
    properties,
    street_name,
    settlement_id,
    existing_binding,
    street_ids_by_scoped_name,
    address_only_groups,
    report,
):
    """Use a scoped road street or queue the owner for an address-only street."""
    normalized_name = normalized_street_name(street_name)
    street_key = (settlement_id, normalized_name)
    scoped_street_id = street_ids_by_scoped_name.get(street_key)
    if existing_binding is not None:
        _report_reviewed_scope_difference(
            entity_id, filename, settlement_id, existing_binding,
            scoped_street_id, report,
        )
        return

    if scoped_street_id is not None:
        properties['addr:streetEntityId'] = scoped_street_id
        report['applied'].append({
            'entityId': entity_id,
            'file': filename,
            'streetEntityId': scoped_street_id,
            'source': 'settlement_scope',
            'settlementEntityId': settlement_id,
        })
        return

    address_only_groups[street_key].append({
        'entityId': entity_id,
        'file': filename,
        'streetName': street_name,
        'properties': properties,
    })


def _report_reviewed_scope_difference(
    entity_id,
    filename,
    settlement_id,
    existing_binding,
    scoped_street_id,
    report,
):
    """Record when a reviewed street differs from its current scoped match."""
    if (
        scoped_street_id is None
        or existing_binding['streetEntityId'] == scoped_street_id
    ):
        return
    report['conflicts'].append({
        'entityId': entity_id,
        'file': filename,
        'conflict': 'reviewed-binding-differs',
        'reviewedStreetEntityId': existing_binding['streetEntityId'],
        'scopedStreetEntityId': scoped_street_id,
        'settlementEntityId': settlement_id,
    })


def _apply_reviewed_binding(
    feature,
    filename,
    binding_context,
    report,
):
    """Apply an existing owner link, explicit mapping, or reviewed link in order."""
    properties = feature.get('properties', {})
    entity_id = properties.get('entityId')
    current_street_id = properties.get('addr:streetEntityId')
    if isinstance(current_street_id, str) and current_street_id.strip():
        binding = {
            'streetEntityId': current_street_id,
            'source': 'existing_binding',
        }
        report['applied'].append({
            'entityId': entity_id,
            'file': filename,
            **binding,
        })
        return binding, False

    explicit = binding_context.explicit_bindings.get(entity_id)
    if explicit is not None:
        properties['addr:streetEntityId'] = explicit['streetEntityId']
        binding = {
            'streetEntityId': explicit['streetEntityId'],
            'source': explicit['source'],
        }
        report['applied'].append({
            'entityId': entity_id,
            'file': filename,
            **binding,
        })
        return binding, False

    link_records = binding_context.reviewed_links.get(entity_id, [])
    if not link_records:
        return None, False

    binding, conflict = _resolve_reviewed_link(
        entity_id,
        link_records,
        binding_context.street_way_index,
        street_entity_ids=binding_context.street_entity_ids,
    )
    if conflict is not None:
        conflict['file'] = filename
        report['conflicts'].append(conflict)
        return None, True

    properties['addr:streetEntityId'] = binding['streetEntityId']
    report['applied'].append({
        'entityId': entity_id,
        'file': filename,
        **binding,
    })
    return binding, False


def _road_streets_by_scoped_name(road_collection):
    """Index current road streets by settlement and folded canonical name."""
    street_ids = {}
    for feature in road_collection.get('features', []):
        properties = feature.get('properties', {})
        if properties.get('kind') != 'street':
            continue
        name = properties.get('name')
        if not isinstance(name, str) or not name.strip():
            continue
        settlement_id = properties.get('settlementEntityId')
        street_key = (settlement_id, normalized_street_name(name))
        if street_key in street_ids:
            raise ValueError(
                f'{street_key}: duplicate scoped street name in road collection'
            )
        street_ids[street_key] = properties.get('entityId')
    return street_ids


def _address_names(properties, reviewed_source, raw_address_source):
    """Select the current street name and city from raw or reviewed owner facts."""
    reviewed_source = reviewed_source or {}
    raw_address_source = raw_address_source or {}
    street_name = raw_address_source.get('streetName')
    if not isinstance(street_name, str) or not street_name.strip():
        street_name = properties.get('addr:street')
    if not isinstance(street_name, str) or not street_name.strip():
        street_name = reviewed_source.get('addr:street')

    city_name = properties.get('addr:city')
    if not isinstance(city_name, str) or not city_name.strip():
        city_name = reviewed_source.get('addr:city')
    return street_name, city_name


def _entity_report_address_streets(entity_report):
    """Index raw PBF street names retained in the entity producer report."""
    if not isinstance(entity_report, dict):
        return {}
    address_streets = {}
    for record in entity_report.get('unresolvedAddressStreetNames', []):
        entity_id = record.get('entityId')
        street_name = record.get('streetName')
        if (
            isinstance(entity_id, str)
            and isinstance(street_name, str)
            and street_name.strip()
        ):
            address_streets.setdefault(entity_id, record)
    return address_streets


def _settlement_scope_for_address(feature, city_name, settlement_scope_index):
    """Resolve an owner point to one top-ranked settlement or report why not."""
    containing_scopes = {}
    if not isinstance(feature, dict):
        raise ValueError('Address owner feature must contain a geometry object')
    geometry_value = feature.get('geometry')
    if not isinstance(geometry_value, dict):
        raise ValueError('Address owner feature must contain a geometry object')

    owner_point = shape(geometry_value).representative_point()
    scope_tree = settlement_scope_index['tree']
    scope_geometries = settlement_scope_index['geometries']
    for geometry_index in scope_tree.query(owner_point):
        settlement_id = settlement_scope_index['settlementEntityIds'][
            geometry_index
        ]
        settlement_geometry = scope_geometries[geometry_index]
        if settlement_geometry.covers(owner_point):
            containing_scopes[settlement_id] = (
                settlement_scope_index['settlementRanksByEntityId'][
                    settlement_id
                ]
            )

    if containing_scopes:
        highest_rank = max(containing_scopes.values())
        top_settlement_ids = sorted(
            settlement_id
            for settlement_id, rank in containing_scopes.items()
            if rank == highest_rank
        )
        if len(top_settlement_ids) == 1:
            return top_settlement_ids[0], None, top_settlement_ids
        city_matches = _settlement_city_matches(
            city_name, top_settlement_ids,
            settlement_scope_index['settlementNamesByEntityId'],
        )
        if len(city_matches) == 1:
            return city_matches[0], None, top_settlement_ids
        return None, 'ambiguous-settlement', top_settlement_ids

    city_matches = _settlement_city_matches(
        city_name,
        settlement_scope_index['settlementNamesByEntityId'],
        settlement_scope_index['settlementNamesByEntityId'],
    )
    if len(city_matches) == 1:
        return city_matches[0], None, city_matches
    return None, 'no-settlement', city_matches


def _settlement_city_matches(city_name, settlement_ids, settlement_names):
    """Return exact folded settlement-name matches in stable entity-ID order."""
    if not isinstance(city_name, str) or not city_name.strip():
        return []
    city_key = normalized_street_name(city_name)
    matching_ids = [
        settlement_id
        for settlement_id in settlement_ids
        if settlement_id in settlement_names
        and normalized_street_name(settlement_names[settlement_id]) == city_key
    ]
    return sorted(matching_ids)


def _record_unresolved_binding(
    entity_id,
    filename,
    street_name,
    reason,
    settlement_ids,
    report,
):
    """Append one owner that has no safe street binding."""
    unresolved = {
        'entityId': entity_id,
        'file': filename,
        'addrStreet': street_name,
        'reason': reason,
    }
    if settlement_ids:
        unresolved['settlementEntityIds'] = settlement_ids
    report['unresolved'].append(unresolved)


def _create_address_only_streets(
    address_groups,
    road_collection,
    report,
    approved_address_only_mappings,
):
    """Create geometryless street identities from uniquely named owner groups."""
    for (settlement_id, normalized_name), owners in sorted(address_groups.items()):
        spelling_counts = Counter(owner['streetName'] for owner in owners)
        highest_frequency = max(spelling_counts.values())
        preferred_spellings = sorted(
            spelling
            for spelling, count in spelling_counts.items()
            if count == highest_frequency
        )
        if len(preferred_spellings) != 1:
            _record_address_only_spelling_tie(
                settlement_id, normalized_name, owners, spelling_counts, report
            )
            continue

        _append_address_only_street(
            settlement_id,
            preferred_spellings[0],
            owners,
            road_collection,
            report,
            approved_address_only_mappings,
        )


def _record_address_only_spelling_tie(
    settlement_id, normalized_name, owners, spelling_counts, report
):
    """Report competing spellings and leave their owners unresolved."""
    report['conflicts'].append({
        'conflict': 'address-only-street-spelling-tie',
        'settlementEntityId': settlement_id,
        'normalizedName': normalized_name,
        'spellings': [
            {'name': name, 'count': spelling_counts[name]}
            for name in sorted(spelling_counts)
        ],
        'sourceEntityIds': sorted(owner['entityId'] for owner in owners),
    })
    for owner in owners:
        _record_unresolved_binding(
            owner['entityId'],
            owner['file'],
            owner['streetName'],
            'address-only-street-spelling-tie',
            [settlement_id],
            report,
        )


def _append_address_only_street(
    settlement_id,
    name,
    owners,
    road_collection,
    report,
    approved_address_only_mappings,
):
    """Create a geometryless street from owner memberships and spelling."""
    owner_memberships = [
        {'sourceMemberships': [{
            'sourceEntityId': owner['entityId'],
            'sourceEntityVersion': owner['properties']['entityVersion'],
        }]}
        for owner in owners
    ]
    source_memberships = merge_source_memberships(owner_memberships)
    source_entity_ids = [
        membership['sourceEntityId'] for membership in source_memberships
    ]
    street_id, is_reused_identity = _approved_address_only_street_id(
        source_entity_ids,
        settlement_id,
        approved_address_only_mappings,
    )
    street_feature = {
        'type': 'Feature',
        'geometry': None,
        'properties': {
            'entityId': street_id,
            'entityVersion': None,
            'sourceMemberships': source_memberships,
            'kind': 'street',
            'name': name,
            'settlementEntityId': settlement_id,
        },
    }
    if is_reused_identity:
        street_feature['properties']['entityVersion'] = feature_content_version(
            street_feature
        )
    else:
        street_feature['properties']['entityVersion'] = content_version({
            'entityId': street_id,
            'kind': 'street',
            'sourceMemberships': source_memberships,
        })
    road_collection['features'].append(street_feature)
    report['addressOnlyStreets'].append({
        'entityId': street_id,
        'settlementEntityId': settlement_id,
        'name': name,
    })
    for owner in owners:
        owner['properties']['addr:streetEntityId'] = street_id
        report['applied'].append({
            'entityId': owner['entityId'],
            'file': owner['file'],
            'streetEntityId': street_id,
            'source': 'settlement_scope',
            'settlementEntityId': settlement_id,
        })


def _approved_address_only_street_id(
    source_entity_ids,
    settlement_id,
    approved_address_only_mappings,
):
    """Reuse one prior address street ID when its owners still match exactly."""
    source_entity_ids = sorted(source_entity_ids)
    matching_ids = sorted(
        mapping['entityId']
        for mapping in approved_address_only_mappings or []
        if sorted(
            membership['sourceEntityId']
            for membership in mapping['sourceMemberships']
        ) == source_entity_ids
    )
    if len(matching_ids) == 1:
        return matching_ids[0], True
    return deterministic_local_street_id(source_entity_ids, settlement_id), False


def _count_unresolved_reasons(unresolved):
    """Count unresolved address bindings by reason."""
    return dict(sorted(Counter(
        record['reason'] for record in unresolved
    ).items()))


def build_address_binding_report(
    candidate_documents,
    reviewed_sources,
    binding_report,
    road_collection,
):
    """Report remaining address facts that still have no canonical street binding."""
    unresolved = _collect_unresolved_address_bindings(
        candidate_documents, reviewed_sources, binding_report, road_collection
    )
    binding_summary = binding_report.get('summary', {})
    summary = {
        'appliedBindings': len(binding_report.get('applied', [])),
        'bindingConflicts': len(binding_report.get('conflicts', [])),
        'unresolvedAddressBindings': len(unresolved),
        'boundByReviewedLink': binding_summary.get('boundByReviewedLink', 0),
        'boundByExplicitBinding': binding_summary.get('boundByExplicitBinding', 0),
        'boundByScope': binding_summary.get('boundByScope', 0),
        'addressOnlyStreetsCreated': binding_summary.get(
            'addressOnlyStreetsCreated', 0
        ),
        'unresolvedByReason': _count_unresolved_reasons(unresolved),
    }
    return {
        'appliedBindings': binding_report.get('applied', []),
        'bindingConflicts': binding_report.get('conflicts', []),
        'unresolvedAddressBindings': unresolved,
        'addressOnlyStreets': binding_report.get('addressOnlyStreets', []),
        'summary': summary,
    }


def _collect_unresolved_address_bindings(
    candidate_documents, reviewed_sources, binding_report, road_collection
):
    """Collect unresolved address facts from candidate owner documents."""
    street_ids = {
        feature.get('properties', {}).get('entityId')
        for feature in road_collection.get('features', [])
        if feature.get('properties', {}).get('kind') == 'street'
    }
    street_ids.discard(None)
    conflicted_entity_ids = {
        conflict.get('entityId')
        for conflict in binding_report.get('conflicts', [])
        if isinstance(conflict.get('entityId'), str)
    }
    binding_unresolved = {
        record['entityId']: record
        for record in binding_report.get('unresolved', [])
        if isinstance(record.get('entityId'), str)
    }
    reviewed_address_sources = _index_reviewed_address_sources(reviewed_sources)
    unresolved = []
    for filename in ADDRESS_OWNER_FILES:
        document = candidate_documents.get(filename)
        if not isinstance(document, dict):
            continue
        for feature in document.get('features', []):
            unresolved_record = _unresolved_candidate_address_binding(
                feature,
                filename,
                street_ids,
                conflicted_entity_ids,
                binding_unresolved,
                reviewed_address_sources,
            )
            if unresolved_record is not None:
                unresolved.append(unresolved_record)

    unresolved_entity_ids = {
        record['entityId'] for record in unresolved
    }
    for binding_problem in binding_report.get('unresolved', []):
        entity_id = binding_problem.get('entityId')
        if entity_id in unresolved_entity_ids or entity_id in conflicted_entity_ids:
            continue
        unresolved.append(binding_problem)
        unresolved_entity_ids.add(entity_id)
    return unresolved


def _unresolved_candidate_address_binding(
    feature,
    filename,
    street_ids,
    conflicted_entity_ids,
    binding_unresolved,
    reviewed_address_sources,
):
    """Build a report entry for one address owner without a valid street ID."""
    properties = feature.get('properties', {})
    entity_id = properties.get('entityId')
    if not isinstance(entity_id, str) or entity_id in conflicted_entity_ids:
        return None

    street_entity_id = properties.get('addr:streetEntityId')
    if isinstance(street_entity_id, str) and street_entity_id in street_ids:
        return None
    reviewed = _reviewed_address_source(reviewed_address_sources, entity_id)
    if reviewed is None:
        return None

    binding_problem = binding_unresolved.get(entity_id, {})
    address_street = binding_problem.get('addrStreet', reviewed.get('addr:street'))
    has_address_street = (
        isinstance(address_street, str) and bool(address_street.strip())
    )
    has_reviewed_link = isinstance(reviewed.get('addr:streetEntityId'), str)
    if not has_address_street and not has_reviewed_link:
        return None

    unresolved = {
        'entityId': entity_id,
        'file': filename,
        'addrStreet': address_street,
        'reviewedStreetEntityId': reviewed.get('addr:streetEntityId'),
        'sourceFiles': reviewed.get('sourceFiles', []),
        'reason': binding_problem.get(
            'reason',
            'bound_street_missing'
            if isinstance(street_entity_id, str)
            else 'no_explicit_binding',
        ),
    }
    if binding_problem.get('settlementEntityIds'):
        unresolved['settlementEntityIds'] = binding_problem[
            'settlementEntityIds'
        ]
    return unresolved


def _index_reviewed_address_sources(reviewed_sources):
    """Index reviewed address facts once by their exact source entity IDs."""
    address_sources_by_entity = {}
    for filename in REVIEWED_ADDRESS_FILES:
        collection = reviewed_sources.get(filename)
        if not isinstance(collection, dict):
            continue
        for feature in collection.get('features', []):
            properties = feature.get('properties', {})
            entity_id = properties.get('entityId')
            if not isinstance(entity_id, str):
                continue
            if any(
                field in properties
                for field in ('addr:street', 'addr:city', 'addr:streetEntityId')
            ):
                address_source = address_sources_by_entity.setdefault(entity_id, {
                    'addr:street': None,
                    'addr:city': None,
                    'addr:streetEntityId': None,
                    'sourceFiles': [],
                })
                address_source['sourceFiles'].append(filename)
                if address_source['addr:street'] is None and isinstance(
                    properties.get('addr:street'), str
                ):
                    address_source['addr:street'] = properties['addr:street']
                if address_source['addr:city'] is None and isinstance(
                    properties.get('addr:city'), str
                ):
                    address_source['addr:city'] = properties['addr:city']
                if address_source['addr:streetEntityId'] is None and isinstance(
                    properties.get('addr:streetEntityId'), str
                ):
                    address_source['addr:streetEntityId'] = properties['addr:streetEntityId']

    for address_source in address_sources_by_entity.values():
        address_source['sourceFiles'] = sorted(set(address_source['sourceFiles']))
    return address_sources_by_entity


def _reviewed_address_source(reviewed_address_sources, entity_id):
    """Return indexed reviewed address facts for one source entity."""
    return reviewed_address_sources.get(entity_id)
