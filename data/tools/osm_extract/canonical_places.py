"""Normalize place owners and transferred facts."""

from .canonical_entity_common import (
    BUILDING_GREEN_LEISURE_VALUES,
    BUILDING_GREEN_OWNER_TARGETS,
    CONTACT_TAGS,
    CONTACT_TAGS_BY_OUTPUT_FIELD,
    LEGACY_CACHE_FIELDS,
    OSM_ID_PATTERN,
    OSM_ROLE_FIELDS,
    PLACE_FACT_FIELDS,
    PLACE_FACT_TAGS,
    PLACE_OWNER_FILES,
    STRUCTURAL_TAGS_BY_OWNER,
    _check_geometry,
    _feature_collection,
    _feature_sort_key,
    _features_by_id,
    _identity_properties,
    _new_report,
    _record_conflict,
    _record_retired,
    _record_unmapped,
    _record_unresolved_address_street,
    _street_entity_id_for_source,
)
from .geometry import rounded_geometry


def normalize_places(
    places,
    raw_entities,
    owners,
    owner_resolutions=None,
    address_street_bindings=None,
):
    """Restore raw POI geometry and transfer same-object facts to owners."""
    report = _new_report()
    owner_resolutions = owner_resolutions or {}
    place_features = _features_by_id(places, 'places', report)
    owner_ids = _owner_index(owners)
    output = []
    transfers = {}
    for entity_id in sorted(place_features):
        place = place_features[entity_id]
        candidate, transfer = _normalize_place_feature(
            entity_id,
            place,
            raw_entities,
            owner_ids,
            owner_resolutions,
            report,
            address_street_bindings,
        )
        if transfer:
            target, facts = transfer
            owner_feature = next(
                feature_value
                for owner_target, feature_value in owner_ids[entity_id]
                if owner_target == target
            )
            icon_point = _reviewed_icon_point(
                place, owner_feature.get('geometry')
            )
            if icon_point is not None:
                facts['iconPoint'] = icon_point
            target_transfers = transfers.setdefault(target, {})
            target_transfers[entity_id] = facts
        elif candidate:
            output.append(candidate)

    report['placeCount'] = len(place_features)
    report['independentPlaceCount'] = len(output)
    report['hostOwnedPlaces'] = sum(
        len(features) for features in transfers.values()
    )
    report['ownerFactTransfers'] = [
        {
            'targetCollection': target,
            'entityId': entity_id,
            'properties': facts,
        }
        for target in sorted(transfers)
        for entity_id, facts in sorted(transfers[target].items())
    ]
    transferred_icon_point_count = sum(
        'iconPoint' in facts
        for target_transfers in transfers.values()
        for facts in target_transfers.values()
    )
    independent_place_icon_point_count = sum(
        'iconPoint' in feature_value['properties']
        for feature_value in output
    )
    report['iconPointsFromReviewedPoints'] = (
        transferred_icon_point_count + independent_place_icon_point_count
    )
    output.sort(key=_feature_sort_key)
    return _feature_collection(output, 2), transfers, report


def _normalize_place_feature(
    entity_id,
    place,
    raw_entities,
    owner_ids,
    owner_resolutions,
    report,
    address_street_bindings,
):
    """Normalize one reviewed place as an independent fact or keyed transfer."""
    properties = place['properties']
    raw_entity = raw_entities.get(entity_id)
    is_osm_identity = bool(OSM_ID_PATTERN.fullmatch(entity_id))
    if raw_entity is None and is_osm_identity:
        _record_conflict(
            report,
            'identity',
            entity_id,
            'reviewed POI identity is absent from the pinned PBF',
        )
        return None, None
    if raw_entity and raw_entity.get('geometryError'):
        _record_conflict(
            report,
            'geometry',
            entity_id,
            raw_entity['geometryError'],
            {'sourceTags': raw_entity.get('tags', {})},
        )
        return None, None

    identity = _identity_properties(
        properties, raw_entities, report, 'reviewed place'
    )
    facts = _reviewed_place_facts(
        properties,
        raw_entity,
        entity_id,
        report,
        address_street_bindings,
    )
    has_owner, transfer = _place_owner_transfer(
        entity_id, raw_entity, facts, owner_ids, owner_resolutions, report
    )
    if has_owner:
        if transfer:
            target, _ = transfer
            _report_unmapped_place_tags(
                raw_entity.get('tags', {}), entity_id, target, report
            )
        return None, transfer
    if raw_entity is not None:
        _report_unmapped_place_tags(
            raw_entity.get('tags', {}), entity_id, None, report
        )
    candidate = _independent_place(
        place, raw_entity, facts, identity, entity_id, report
    )
    return candidate, None


