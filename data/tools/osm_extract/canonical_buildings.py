"""Normalize building owners and address facts."""

from .canonical_entity_common import (
    ADDRESS_FACT_TAGS,
    BUILDING_FACT_FIELDS,
    ENTRANCE_FACT_FIELDS,
    LEGACY_CACHE_FIELDS,
    OSM_ID_PATTERN,
    OSM_ROLE_FIELDS,
    ROAD_NODE_ADJACENT_WAYS,
    ROAD_NODE_ENTRANCE_PARENTS,
    _check_geometry,
    _copy_allowed_properties,
    _feature_collection,
    _feature_sort_key,
    _features_by_id,
    _identity_properties,
    _merge_fact,
    _new_report,
    _record_conflict,
    _record_retired,
    _record_unmapped,
    _record_unresolved_address_street,
    _street_entity_id_for_source,
)


def normalize_buildings(
    buildings,
    labels,
    entrances,
    raw_entities,
    owner_transfers=None,
    excluded_owner_ids=(),
    address_source_associations=None,
    existing_owner_ids=(),
    address_street_bindings=None,
):
    """Normalize footprints while keeping address facts on their raw owners."""
    report = _new_report()
    owner_transfers = owner_transfers or {}
    excluded_owner_ids = set(excluded_owner_ids)
    building_features = _building_features_without_excluded_owners(
        buildings, excluded_owner_ids, report
    )
    label_features = _features_by_id(labels, 'building labels', report)
    entrance_features = _features_by_id(entrances, 'building entrances', report)
    if address_source_associations is None:
        address_source_associations = _building_address_associations(
            buildings, labels, raw_entities, report
        )
    existing_owner_ids = set(existing_owner_ids)
    existing_owner_ids.update(building_features)
    existing_owner_ids.update(entrance_features)
    building_ids = set(building_features)
    output = _normalize_building_owners(
        building_features,
        label_features,
        owner_transfers,
        raw_entities,
        report,
        address_source_associations,
        address_street_bindings,
    )
    entrances_output = _normalize_building_entrances(
        labels,
        entrance_features,
        building_ids,
        raw_entities,
        report,
        address_street_bindings,
    )
    output.extend(entrances_output)
    address_output = _normalize_address_features(
        address_source_associations,
        existing_owner_ids,
        building_ids,
        raw_entities,
        address_street_bindings,
        report,
    )
    output.extend(address_output)
    _record_orphan_building_labels(label_features, building_features, report)
    _record_building_normalization_counts(
        report,
        building_features,
        excluded_owner_ids,
        label_features,
        address_output,
    )
    output.sort(key=_feature_sort_key)
    return _feature_collection(output, 2), report


def _building_features_without_excluded_owners(
    buildings, excluded_owner_ids, report
):
    """Return retained building owners and report missing resolved copies."""
    building_features = _features_by_id(buildings, 'buildings', report)
    for entity_id in sorted(excluded_owner_ids):
        if entity_id not in building_features:
            _record_conflict(
                report,
                'identity',
                entity_id,
                'resolved green owner has no matching legacy building copy',
            )
        else:
            del building_features[entity_id]
    return building_features


def _normalize_building_owners(
    building_features,
    label_features,
    owner_transfers,
    raw_entities,
    report,
    address_source_associations,
    address_street_bindings,
):
    """Normalize retained footprints with their label and explicit transfers."""
    return [
        _normalize_building_feature(
            entity_id,
            building_features[entity_id],
            label_features.get(entity_id),
            owner_transfers.get(entity_id, {}),
            raw_entities,
            report,
            address_source_associations,
            address_street_bindings,
        )
        for entity_id in sorted(building_features)
    ]


def _record_building_normalization_counts(
    report,
    building_features,
    excluded_owner_ids,
    label_features,
    address_output,
):
    """Record normalized owner counts and legacy placement provenance."""
    report['buildingCount'] = len(building_features)
    report['addressPointCount'] = len(address_output)
    report['excludedOwnerIds'] = sorted(excluded_owner_ids)
    report['labelPlacementCount'] = len(label_features)
    report['legacyPlacementProvenance'] = (
        _legacy_placement_provenance(building_features, label_features)
    )


