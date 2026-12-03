"""Shared source-membership operations for canonical road entities."""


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