def _reviewed_place_facts(
    properties, raw_entity, entity_id, report, address_street_bindings
):
    if raw_entity is None:
        return _non_osm_place_facts(properties, entity_id, report)
    return _place_facts(
        properties,
        raw_entity,
        entity_id,
        report,
        address_street_bindings,
    )


def _report_unmapped_place_tags(tags, entity_id, owner_target, report):
    mapped_tags = (
        set(PLACE_FACT_TAGS)
        | set(OSM_ROLE_FIELDS)
        | set(CONTACT_TAGS)
        | {'addr:street', 'source', 'created_by'}
    )
    structural_tags = STRUCTURAL_TAGS_BY_OWNER.get(
        owner_target, frozenset()
    )
    for key in sorted(set(tags) - mapped_tags - structural_tags):
        _record_unmapped(
            report, 'pinned-pbf', entity_id, key, tags[key]
        )


def _place_owner_transfer(
    entity_id, raw_entity, facts, owner_ids, owner_resolutions, report
):
    """Transfer same-object facts only; a building link does not merge identity."""
    matching_owners = owner_ids.get(entity_id, [])
    if not matching_owners:
        return False, None
    targets = {target for target, _ in matching_owners}
    if len(matching_owners) > 1:
        if entity_id in owner_resolutions:
            target = owner_resolutions[entity_id]
            if target is None:
                return True, None
        else:
            resolution = _building_green_owner_resolution(
                entity_id, raw_entity, targets
            )
            if resolution is None:
                _record_conflict(
                    report,
                    'identity',
                    entity_id,
                    'exact source identity has multiple owners without an '
                    'approved structural resolution',
                    {
                        'ownerTargets': sorted(targets),
                        'sourceTags': (
                            raw_entity.get('tags', {}) if raw_entity else {}
                        ),
                        'candidateFacts': facts,
                    },
                )
                return True, None
            target = resolution['target']
            report['resolvedOwnerCollisions'].append(resolution)
    else:
        target, _ = matching_owners[0]
    _check_owner_identity_versions(entity_id, raw_entity, matching_owners, report)
    if target not in targets:
        _record_conflict(
            report,
            'identity',
            entity_id,
            'resolved owner target is not an exact source identity match',
        )
        return True, None
    return True, (target, _owner_transfer_facts(target, facts))


def _owner_transfer_facts(target, facts):
    structural_roles = STRUCTURAL_TAGS_BY_OWNER.get(target, frozenset())
    duplicate_structural_roles = set(facts) & structural_roles
    if not duplicate_structural_roles:
        return facts
    return {
        key: value
        for key, value in facts.items()
        if key not in duplicate_structural_roles
    }


def _building_green_owner_resolution(entity_id, raw_entity, targets):
    """Resolve only reviewed building/green duplicates by source structure."""
    if raw_entity is None or set(targets) != BUILDING_GREEN_OWNER_TARGETS:
        return None
    source_tags = raw_entity.get('tags', {})
    if source_tags.get('building') != 'yes':
        return None
    leisure_kind = source_tags.get('leisure')
    if leisure_kind not in BUILDING_GREEN_LEISURE_VALUES:
        return None
    return {
        'entityId': entity_id,
        'target': 'buildings.geojson',
        'omittedLegacyOwnerFiles': ['green-areas.geojson'],
        'sourceTags': source_tags,
        'reason': (
            'the same OSM object has a building footprint and a distinct '
            'leisure role; keep one building owner'
        ),
    }