def _legacy_placement_provenance(building_features, label_features):
    icon_count = sum(
        'iconPoint' in feature_value['properties']
        for feature_value in building_features.values()
    )
    return {
        'labelPoint': {
            'sourceFile': 'building-labels.geojson',
            'sourceGeometry': 'Point',
            'matchedBy': 'entityId',
            'featureCount': len(label_features),
            'meaning': (
                'reviewed label placement annotation, not upstream OSM '
                'point geometry'
            ),
        },
        'iconPoint': {
            'sourceFile': 'buildings.geojson',
            'featureCount': icon_count,
            'meaning': 'preserved reviewed icon placement annotation',
        },
    }


def _normalize_building_entrances(
    labels,
    entrance_features,
    building_ids,
    raw_entities,
    report,
    address_street_bindings,
):
    embedded_entrance_ids, embedded_copy_count = _embedded_entrance_ids(
        labels, report
    )
    collapsed_copies = sum(
        entity_id in embedded_entrance_ids
        and entity_id not in ROAD_NODE_ENTRANCE_PARENTS
        for entity_id in entrance_features
    )
    normalized_entrances = [
        _normalize_entrance_feature(
            entity_id,
            entrance_features[entity_id],
            building_ids,
            raw_entities,
            report,
            address_street_bindings,
        )
        for entity_id in sorted(entrance_features)
    ]
    output = [
        feature_value
        for feature_value in normalized_entrances
        if feature_value is not None
    ]

    for entity_id in sorted(embedded_entrance_ids - set(entrance_features)):
        _record_conflict(
            report,
            'identity',
            entity_id,
            'nested entrance copy has no standalone source point',
        )
    report['entranceCopiesCollapsed'] = collapsed_copies
    report['embeddedEntranceCopyCount'] = embedded_copy_count
    report['reviewedEntranceAssociationCount'] = len(entrance_features)
    report['entranceCount'] = len(output)
    return output


def _record_orphan_building_labels(label_features, building_features, report):
    orphan_ids = set(label_features) - set(building_features)
    for entity_id in sorted(orphan_ids):
        _record_conflict(
            report,
            'identity',
            entity_id,
            'stored label has no footprint with the same entityId',
        )


def _normalize_building_feature(
    entity_id,
    building,
    label,
    owner_transfer,
    raw_entities,
    report,
    address_source_associations,
    address_street_bindings,
):
    properties = building['properties']
    _check_geometry(
        building, entity_id, {'Polygon'}, report, 'building geometry'
    )
    identity = _identity_properties(properties, raw_entities, report, 'building')
    output_properties = _copy_allowed_properties(
        properties,
        BUILDING_FACT_FIELDS,
        'buildings.geojson',
        entity_id,
        report,
    )
    output_properties.update(identity)
    output_properties['kind'] = 'building'
    _merge_osm_role_fields(output_properties, entity_id, raw_entities, report)
    _merge_raw_address_facts(
        output_properties,
        properties,
        raw_entities.get(entity_id),
        entity_id,
        'buildings.geojson',
        'building',
        report,
        address_street_bindings,
    )
    _merge_label_facts(
        output_properties,
        label,
        building,
        entity_id,
        raw_entities,
        report,
    )
    for key, value in owner_transfer.items():
        _merge_fact(
            output_properties,
            key,
            value,
            entity_id,
            report,
            'exact-identity POI transfer',
        )
    return {
        'type': 'Feature',
        'geometry': building['geometry'],
        'properties': output_properties,
    }


def _merge_osm_role_fields(properties, entity_id, raw_entities, report):
    raw_entity = raw_entities.get(entity_id)
    if raw_entity is None:
        return
    tags = raw_entity.get('tags', {})
    for key in OSM_ROLE_FIELDS:
        value = tags.get(key)
        if value:
            _merge_fact(
                properties,
                key,
                value,
                entity_id,
                report,
                'pinned OSM role tag',
            )


