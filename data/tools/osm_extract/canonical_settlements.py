"""Normalize settlement owners and areas."""

from .canonical_entity_common import (
    SETTLEMENT_SOURCE_FACT_FIELDS,
    SETTLEMENT_TRANSFER_FIELDS,
    _check_geometry,
    _feature_collection,
    _feature_sort_key,
    _features_by_id,
    _identity_properties,
    _new_report,
    _record_conflict,
    _record_retired,
    _record_unmapped,
)


def normalize_settlements(points, areas, raw_entities):
    """Merge settlement points and areas using only stored area owner IDs."""
    report = _new_report()
    point_features = _features_by_id(points, 'settlements', report)
    area_features = _features_by_id(areas, 'settlement areas', report)
    output = [
        _normalize_settlement_point(
            entity_id, point_features[entity_id], raw_entities, report
        )
        for entity_id in sorted(point_features)
    ]
    point_outputs = {
        feature_value['properties']['entityId']: feature_value
        for feature_value in output
    }
    normalized_areas = [
        _normalize_settlement_area(
            entity_id,
            area_features[entity_id],
            point_features,
            raw_entities,
            report,
        )
        for entity_id in sorted(area_features)
    ]
    area_only_count = 0
    area_fact_transfers = []
    for area_feature, is_area_only, owner_facts in normalized_areas:
        output.append(area_feature)
        area_only_count += is_area_only
        if not owner_facts:
            continue
        settlement_id = area_feature['properties']['settlementEntityId']
        point_feature = point_outputs.get(settlement_id)
        if point_feature is None:
            continue
        transferred_facts = _merge_linked_settlement_facts(
            point_feature, owner_facts, area_feature, report
        )
        if transferred_facts:
            area_fact_transfers.append({
                'areaEntityId': area_feature['properties']['entityId'],
                'settlementEntityId': settlement_id,
                'properties': transferred_facts,
            })
    report['settlementPointCount'] = len(point_features)
    report['settlementAreaCount'] = len(area_features)
    report['areaOnlySettlements'] = area_only_count
    report['areaFactTransfers'] = area_fact_transfers
    report['untransferredAreaFacts'] = report.get(
        'untransferredAreaFacts', []
    )
    output.sort(key=_feature_sort_key)
    return _feature_collection(output, 2), report


def _merge_linked_settlement_facts(
    point_feature, area_facts, area_feature, report
):
    point_properties = point_feature['properties']
    transferred_facts = {}
    for key, value in area_facts.items():
        if key in point_properties:
            report.setdefault('untransferredAreaFacts', []).append({
                'areaEntityId': area_feature['properties']['entityId'],
                'settlementEntityId': point_properties['entityId'],
                'field': key,
                'value': value,
                'reason': (
                    'linked settlement point already owns this field; '
                    'values were not compared'
                ),
            })
            continue
        point_properties[key] = value
        transferred_facts[key] = value
    if transferred_facts:
        _append_source_memberships(point_feature, area_feature)
    return transferred_facts


def _append_source_memberships(owner_feature, source_feature):
    owner_properties = owner_feature['properties']
    source_memberships = owner_properties.setdefault('sourceMemberships', [])
    for membership in source_feature['properties'].get('sourceMemberships', []):
        if membership not in source_memberships:
            source_memberships.append(membership)
    source_memberships.sort(
        key=lambda membership: membership.get('sourceEntityId', '')
    )


def _normalize_settlement_point(entity_id, point, raw_entities, report):
    properties = point['properties']
    _check_geometry(
        point, entity_id, {'Point'}, report, 'settlement point geometry'
    )
    identity = _identity_properties(
        properties, raw_entities, report, 'settlement point'
    )
    source_facts = _settlement_facts(
        properties,
        raw_entities.get(entity_id),
        entity_id,
        report,
        'settlements.geojson',
    )
    return {
        'type': 'Feature',
        'geometry': point['geometry'],
        'properties': {**source_facts, **identity, 'kind': 'settlement'},
    }


def _normalize_settlement_area(
    entity_id, area, point_features, raw_entities, report
):
    _check_geometry(
        area,
        entity_id,
        {'Polygon', 'MultiPolygon'},
        report,
        'settlement area geometry',
    )
    identity = _identity_properties(
        area['properties'], raw_entities, report, 'settlement area'
    )
    area_properties, is_area_only, owner_facts = _settlement_area_properties(
        area['properties'],
        entity_id,
        point_features,
        raw_entities,
        report,
        identity,
    )
    feature_value = {
        'type': 'Feature',
        'geometry': area['geometry'],
        'properties': area_properties,
    }
    return feature_value, is_area_only, owner_facts