def _resolve_building_green_owners(owners, raw_entities, report):
    building_owners = owners.get('buildings.geojson', {})
    green_owners = owners.get('green-areas.geojson', {})
    overlaps = set(building_owners) & set(green_owners)
    resolutions = {}
    excluded_green_ids = []

    for entity_id in sorted(overlaps):
        owner_matches = [
            ('buildings.geojson', building_owners[entity_id]),
            ('green-areas.geojson', green_owners[entity_id]),
        ]
        raw_entity = raw_entities.get(entity_id)
        _check_owner_identity_versions(
            entity_id, raw_entity, owner_matches, report
        )
        resolution = _building_green_owner_resolution(
            entity_id, raw_entity, {target for target, _ in owner_matches}
        )
        if resolution is None:
            _record_conflict(
                report,
                'identity',
                entity_id,
                'building and green owner IDs overlap without an approved '
                'source-structure resolution',
                {
                    'ownerTargets': sorted(target for target, _ in owner_matches),
                    'sourceTags': raw_entity.get('tags', {}) if raw_entity else {},
                },
            )
            resolutions[entity_id] = None
            continue
        report['resolvedOwnerCollisions'].append(resolution)
        resolutions[entity_id] = resolution['target']
        excluded_green_ids.append(entity_id)
    return resolutions, sorted(excluded_green_ids)


def _check_owner_identity_versions(entity_id, raw_entity, owner_matches, report):
    """Require exact OSM owner versions without comparing cross-file facts."""
    if raw_entity is None or not OSM_ID_PATTERN.fullmatch(entity_id):
        return
    source_version = raw_entity.get('entityVersion')
    for target, owner_feature in owner_matches:
        owner_properties = owner_feature.get('properties', {})
        if owner_properties.get('entityVersion') != source_version:
            _record_conflict(
                report,
                'identity',
                entity_id,
                f'{target} owner version differs from the pinned PBF',
                {
                    'ownerVersion': owner_properties.get('entityVersion'),
                    'pbfVersion': source_version,
                },
            )


def _independent_place(place, raw_entity, facts, identity, entity_id, report):
    geometry = raw_entity.get('geometry') if raw_entity else place.get('geometry')
    if geometry is None:
        _record_conflict(
            report,
            'geometry',
            entity_id,
            'reviewed place has no preserved source geometry',
        )
        return None
    _check_geometry(
        {'geometry': geometry},
        entity_id,
        {'Point', 'Polygon', 'MultiPolygon'},
        report,
        'pinned POI geometry' if raw_entity else 'reviewed non-OSM place',
    )
    has_supported_role = any(facts.get(key) for key in OSM_ROLE_FIELDS)
    if not has_supported_role:
        _record_conflict(
            report,
            'classification',
            entity_id,
            'independent POI has no supported source role field',
        )
    properties = {**facts, **identity, 'kind': 'place'}
    icon_point = _reviewed_icon_point(place, geometry)
    if icon_point is not None:
        properties['iconPoint'] = icon_point
    return {
        'type': 'Feature',
        'geometry': geometry,
        'properties': properties,
    }


def _reviewed_icon_point(place, owner_geometry):
    """Return a rounded reviewed Point for an owner with non-Point geometry."""
    reviewed_geometry = place.get('geometry')
    has_reviewed_point = (
        isinstance(reviewed_geometry, dict)
        and reviewed_geometry.get('type') == 'Point'
    )
    has_non_point_owner = (
        isinstance(owner_geometry, dict)
        and owner_geometry.get('type') != 'Point'
    )
    if not has_reviewed_point or not has_non_point_owner:
        return None

    coordinates = reviewed_geometry.get('coordinates')
    if not isinstance(coordinates, (list, tuple)) or len(coordinates) != 2:
        return None
    return rounded_geometry(coordinates)


def _source_owner_ids(sources):
    owner_ids = set()
    for document in sources.values():
        if not isinstance(document, dict):
            continue
        for feature_value in document.get('features', []):
            entity_id = feature_value.get('properties', {}).get('entityId')
            if isinstance(entity_id, str):
                owner_ids.add(entity_id)
    return owner_ids