def _merge_label_facts(
    output_properties,
    label,
    building,
    entity_id,
    raw_entities,
    report,
):
    """Attach stored placement and supported label facts to its owner."""
    if label is None:
        return
    _check_geometry(label, entity_id, {'Point'}, report, 'stored label placement')
    label_properties = label['properties']
    building_properties = building['properties']
    if label_properties.get('entityVersion') != building_properties.get(
        'entityVersion'
    ):
        _record_conflict(
            report,
            'identity',
            entity_id,
            'stored label and footprint versions differ',
        )
    label_geometry = label.get('geometry') or {}
    _merge_fact(
        output_properties,
        'labelPoint',
        label_geometry.get('coordinates'),
        entity_id,
        report,
        'stored label placement',
    )
    for key, value in label_properties.items():
        if key == 'addr:housenumber':
            if output_properties.get('addr:housenumber'):
                _merge_fact(
                    output_properties,
                    key,
                    value,
                    entity_id,
                    report,
                    'building label with direct building number',
                )
            else:
                _record_retired_address_aggregate(
                    entity_id,
                    value,
                    label_properties,
                    raw_entities,
                    report,
                )
        elif key in ADDRESS_FACT_TAGS:
            _record_unmapped(
                report, 'building-labels.geojson', entity_id, key, value
            )
        elif key in BUILDING_FACT_FIELDS:
            _merge_fact(
                output_properties,
                key,
                value,
                entity_id,
                report,
                'building label',
            )
        elif key == 'building_number':
            _record_building_number_deduplication(
                building, entity_id, value, raw_entities, report
            )
        elif key == 'addr:street':
            _record_unmapped(
                report, 'building-labels.geojson', entity_id, key, value
            )
        elif key in LEGACY_CACHE_FIELDS or key == 'addr:streetEntityId':
            _record_retired(report, 'building-labels.geojson', key)
        elif key not in {
            'entityId', 'entityVersion', 'entityPart', 'kind',
            'sourceMemberships',
        }:
            _record_unmapped(
                report, 'building-labels.geojson', entity_id, key, value
            )


def _building_address_associations(
    buildings, labels, raw_entities, report
):
    """Return unique raw-node mappings from labels to building owners."""
    building_features = _features_by_id(buildings, 'buildings', report)
    label_features = _features_by_id(labels, 'building labels', report)
    candidate_buildings_by_source = {}
    for building_id, label in sorted(label_features.items()):
        building = building_features.get(building_id)
        if building is None:
            continue
        building_properties = building['properties']
        raw_building = raw_entities.get(building_id)
        direct_number = building_properties.get('addr:housenumber')
        if not direct_number and raw_building:
            direct_number = raw_building.get('tags', {}).get(
                'addr:housenumber'
            )
        label_properties = label['properties']
        if direct_number or not label_properties.get('addr:housenumber'):
            continue
        source_ids = label_properties.get('address_sources')
        valid_source_ids = _valid_building_address_source_ids(
            building_id, source_ids, report
        )
        for source_id in valid_source_ids:
            candidate_buildings_by_source.setdefault(
                source_id, set()
            ).add(building_id)

    return _unique_building_address_associations(
        candidate_buildings_by_source, report
    )


