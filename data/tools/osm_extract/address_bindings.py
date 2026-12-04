"""Resolve address street bindings from explicit reviewed sources only.

Bindings come from exact upstream associatedStreet relations, existing reviewed
links, or explicit reviewed keyed bindings. Ambiguous or missing bindings are
reported, never guessed.
"""

from __future__ import annotations

import json
from pathlib import Path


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
):
    """Apply explicit street bindings to building and place candidates.

    Only existing reviewed links and explicit reviewed keyed bindings are used.
    The function never resolves by name, proximity, or geometry.
    """
    explicit_bindings = load_explicit_bindings(explicit_bindings_path)
    street_way_index = build_street_way_index(road_collection)
    street_entity_ids = {
        feature.get('properties', {}).get('entityId')
        for feature in road_collection.get('features', [])
        if feature.get('properties', {}).get('kind') == 'street'
    }
    street_entity_ids.discard(None)
    reviewed_links = _reviewed_link_bindings(
        reviewed_sources,
        ('buildings.geojson', 'building-labels.geojson', 'places.geojson'),
    )
    report = {
        'applied': [],
        'conflicts': [],
        'unresolved': [],
        'summary': {},
    }

    for filename in ('buildings.geojson', 'places.geojson'):
        document = candidate_documents.get(filename)
        if not isinstance(document, dict):
            continue
        for feature in document.get('features', []):
            _bind_feature_address(
                feature, filename, reviewed_links, explicit_bindings,
                street_way_index, street_entity_ids, report
            )

    report['summary'] = {
        'applied': len(report['applied']),
        'conflicts': len(report['conflicts']),
        'unresolved': len(report['unresolved']),
    }
    return report


def _bind_feature_address(
    feature, filename, reviewed_links, explicit_bindings, street_way_index, street_entity_ids, report
):
    properties = feature.get('properties', {})
    entity_id = properties.get('entityId')
    if not isinstance(entity_id, str):
        return
    if isinstance(properties.get('addr:streetEntityId'), str):
        return

    explicit = explicit_bindings.get(entity_id)
    if explicit is not None:
        properties['addr:streetEntityId'] = explicit['streetEntityId']
        report['applied'].append({
            'entityId': entity_id,
            'file': filename,
            'streetEntityId': explicit['streetEntityId'],
            'source': explicit['source'],
        })
        return

    link_records = reviewed_links.get(entity_id, [])
    if not link_records:
        return

    binding, conflict = _resolve_reviewed_link(
        entity_id, link_records, street_way_index, street_entity_ids=street_entity_ids
    )
    if conflict is not None:
        conflict['file'] = filename
        report['conflicts'].append(conflict)
        return
    properties['addr:streetEntityId'] = binding['streetEntityId']
    report['applied'].append({
        'entityId': entity_id,
        'file': filename,
        'streetEntityId': binding['streetEntityId'],
        'source': binding['source'],
        'reviewedRef': binding['reviewedRef'],
    })


def build_address_binding_report(
    candidate_documents,
    reviewed_sources,
    binding_report,
    road_collection,
):
    """Report remaining address facts that still have no canonical street binding."""
    unresolved = []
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
    reviewed_address_sources = _index_reviewed_address_sources(reviewed_sources)
    for filename in ('buildings.geojson', 'places.geojson'):
        document = candidate_documents.get(filename)
        if not isinstance(document, dict):
            continue
        for feature in document.get('features', []):
            properties = feature.get('properties', {})
            entity_id = properties.get('entityId')
            if not isinstance(entity_id, str):
                continue
            street_entity_id = properties.get('addr:streetEntityId')
            if isinstance(street_entity_id, str) and street_entity_id in street_ids:
                continue
            reviewed = _reviewed_address_source(reviewed_address_sources, entity_id)
            if reviewed is None:
                continue
            if entity_id in conflicted_entity_ids:
                continue
            if isinstance(street_entity_id, str):
                reason = 'bound_street_missing'
            else:
                reason = 'no_explicit_binding'
            unresolved.append({
                'entityId': entity_id,
                'file': filename,
                'addrStreet': reviewed.get('addr:street'),
                'reviewedStreetEntityId': reviewed.get('addr:streetEntityId'),
                'sourceFiles': reviewed.get('sourceFiles', []),
                'reason': reason,
            })

    report = {
        'appliedBindings': binding_report.get('applied', []),
        'bindingConflicts': binding_report.get('conflicts', []),
        'unresolvedAddressBindings': unresolved,
        'summary': {
            'appliedBindings': len(binding_report.get('applied', [])),
            'bindingConflicts': len(binding_report.get('conflicts', [])),
            'unresolvedAddressBindings': len(unresolved),
        },
    }
    return report


def _index_reviewed_address_sources(reviewed_sources):
    """Index reviewed address facts once by their exact source entity IDs."""
    address_sources_by_entity = {}
    for filename in ('buildings.geojson', 'building-labels.geojson', 'places.geojson'):
        collection = reviewed_sources.get(filename)
        if not isinstance(collection, dict):
            continue
        for feature in collection.get('features', []):
            properties = feature.get('properties', {})
            entity_id = properties.get('entityId')
            if not isinstance(entity_id, str):
                continue
            if 'addr:street' in properties or 'addr:streetEntityId' in properties:
                address_source = address_sources_by_entity.setdefault(entity_id, {
                    'addr:street': None,
                    'addr:streetEntityId': None,
                    'sourceFiles': [],
                })
                address_source['sourceFiles'].append(filename)
                if address_source['addr:street'] is None and isinstance(
                    properties.get('addr:street'), str
                ):
                    address_source['addr:street'] = properties['addr:street']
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