def _new_address_source_place_features(
    associations, existing_owner_ids, raw_entities
):
    place_features = []
    for entity_id in sorted(associations):
        if entity_id in existing_owner_ids:
            continue
        raw_entity = raw_entities.get(entity_id)
        if raw_entity is None:
            continue
        tags = raw_entity.get('tags', {})
        if not any(tags.get(key) for key in OSM_ROLE_FIELDS):
            continue
        place_features.append({
            'type': 'Feature',
            'geometry': raw_entity.get('geometry'),
            'properties': {
                'entityId': entity_id,
                'entityVersion': raw_entity.get('entityVersion'),
                'kind': 'place',
            },
        })
    return place_features


def _validate_address_street_bindings(bindings, raw_entities, report):
    if bindings is None:
        return
    if not isinstance(bindings, dict):
        _record_conflict(
            report,
            'identity',
            '',
            'caller-reviewed address street bindings must be a mapping',
        )
        return
    for entity_id, street_entity_id in sorted(
        bindings.items(), key=lambda item: str(item[0])
    ):
        if not isinstance(entity_id, str) or not OSM_ID_PATTERN.fullmatch(
            entity_id
        ):
            _record_conflict(
                report,
                'identity',
                str(entity_id),
                'street binding source has an invalid OSM identity',
            )
            continue
        raw_entity = raw_entities.get(entity_id)
        raw_tags = raw_entity.get('tags', {}) if raw_entity else {}
        tags = raw_tags if isinstance(raw_tags, dict) else {}
        if not tags.get('addr:street'):
            _record_conflict(
                report,
                'identity',
                entity_id,
                'street binding has no matching raw addr:street source',
            )
        if not isinstance(street_entity_id, str) or not OSM_ID_PATTERN.fullmatch(
            street_entity_id
        ):
            _record_conflict(
                report,
                'identity',
                str(entity_id),
                'street binding target has an invalid OSM identity',
                {'streetEntityId': street_entity_id},
            )


def _owner_index(owners):
    """Find owner targets only when their entityId is an exact source match."""
    owner_index = {}
    for target, owner_features in owners.items():
        for entity_id, feature_value in owner_features.items():
            owner_index.setdefault(entity_id, []).append((target, feature_value))
    return owner_index


def _place_facts(
    properties, raw_entity, entity_id, report, address_street_bindings=None
):
    """Map genuine OSM role and supported business facts once."""
    tags = raw_entity.get('tags', {})
    invalid_name_fields = _validate_place_name_tags(
        tags, properties, entity_id, report
    )
    mapped_tags = {
        key: value for key, value in tags.items()
        if key not in invalid_name_fields
    }
    mapped_properties = {
        key: value for key, value in properties.items()
        if key not in invalid_name_fields
    }
    facts = {
        key: tags[key] for key in OSM_ROLE_FIELDS if tags.get(key)
    }
    facts.update(_mapped_place_fact_values(
        mapped_tags, mapped_properties, entity_id, report
    ))
    if tags.get('addr:street'):
        _record_unmapped(
            report,
            'pinned-pbf',
            entity_id,
            'addr:street',
            tags['addr:street'],
        )
        street_entity_id = _street_entity_id_for_source(
            entity_id, address_street_bindings, report
        )
        if street_entity_id:
            facts['addr:streetEntityId'] = street_entity_id
        else:
            _record_unresolved_address_street(
                report,
                entity_id,
                tags['addr:street'],
                'places.geojson',
                'place',
            )
    retired_fields = LEGACY_CACHE_FIELDS | {'buildingEntityId', 'source'}
    for key in retired_fields:
        if key in properties:
            _record_retired(report, 'places.geojson', key)
    identity_fields = {
        'entityId', 'entityVersion', 'entityPart', 'kind',
        'sourceMemberships',
    }
    ignored_fields = (
        PLACE_FACT_FIELDS
        | frozenset(OSM_ROLE_FIELDS)
        | retired_fields
        | identity_fields
    )
    for key, value in properties.items():
        if key in ignored_fields:
            continue
        _record_unmapped(report, 'places.geojson', entity_id, key, value)
    return facts