def _valid_building_address_source_ids(building_id, source_ids, report):
    """Validate one label's keyed source IDs and retain distinct OSM nodes."""
    if not isinstance(source_ids, list) or not source_ids:
        _record_conflict(
            report,
            'identity',
            building_id,
            'derived label number has no keyed address_sources list',
        )
        return []

    valid_source_ids = []
    seen_source_ids = set()
    for source_id in source_ids:
        is_valid_osm_identity = (
            isinstance(source_id, str)
            and OSM_ID_PATTERN.fullmatch(source_id)
        )
        if not is_valid_osm_identity:
            _record_conflict(
                report,
                'identity',
                building_id,
                'address_sources contains an invalid OSM identity',
                {'addressSourceId': source_id},
            )
            continue
        if not source_id.startswith('node/'):
            _record_conflict(
                report,
                'identity',
                source_id,
                'building address sources must be raw OSM nodes',
                {'buildingEntityId': building_id},
            )
            continue
        if source_id in seen_source_ids:
            _record_conflict(
                report,
                'identity',
                source_id,
                'address_sources repeats a source identity',
                {'buildingEntityId': building_id},
            )
            continue
        seen_source_ids.add(source_id)
        valid_source_ids.append(source_id)
    return valid_source_ids


def _unique_building_address_associations(
    candidate_buildings_by_source, report
):
    """Keep associations whose source node has exactly one label owner."""
    associations = {}
    for source_id, building_ids in sorted(candidate_buildings_by_source.items()):
        if len(building_ids) != 1:
            _record_conflict(
                report,
                'identity',
                source_id,
                'address source is keyed to multiple building labels',
                {'buildingEntityIds': sorted(building_ids)},
            )
            continue
        associations[source_id] = next(iter(building_ids))
    return associations


def building_address_source_ids(buildings, labels):
    """Return raw address nodes referenced by derived building labels."""
    return set(
        _building_address_associations(
            buildings, labels, {}, _new_report()
        )
    )


def _record_retired_address_aggregate(
    building_id,
    aggregate,
    label_properties,
    raw_entities,
    report,
):
    """Validate a retired label number against its keyed raw address nodes."""
    source_ids = label_properties.get('address_sources')
    if not isinstance(source_ids, list):
        source_ids = []
    source_addresses = []
    source_numbers = set()
    for source_id in source_ids:
        source_address = _retired_address_source(
            building_id, source_id, raw_entities, report
        )
        source_addresses.append(source_address)
        number = source_address['number']
        if number:
            source_numbers.add(number)

    reconstructed_aggregate = '; '.join(sorted(source_numbers))
    if reconstructed_aggregate != aggregate:
        _record_conflict(
            report,
            'fact',
            building_id,
            'derived label number does not match its pinned source nodes',
            {
                'labelValue': aggregate,
                'sourceValue': reconstructed_aggregate,
            },
        )
    report['retiredAddressAggregates'].append({
        'entityId': building_id,
        'field': 'addr:housenumber',
        'value': aggregate,
        'sourceAddresses': sorted(
            source_addresses,
            key=lambda source: str(source['entityId']),
        ),
        'reason': (
            'derived label aggregate retired; raw address facts stay on '
            'their source owners'
        ),
    })
    _record_retired(report, 'building-labels.geojson', 'addr:housenumber')


def _retired_address_source(building_id, source_id, raw_entities, report):
    """Describe one keyed source node in a retired label aggregate report."""
    if not isinstance(source_id, str) or not source_id.startswith('node/'):
        return {
            'entityId': source_id,
            'entityVersion': None,
            'number': None,
        }

    raw_entity = raw_entities.get(source_id)
    if raw_entity is None:
        _record_conflict(
            report,
            'identity',
            source_id,
            'derived address number source is absent from the pinned PBF',
            {'buildingEntityId': building_id},
        )
        return {
            'entityId': source_id,
            'entityVersion': None,
            'number': None,
        }

    identity = _identity_properties(
        {
            'entityId': source_id,
            'entityVersion': raw_entity.get('entityVersion'),
        },
        raw_entities,
        report,
        'building address source',
    )
    tags = raw_entity.get('tags', {})
    return {
        'entityId': source_id,
        'entityVersion': identity['entityVersion'],
        'number': tags.get('addr:housenumber'),
    }


