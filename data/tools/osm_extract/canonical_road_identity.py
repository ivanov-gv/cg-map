"""Shared source-membership operations for canonical road entities."""

import uuid

STREET_ID_NAMESPACE = uuid.UUID('d8f4d7d2-6db4-4e56-9ed4-59b5d3d4f5a1')


def _local_entity_id(canonical_key):
    return f'local:{uuid.uuid5(STREET_ID_NAMESPACE, canonical_key)}'


def deterministic_local_entity_id(source_entity_ids, identity_type):
    """Allocate a stable local entity ID from its type and source memberships."""
    canonical_key = '\n'.join(sorted(set(source_entity_ids)))
    return _local_entity_id(f'{identity_type}\n{canonical_key}')


def deterministic_local_street_id(source_entity_ids, settlement_entity_id=None):
    """Allocate a stable local street ID from scope and exact memberships."""
    canonical_key = '\n'.join(sorted(source_entity_ids))
    if settlement_entity_id is not None:
        canonical_key = f'{settlement_entity_id}\n{canonical_key}'
    return _local_entity_id(canonical_key)


def merge_source_memberships(identities):
    """Merge real source membership records and refuse version conflicts."""
    versions_by_source = {}
    for identity in identities:
        for membership in identity['sourceMemberships']:
            source_id = membership['sourceEntityId']
            version = membership['sourceEntityVersion']
            previous_version = versions_by_source.get(source_id)
            if previous_version is not None and previous_version != version:
                raise ValueError(f'{source_id}: conflicting source versions')
            versions_by_source[source_id] = version
    return [
        {
            'sourceEntityId': source_id,
            'sourceEntityVersion': version,
        }
        for source_id, version in sorted(
            versions_by_source.items(), key=lambda item: (item[0], str(item[1]))
        )
    ]