def _validate_place_name_tags(tags, properties, entity_id, report):
    invalid_fields = set()
    for field in ('name', 'name:en', 'name:sr-Latn'):
        tag_value = tags.get(field)
        property_value = properties.get(field)
        has_invalid_value = (
            field in tags
            and (not isinstance(tag_value, str) or not tag_value.strip())
        ) or (
            field in properties
            and (
                not isinstance(property_value, str)
                or not property_value.strip()
            )
        )
        if has_invalid_value:
            _record_conflict(
                report,
                'fact',
                entity_id,
                f'{field!r} must be a nonblank string when supplied',
                {
                    'field': field,
                    'pinnedPbfValue': tag_value,
                    'reviewedValue': property_value,
                },
            )
            invalid_fields.add(field)
    return invalid_fields


def _mapped_place_fact_values(tags, properties, entity_id, report):
    """Map supported name, address, and contact source fields."""
    facts = {}
    for output_key in PLACE_FACT_TAGS:
        raw_value = tags.get(output_key)
        contact_key = CONTACT_TAGS_BY_OUTPUT_FIELD.get(output_key)
        contact_value = tags.get(contact_key)
        if raw_value and contact_value and raw_value != contact_value:
            _record_conflict(
                report,
                'fact',
                entity_id,
                f'OSM {output_key!r} conflicts with its contact:* tag',
                {
                    'field': output_key,
                    'plainTagValue': raw_value,
                    'contactTag': contact_key,
                    'contactValue': contact_value,
                },
            )
        selected_value = raw_value or contact_value
        legacy_value = properties.get(output_key)
        if selected_value and legacy_value and selected_value != legacy_value:
            _record_conflict(
                report,
                'fact',
                entity_id,
                f'pinned PBF and reviewed {output_key!r} values differ',
                {
                    'field': output_key,
                    'pinnedPbfValue': selected_value,
                    'reviewedValue': legacy_value,
                },
            )
        if selected_value:
            facts[output_key] = selected_value
        elif legacy_value not in (None, ''):
            _record_conflict(
                report,
                'fact',
                entity_id,
                f'reviewed {output_key!r} is absent from pinned PBF tags',
                {
                    'field': output_key,
                    'pinnedPbfValue': None,
                    'reviewedValue': legacy_value,
                },
            )
            facts[output_key] = legacy_value
    return facts


def _non_osm_place_facts(properties, entity_id, report):
    """Keep reviewed non-OSM facts without inventing upstream lineage."""
    invalid_name_fields = _validate_place_name_tags(
        {}, properties, entity_id, report
    )
    supported_fields = PLACE_FACT_FIELDS | frozenset(OSM_ROLE_FIELDS)
    facts = {}
    for key, value in properties.items():
        if (
            key in supported_fields
            and key not in invalid_name_fields
        ):
            facts[key] = value
        elif key in (
            'entityId', 'entityVersion', 'entityPart', 'kind',
            'sourceMemberships',
        ):
            continue
        elif key in LEGACY_CACHE_FIELDS or key in {
            'buildingEntityId', 'source', 'addr:street',
        }:
            _record_retired(report, 'places.geojson', key)
        else:
            _record_unmapped(report, 'places.geojson', entity_id, key, value)
    return facts


def _legacy_place_owners(sources, report):
    """Index legacy owner entities by target file without geometry matching."""
    owners = {}
    for target, source_files in PLACE_OWNER_FILES.items():
        owners[target] = {}
        for source_file in source_files:
            document = sources.get(source_file)
            if document is None:
                continue
            features = _features_by_id(document, source_file, report)
            for entity_id, feature_value in features.items():
                if entity_id in owners[target]:
                    _record_conflict(
                        report,
                        'identity',
                        entity_id,
                        f'{target} contains the same identity in multiple inputs',
                    )
                else:
                    owners[target][entity_id] = feature_value
    return owners