def _normalize_address_features(
    associations,
    existing_owner_ids,
    building_ids,
    raw_entities,
    address_street_bindings,
    report,
):
    """Build address Point owners from uniquely keyed, unowned raw nodes."""
    address_features = []
    for entity_id, building_id in sorted(associations.items()):
        raw_entity = _unowned_address_source(
            entity_id, existing_owner_ids, raw_entities, report
        )
        if raw_entity is None:
            continue

        identity = _identity_properties(
            {
                'entityId': entity_id,
                'entityVersion': raw_entity.get('entityVersion'),
            },
            raw_entities,
            report,
            'address owner',
        )
        geometry = _pinned_address_point_geometry(
            entity_id, raw_entity, report
        )
        if geometry is None:
            continue

        tags = raw_entity.get('tags', {})
        properties = {
            key: tags[key] for key in ADDRESS_FACT_TAGS if tags.get(key)
        }
        if building_id in building_ids:
            properties['buildingEntityId'] = building_id
            report['addressBuildingAssociationAnnotations'].append({
                'entityId': entity_id,
                'buildingEntityId': building_id,
                'evidence': (
                    'audited address_sources member of the legacy label, '
                    'not a raw parent fact'
                ),
            })
        _add_address_street_link(
            properties,
            entity_id,
            tags,
            address_street_bindings,
            report,
        )
        _report_unmapped_address_tags(tags, entity_id, report)
        address_features.append({
            'type': 'Feature',
            'geometry': geometry,
            'properties': {**properties, **identity, 'kind': 'address'},
        })
    return address_features


def _unowned_address_source(entity_id, existing_owner_ids, raw_entities, report):
    """Return an eligible raw address node, reporting absent or invalid IDs."""
    if entity_id in existing_owner_ids:
        return None

    raw_entity = raw_entities.get(entity_id)
    if raw_entity is None:
        _record_conflict(
            report,
            'identity',
            entity_id,
            'address source is absent from the pinned PBF',
        )
        return None
    if not entity_id.startswith('node/'):
        _record_conflict(
            report,
            'identity',
            entity_id,
            'address owner must retain a raw OSM node identity',
        )
        return None

    tags = raw_entity.get('tags', {})
    has_active_poi_role = any(tags.get(key) for key in OSM_ROLE_FIELDS)
    has_address_number = bool(tags.get('addr:housenumber'))
    if has_active_poi_role or not has_address_number:
        return None
    return raw_entity


def _pinned_address_point_geometry(entity_id, raw_entity, report):
    """Validate and return the original Point geometry for an address node."""
    geometry = raw_entity.get('geometry')
    _check_geometry(
        {'geometry': geometry},
        entity_id,
        {'Point'},
        report,
        'pinned address source geometry',
    )
    is_point_geometry = (
        isinstance(geometry, dict) and geometry.get('type') == 'Point'
    )
    if not is_point_geometry:
        return None
    return geometry


def _record_building_number_deduplication(
    building, entity_id, value, raw_entities, report
):
    """Deduplicate a label alias only when the footprint owns the same fact."""
    owner_value = building['properties'].get('addr:housenumber')
    raw_entity = raw_entities.get(entity_id)
    raw_value = (
        raw_entity.get('tags', {}).get('addr:housenumber')
        if raw_entity else None
    )
    if value != owner_value or value != raw_value:
        _record_conflict(
            report,
            'fact',
            entity_id,
            'label building_number is not already owned by its footprint',
            {
                'field': 'building_number',
                'labelValue': value,
                'rawFootprintValue': raw_value,
                'ownerValue': owner_value,
            },
        )
        return
    report['deduplicatedSourceFacts'].append({
        'sourceFile': 'building-labels.geojson',
        'entityId': entity_id,
        'field': 'building_number',
        'targetField': 'addr:housenumber',
        'value': value,
        'reason': 'same-ID footprint already owns the raw addr:housenumber',
    })