def _settlement_area_properties(
    properties, entity_id, point_features, raw_entities, report, identity
):
    settlement_id = properties.get('settlementEntityId')
    owner_facts = {}
    if settlement_id:
        if settlement_id not in point_features:
            _record_conflict(
                report,
                'identity',
                entity_id,
                f'declared settlement owner {settlement_id!r} is missing',
            )
        area_facts = _settlement_facts(
            properties,
            raw_entities.get(entity_id),
            entity_id,
            report,
            'settlement-areas.geojson',
        )
        owner_facts = {
            key: area_facts[key]
            for key in SETTLEMENT_TRANSFER_FIELDS
            if key in area_facts
        }
        area_properties = {
            **identity,
            'kind': 'settlement-area',
            'settlementEntityId': settlement_id,
        }
        is_area_only = False
    else:
        source_facts = _settlement_facts(
            properties,
            raw_entities.get(entity_id),
            entity_id,
            report,
            'settlement-areas.geojson',
            area_only=True,
        )
        area_properties = {
            **source_facts,
            **identity,
            'kind': 'settlement',
        }
        is_area_only = True
    return area_properties, is_area_only, owner_facts


def _settlement_facts(
    properties, raw_entity, entity_id, report, source_file, area_only=False
):
    """Keep sourced settlement facts and remove inferred rank/area caches."""
    tags = raw_entity.get('tags', {}) if raw_entity else {}
    facts = _settlement_name_place_facts(
        properties, tags, entity_id, report
    )
    facts.update(_settlement_population_fact(properties, tags, entity_id, report))
    facts.update(_settlement_source_facts(properties, tags, entity_id, report))
    source = properties.get('source')
    if source:
        facts['source'] = source
    _report_settlement_extra_fields(properties, source_file, entity_id, report)
    if area_only and not facts.get('name'):
        _record_conflict(
            report, 'fact', entity_id, 'area-only settlement has no sourced name'
        )
    return facts


def _settlement_name_place_facts(properties, tags, entity_id, report):
    facts = {}
    for key in ('name', 'name:en', 'place'):
        source_value = tags.get(key)
        legacy_value = properties.get(key)
        if source_value and legacy_value and source_value != legacy_value:
            _record_conflict(
                report,
                'fact',
                entity_id,
                f'pinned PBF and reviewed {key!r} values differ',
                {
                    'field': key,
                    'pinnedPbfValue': source_value,
                    'reviewedValue': legacy_value,
                },
            )
        value = source_value or legacy_value
        if value:
            facts[key] = value
    return facts


def _settlement_source_facts(properties, tags, entity_id, report):
    facts = {}
    for key in SETTLEMENT_SOURCE_FACT_FIELDS:
        source_value = tags.get(key)
        if key == 'admin_level' and isinstance(source_value, str):
            source_value = int(source_value) if source_value.isdigit() else None
        if source_value == '':
            source_value = None
        legacy_value = properties.get(key)
        if (
            source_value is not None
            and legacy_value not in (None, '')
            and source_value != legacy_value
        ):
            _record_conflict(
                report,
                'fact',
                entity_id,
                f'pinned PBF and reviewed {key!r} values differ',
                {
                    'field': key,
                    'pinnedPbfValue': source_value,
                    'reviewedValue': legacy_value,
                },
            )
        value = source_value if source_value is not None else legacy_value
        if value not in (None, ''):
            facts[key] = value
    return facts


def _settlement_population_fact(properties, tags, entity_id, report):
    population_tag = tags.get('population', '')
    if not isinstance(population_tag, str) or not population_tag.isdigit():
        if 'population' in properties:
            _record_conflict(
                report,
                'fact',
                entity_id,
                'reviewed population has no numeric pinned PBF tag',
                {
                    'field': 'population',
                    'pinnedPbfValue': population_tag,
                    'reviewedValue': properties['population'],
                },
            )
        return {}
    population = int(population_tag)
    if 'population' in properties and properties['population'] != population:
        _record_conflict(
            report,
            'fact',
            entity_id,
            'pinned PBF and reviewed population values differ',
            {
                'field': 'population',
                'pinnedPbfValue': population,
                'reviewedValue': properties['population'],
            },
        )
    return {'population': population}


def _report_settlement_extra_fields(properties, source_file, entity_id, report):
    for key, value in properties.items():
        if key in (
            'entityId', 'entityVersion', 'entityPart', 'kind',
            'settlementEntityId', 'sourceMemberships',
        ):
            continue
        if key in ('municipality', 'rank'):
            _record_retired(report, source_file, key)
        elif (
            key in ('name', 'name:en', 'place', 'population', 'source')
            or key in SETTLEMENT_SOURCE_FACT_FIELDS
        ):
            continue
        else:
            _record_unmapped(report, source_file, entity_id, key, value)