def _normalize_entrance_feature(
    entity_id,
    entrance,
    building_ids,
    raw_entities,
    report,
    address_street_bindings,
):
    if entity_id in ROAD_NODE_ENTRANCE_PARENTS:
        _record_road_node_transfer(entity_id, entrance, raw_entities, report)
        return None
    properties = entrance['properties']
    _check_geometry(entrance, entity_id, {'Point'}, report, 'entrance geometry')
    building_id = properties.get('buildingEntityId')
    if building_id not in building_ids:
        _record_conflict(
            report,
            'identity',
            entity_id,
            f'explicit entrance owner {building_id!r} is not a building',
        )
    identity = _identity_properties(properties, raw_entities, report, 'entrance')
    output_properties = _copy_allowed_properties(
        properties,
        ENTRANCE_FACT_FIELDS,
        'building-entrances.geojson',
        entity_id,
        report,
    )
    output_properties.update(identity)
    output_properties['kind'] = 'entrance'
    raw_entity = raw_entities.get(entity_id)
    _merge_raw_address_facts(
        output_properties,
        properties,
        raw_entity,
        entity_id,
        'building-entrances.geojson',
        'entrance',
        report,
        address_street_bindings,
    )
    if raw_entity is not None:
        _report_unmapped_entrance_tags(
            raw_entity.get('tags', {}), entity_id, report
        )
    return {
        'type': 'Feature',
        'geometry': entrance['geometry'],
        'properties': output_properties,
    }


def _record_road_node_transfer(entity_id, entrance, raw_entities, report):
    """Retain the audited road entrance without its false building parent."""
    properties = entrance['properties']
    raw_entity = raw_entities.get(entity_id)
    expected_parent = ROAD_NODE_ENTRANCE_PARENTS[entity_id]
    if properties.get('buildingEntityId') != expected_parent:
        _record_conflict(
            report,
            'identity',
            entity_id,
            'audited road-node entrance has an unexpected legacy parent',
        )
    identity = _identity_properties(
        properties, raw_entities, report, 'audited road-node entrance'
    )
    if raw_entity is None:
        return
    tags = raw_entity.get('tags', {})
    if tags.get('entrance') != 'yes':
        _record_conflict(
            report,
            'fact',
            entity_id,
            'audited road-node entrance tag differs from the pinned PBF',
        )
        return
    geometry = raw_entity.get('geometry')
    if geometry is None:
        _record_conflict(
            report,
            'geometry',
            entity_id,
            'audited road-node entrance has no pinned PBF point',
        )
        return
    _check_geometry(
        {'geometry': geometry},
        entity_id,
        {'Point'},
        report,
        'audited road-node entrance',
    )
    transfer = _road_node_transfer_record(
        entity_id,
        identity,
        geometry,
        tags,
        properties.get('buildingEntityId'),
        raw_entities,
    )
    report.setdefault('roadNodeFactTransfers', []).append(transfer)


def _road_node_transfer_record(
    entity_id, identity, geometry, tags, old_parent, raw_entities
):
    road_way_memberships = [
        {
            'entityId': way_id,
            'entityVersion': raw_entities[way_id]['entityVersion'],
        }
        for way_id in sorted(ROAD_NODE_ADJACENT_WAYS)
        if way_id in raw_entities
        and entity_id in raw_entities[way_id].get('nodeRefs', [])
    ]
    return {
        'task': '650',
        'targetDomain': 'road-nodes',
        'entityId': entity_id,
        'entityVersion': identity['entityVersion'],
        'sourceMemberships': identity['sourceMemberships'],
        'geometry': geometry,
        'ownerProperties': {
            'entityId': entity_id,
            'entityVersion': identity['entityVersion'],
            'sourceMemberships': identity['sourceMemberships'],
            'kind': 'junction',
            'entrance': tags['entrance'],
        },
        'roadWayMemberships': road_way_memberships,
        'sourceTags': tags,
        'retiredBuildingEntityId': old_parent,
        'reason': (
            'source audit found the node on footways; the building parent '
            'was inferred and is not an OSM relationship'
        ),
    }


def _merge_raw_address_facts(
    output_properties,
    source_properties,
    raw_entity,
    entity_id,
    source_file,
    owner_kind,
    report,
    address_street_bindings,
):
    tags = raw_entity.get('tags', {}) if raw_entity else {}
    for field in ADDRESS_FACT_TAGS:
        raw_value = tags.get(field)
        source_value = source_properties.get(field)
        if source_value and not raw_value and OSM_ID_PATTERN.fullmatch(entity_id):
            _record_conflict(
                report,
                'fact',
                entity_id,
                f'reviewed {field!r} is absent from pinned PBF tags',
                {
                    'field': field,
                    'reviewedValue': source_value,
                },
            )
        elif raw_value and source_value and raw_value != source_value:
            _record_conflict(
                report,
                'fact',
                entity_id,
                f'pinned PBF and reviewed {field!r} values differ',
                {
                    'field': field,
                    'pinnedPbfValue': raw_value,
                    'reviewedValue': source_value,
                },
            )
        if raw_value:
            _merge_fact(
                output_properties,
                field,
                raw_value,
                entity_id,
                report,
                'pinned PBF address tag',
            )

    street_name = tags.get('addr:street')
    if not street_name:
        return
    _record_unmapped(report, 'pinned-pbf', entity_id, 'addr:street', street_name)
    street_entity_id = _street_entity_id_for_source(
        entity_id, address_street_bindings, report
    )
    if street_entity_id:
        _merge_fact(
            output_properties,
            'addr:streetEntityId',
            street_entity_id,
            entity_id,
            report,
            'caller-reviewed address street binding',
        )
    else:
        _record_unresolved_address_street(
            report, entity_id, street_name, source_file, owner_kind
        )


def _add_address_street_link(
    properties, entity_id, tags, address_street_bindings, report
):
    street_name = tags.get('addr:street')
    if not street_name:
        return
    _record_unmapped(report, 'pinned-pbf', entity_id, 'addr:street', street_name)
    street_entity_id = _street_entity_id_for_source(
        entity_id, address_street_bindings, report
    )
    if street_entity_id:
        properties['addr:streetEntityId'] = street_entity_id
    else:
        _record_unresolved_address_street(
            report, entity_id, street_name, 'pinned-pbf', 'address'
        )


def _report_unmapped_address_tags(tags, entity_id, report):
    mapped_tags = set(ADDRESS_FACT_TAGS) | {
        'addr:street', 'source', 'created_by',
    }
    for key in sorted(set(tags) - mapped_tags):
        _record_unmapped(report, 'pinned-pbf', entity_id, key, tags[key])


def _report_unmapped_entrance_tags(tags, entity_id, report):
    mapped_tags = set(ADDRESS_FACT_TAGS) | {
        'addr:street', 'source', 'created_by', 'entrance', 'ref', 'level',
        'door', 'nohousenumber', 'opens_onto', 'wheelchair',
    }
    for key in sorted(set(tags) - mapped_tags):
        _record_unmapped(report, 'pinned-pbf', entity_id, key, tags[key])


def _embedded_entrance_ids(labels, report):
    """Count nested legacy copies by typed ID without using their coordinates."""
    embedded_ids = set()
    copy_count = 0
    for feature_value in labels.get('features', []):
        properties = feature_value.get('properties', {})
        entrances = properties.get('entrances', [])
        if not isinstance(entrances, list):
            _record_conflict(
                report,
                'identity',
                properties.get('entityId', ''),
                'nested entrances cache is not a list',
            )
            continue
        for entrance in entrances:
            if not isinstance(entrance, dict):
                _record_conflict(
                    report,
                    'identity',
                    properties.get('entityId', ''),
                    'nested entrance cache entry is not an object',
                )
                continue
            entity_id = entrance.get('id')
            if not isinstance(entity_id, str) or not OSM_ID_PATTERN.fullmatch(
                entity_id
            ):
                _record_conflict(
                    report,
                    'identity',
                    properties.get('entityId', ''),
                    'embedded entrance copy has no typed OSM id',
                )
                continue
            embedded_ids.add(entity_id)
            copy_count += 1
    return embedded_ids, copy_count
