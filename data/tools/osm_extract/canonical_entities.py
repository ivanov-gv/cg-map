"""Normalize reviewed building, settlement, and place owners."""

import argparse
import hashlib
import json
import re
import sys
from collections import Counter
from pathlib import Path

import osmium

from .geometry import area_geometry, area_source, rounded_geometry

OSM_ID_PATTERN = re.compile(r'^(node|way|relation)/([1-9][0-9]*)$')
OSM_ROLE_FIELDS = (
    'amenity', 'shop', 'tourism', 'historic', 'craft', 'office', 'leisure',
    'healthcare', 'man_made',
)
ADDRESS_FACT_TAGS = (
    'addr:housenumber', 'addr:city', 'addr:postcode', 'addr:flats',
    'addr:floor',
)
PLACE_FACT_TAGS = (
    'name', 'name:en', 'name:sr-Latn', *ADDRESS_FACT_TAGS, 'phone',
    'website', 'email', 'opening_hours', 'wheelchair', 'level', 'cuisine',
    'wikidata', 'wikipedia',
)
PLACE_FACT_FIELDS = frozenset(PLACE_FACT_TAGS)
SETTLEMENT_SOURCE_FACT_FIELDS = ('capital', 'admin_level', 'wikidata')
SETTLEMENT_TRANSFER_FIELDS = (
    'name', 'name:en', 'place', 'population',
    *SETTLEMENT_SOURCE_FACT_FIELDS,
)
BUILDING_FACT_FIELDS = frozenset({
    'building', 'building:levels', 'building:material', 'start_date',
    'roof:levels', 'name', 'name:en', 'name:sr-Latn',
    'addr:housenumber', 'addr:city', 'addr:postcode', 'addr:flats',
    'addr:floor', 'nohousenumber', 'labelPoint', 'labelBearing',
    'iconPoint', 'phone', 'website', 'email', 'opening_hours',
    'wheelchair', 'cuisine', 'wikidata', 'wikipedia', 'visibilityOverride',
    'level', 'entrance', 'ref', 'door', 'opens_onto',
}) | frozenset(OSM_ROLE_FIELDS)
ENTRANCE_FACT_FIELDS = frozenset({
    'addr:housenumber', 'addr:city', 'addr:postcode', 'addr:flats',
    'addr:floor', 'level', 'entrance', 'ref', 'buildingEntityId', 'door',
    'nohousenumber', 'opens_onto', 'wheelchair',
})
CONTACT_TAGS = {
    'contact:phone': 'phone',
    'contact:website': 'website',
    'contact:email': 'email',
}
CONTACT_TAGS_BY_OUTPUT_FIELD = {
    output_field: contact_field
    for contact_field, output_field in CONTACT_TAGS.items()
}
STRUCTURAL_TAGS_BY_OWNER = {
    'buildings.geojson': frozenset({'building', 'building:part'}),
    'green-areas.geojson': frozenset({
        'boundary', 'landuse', 'leisure', 'natural', 'protected_area',
    }),
    'surface.geojson': frozenset({'landuse', 'natural', 'water', 'waterway'}),
    'relief.geojson': frozenset({'natural'}),
}
LEGACY_CACHE_FIELDS = frozenset({
    'osm_id', 'id', 'category', 'visibilityLevel', 'standalone',
    'footprintIndex', 'address_sources', 'entrances', 'rank',
    'municipality', 'addr:streetEntityIds',
})
GROUP_FILES = {
    'buildings': (
        'buildings.geojson', 'building-labels.geojson',
        'building-entrances.geojson',
    ),
    'settlements': ('settlements.geojson', 'settlement-areas.geojson'),
    'places': ('places.geojson',),
}
PLACE_OWNER_FILES = {
    'buildings.geojson': ('buildings.geojson',),
    'green-areas.geojson': ('land.geojson', 'protected-areas.geojson'),
    'surface.geojson': ('water.geojson',),
    'relief.geojson': ('summits.geojson',),
}
DEFAULT_SOURCES_DIRECTORY = Path(__file__).resolve().parents[2] / 'sources'
ROAD_NODE_ENTITY_ID = 'node/10963657727'
ROAD_NODE_ENTRANCE_PARENTS = {
    ROAD_NODE_ENTITY_ID: 'way/211159790',
}
ROAD_NODE_ADJACENT_WAYS = {
    'way/1180463529': {
        'entityVersion': 3,
        'requiredTags': {'tunnel': 'building_passage'},
    },
    'way/1180463531': {
        'entityVersion': 2,
        'requiredTags': {},
    },
}
BUILDING_GREEN_OWNER_TARGETS = frozenset({
    'buildings.geojson', 'green-areas.geojson',
})
BUILDING_GREEN_LEISURE_VALUES = frozenset({
    'playground', 'pitch', 'sports_centre', 'stadium',
})


class EntityNormalizationError(ValueError):
    """A refused candidate stage with its source conflict report."""

    def __init__(self, message, report=None):
        super().__init__(message)
        self.report = report or {'conflicts': []}


def collect_reviewed_pbf_inventory(pbf_path, inventory, geometry_ids=()):
    """Read exact reviewed OSM IDs and optionally their original geometry."""
    requested_ids = set().union(*inventory.values()) if inventory else set()
    geometry_ids = set(geometry_ids)
    entities = {}
    processor = osmium.FileProcessor(str(Path(pbf_path)))
    processor = processor.with_locations().with_areas()

    for source in processor:
        if source.is_node():
            entity_id = f'node/{source.id}'
            if entity_id not in requested_ids:
                continue
            geometry = None
            if entity_id in geometry_ids and source.location.valid():
                geometry = {
                    'type': 'Point',
                    'coordinates': [source.location.lon, source.location.lat],
                }
            _store_raw_entity(entities, entity_id, source, geometry)
        elif source.is_way():
            entity_id = f'way/{source.id}'
            if entity_id in requested_ids:
                _store_raw_entity(entities, entity_id, source)
        elif source.is_relation():
            entity_id = f'relation/{source.id}'
            if entity_id in requested_ids:
                _store_raw_entity(entities, entity_id, source)
        elif source.is_area():
            source_kind, source_id = area_source(source)
            entity_id = f'{source_kind}/{source_id}'
            if entity_id not in requested_ids:
                continue
            geometry = None
            geometry_error = None
            if entity_id in geometry_ids:
                try:
                    geometry = area_geometry(source)
                except RuntimeError as error:
                    geometry_error = str(error)
            _store_raw_area(
                entities, entity_id, source, geometry, geometry_error
            )

    return entities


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


def normalize_reviewed_entities(
    sources, raw_entities, address_street_bindings=None
):
    """Build three owner documents from fixed reviewed-source inventories."""
    preflight_report = _new_report()
    address_source_associations = _building_address_associations(
        sources['buildings.geojson'],
        sources['building-labels.geojson'],
        raw_entities,
        preflight_report,
    )
    existing_owner_ids = _source_owner_ids(sources)
    _validate_address_street_bindings(
        address_street_bindings, raw_entities, preflight_report
    )
    place_owners = _legacy_place_owners(sources, preflight_report)
    owner_resolutions, excluded_green_ids = _resolve_building_green_owners(
        place_owners, raw_entities, preflight_report
    )
    additional_place_features = _new_address_source_place_features(
        address_source_associations,
        existing_owner_ids,
        raw_entities,
    )
    places_source = {
        **sources['places.geojson'],
        'features': [
            *sources['places.geojson'].get('features', []),
            *additional_place_features,
        ],
    }
    places, transfers, places_report = normalize_places(
        places_source,
        raw_entities,
        place_owners,
        owner_resolutions,
        address_street_bindings,
    )
    buildings, buildings_report = normalize_buildings(
        sources['buildings.geojson'],
        sources['building-labels.geojson'],
        sources['building-entrances.geojson'],
        raw_entities,
        transfers.get('buildings.geojson'),
        address_source_associations=address_source_associations,
        existing_owner_ids=existing_owner_ids,
        address_street_bindings=address_street_bindings,
    )
    settlements, settlements_report = normalize_settlements(
        sources['settlements.geojson'],
        sources['settlement-areas.geojson'],
        raw_entities,
    )
    candidates = {
        'buildings.geojson': buildings,
        'settlements.geojson': settlements,
        'places.geojson': places,
    }
    report = _build_normalization_report(
        sources,
        buildings_report,
        settlements_report,
        places_report,
        preflight_report,
        excluded_green_ids,
    )
    report['iconPointsFromReviewedPoints'] = (
        places_report['iconPointsFromReviewedPoints']
    )
    report['ownersWithRolesButNoReviewedPoint'] = (
        _owners_with_roles_but_no_reviewed_point(
            candidates,
            sources['places.geojson'],
            place_owners,
            raw_entities,
            excluded_green_ids,
        )
    )
    report['sourceCorrections'] = _entity_source_correction_lineage(
        raw_entities
    )
    return candidates, report


def _owners_with_roles_but_no_reviewed_point(
    candidates,
    reviewed_places,
    owner_sources,
    raw_entities,
    excluded_green_ids,
):
    """Count distinct role owners lacking a same-ID reviewed place Point."""
    reviewed_point_ids = {
        feature_value.get('properties', {}).get('entityId')
        for feature_value in reviewed_places.get('features', [])
        if (
            isinstance(feature_value.get('geometry'), dict)
            and feature_value['geometry'].get('type') == 'Point'
        )
    }
    owner_count = 0
    indexed_owner_ids = set()
    for target, owners in owner_sources.items():
        for entity_id, owner in owners.items():
            is_resolved_green_copy = (
                target == 'green-areas.geojson'
                and entity_id in excluded_green_ids
            )
            if is_resolved_green_copy or entity_id in indexed_owner_ids:
                continue
            indexed_owner_ids.add(entity_id)
            raw_entity = raw_entities.get(entity_id, {})
            raw_tags = raw_entity.get('tags', {})
            owner_properties = owner.get('properties', {})
            has_role = any(
                raw_tags.get(field_name) or owner_properties.get(field_name)
                for field_name in OSM_ROLE_FIELDS
            )
            has_reviewed_point = entity_id in reviewed_point_ids
            if has_role and not has_reviewed_point:
                owner_count += 1

    for filename in ('buildings.geojson', 'places.geojson'):
        for feature_value in candidates[filename].get('features', []):
            properties = feature_value.get('properties', {})
            entity_id = properties.get('entityId')
            if entity_id in indexed_owner_ids:
                continue
            has_role = any(
                properties.get(field_name) for field_name in OSM_ROLE_FIELDS
            )
            has_reviewed_point = entity_id in reviewed_point_ids
            if has_role and not has_reviewed_point:
                owner_count += 1
    return owner_count


def _entity_source_correction_lineage(raw_entities):
    """Return applied raw-tag corrections with entity ID and source version."""
    corrections = []
    for entity_id, raw_entity in sorted(raw_entities.items()):
        for correction in raw_entity.get('sourceCorrections', []):
            corrections.append({
                'entityId': entity_id,
                'entityVersion': raw_entity.get('entityVersion'),
                **correction,
            })
    return corrections


def _build_normalization_report(
    sources,
    buildings_report,
    settlements_report,
    places_report,
    preflight_report,
    excluded_green_ids,
):
    report = _new_report()
    report['sourceCounts'] = {
        filename: len(document.get('features', []))
        for filename, document in sorted(sources.items())
    }
    report['retiredFieldCounts'] = _retired_field_counts(sources)
    road_parent_retirements = len(buildings_report['roadNodeFactTransfers'])
    if road_parent_retirements:
        entrance_counts = report['retiredFieldCounts'].setdefault(
            'building-entrances.geojson', {}
        )
        entrance_counts['buildingEntityId'] = road_parent_retirements
    report['unmappedSourceFacts'] = _combine_unmapped_facts(
        buildings_report, settlements_report, places_report
    )
    report['deduplicatedSourceFacts'] = (
        buildings_report['deduplicatedSourceFacts']
    )
    report['retiredAddressAggregates'] = (
        buildings_report['retiredAddressAggregates']
    )
    if report['retiredAddressAggregates']:
        label_counts = report['retiredFieldCounts'].setdefault(
            'building-labels.geojson', {}
        )
        label_counts['addr:housenumber'] = len(
            report['retiredAddressAggregates']
        )
    report['addressBuildingAssociationAnnotations'] = (
        buildings_report['addressBuildingAssociationAnnotations']
    )
    report['unresolvedAddressStreetNames'] = (
        buildings_report['unresolvedAddressStreetNames']
        + places_report['unresolvedAddressStreetNames']
    )
    report['adoptionBlockers'] = [
        {
            'code': 'unresolved_address_street',
            **unresolved_street,
        }
        for unresolved_street in report['unresolvedAddressStreetNames']
    ]
    report['addressStreetBindingAnnotations'] = (
        buildings_report['addressStreetBindingAnnotations']
        + places_report['addressStreetBindingAnnotations']
    )
    report['settlementAreaFactTransfers'] = (
        settlements_report['areaFactTransfers']
    )
    report['untransferredAreaFacts'] = (
        settlements_report['untransferredAreaFacts']
    )
    report['resolvedOwnerCollisions'] = (
        preflight_report['resolvedOwnerCollisions']
        + places_report['resolvedOwnerCollisions']
    )
    report['excludedGreenOwnerIds'] = excluded_green_ids
    report['excludedBuildingOwnerIds'] = buildings_report['excludedOwnerIds']
    report['legacyPlacementProvenance'] = (
        buildings_report['legacyPlacementProvenance']
    )
    report['ownerFactTransfers'] = places_report['ownerFactTransfers']
    report['ownerFactTransferCount'] = len(report['ownerFactTransfers'])
    report['roadNodeFactTransfers'] = buildings_report['roadNodeFactTransfers']
    report['summary'] = _normalization_summary(
        buildings_report,
        settlements_report,
        places_report,
        len(report['resolvedOwnerCollisions']),
    )
    report['conflicts'] = (
        preflight_report['conflicts']
        + buildings_report['conflicts']
        + settlements_report['conflicts']
        + places_report['conflicts']
    )
    return report


def _normalization_summary(
    buildings_report, settlements_report, places_report, owner_resolution_count
):
    return {
        'buildings': {
            'owners': buildings_report['buildingCount'],
            'addressPoints': buildings_report['addressPointCount'],
            'retiredAddressAggregates': len(
                buildings_report['retiredAddressAggregates']
            ),
            'unresolvedAddressStreetNames': (
                len(buildings_report['unresolvedAddressStreetNames'])
                + len(places_report['unresolvedAddressStreetNames'])
            ),
            'labels': buildings_report['labelPlacementCount'],
            'entrances': buildings_report['entranceCount'],
            'reviewedEntranceAssociations': (
                buildings_report['reviewedEntranceAssociationCount']
            ),
            'embeddedEntranceCopiesCollapsed': (
                buildings_report['entranceCopiesCollapsed']
            ),
            'roadNodeFactTransfers': len(
                buildings_report['roadNodeFactTransfers']
            ),
        },
        'settlements': {
            'points': settlements_report['settlementPointCount'],
            'areas': settlements_report['settlementAreaCount'],
            'areaOnly': settlements_report['areaOnlySettlements'],
            'areaFactTransfers': len(
                settlements_report['areaFactTransfers']
            ),
        },
        'places': {
            'reviewed': places_report['placeCount'],
            'independent': places_report['independentPlaceCount'],
            'sameObjectOwners': places_report['hostOwnedPlaces'],
            'resolvedOwnerCollisions': owner_resolution_count,
        },
    }


def write_entity_candidates(candidates, report, output_directory):
    """Write new candidates only when the complete stage has no conflicts."""
    if report.get('conflicts'):
        raise EntityNormalizationError(
            'candidate stage refused because source conflicts remain', report
        )
    destination = Path(output_directory)
    if not _is_under_tmp(destination):
        raise EntityNormalizationError(
            'candidate output must be under /tmp', report
        )
    if destination.exists() and any(destination.iterdir()):
        raise EntityNormalizationError(
            f'candidate output is not empty: {destination}', report
        )
    destination.mkdir(parents=True, exist_ok=True)
    for filename, document in candidates.items():
        output_path = destination / filename
        output_path.write_text(
            json.dumps(
                document,
                ensure_ascii=False,
                separators=(',', ':'),
            ) + '\n',
            encoding='utf-8',
        )
    report_path = destination / 'entity-normalization-report.json'
    report_path.write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + '\n',
        encoding='utf-8',
    )
    return {
        'documents': sorted(
            str(destination / filename) for filename in candidates
        ),
        'report': str(report_path),
    }


def _store_raw_entity(entities, entity_id, source, geometry=None, error=None):
    """Merge the raw object and optional assembled geometry by typed ID."""
    tags = {tag.k: tag.v for tag in source.tags}
    record = entities.get(entity_id)
    if record is None:
        record = {
            'entityId': entity_id,
            'entityVersion': source.version,
            'tags': tags,
            '_sourceRecordSeen': True,
        }
        entities[entity_id] = record
    else:
        if record['entityVersion'] != source.version:
            record['inventoryConflict'] = (
                'PBF source and assembled area versions differ'
            )
        if record.get('_sourceRecordSeen') and record['tags'] != tags:
            record['inventoryConflict'] = (
                'duplicate PBF source records disagree on raw tags'
            )
        record['tags'] = tags
        record['_sourceRecordSeen'] = True
    if entity_id in ROAD_NODE_ADJACENT_WAYS and source.is_way():
        record['nodeRefs'] = [
            f'node/{node.ref}' for node in source.nodes
        ]
    if geometry is not None:
        if 'geometry' in record and record['geometry'] != geometry:
            record['geometryError'] = 'duplicate PBF area geometries disagree'
        else:
            record['geometry'] = geometry
    if error:
        record['geometryError'] = error


def _store_raw_area(entities, entity_id, area, geometry=None, error=None):
    """Attach assembled geometry without replacing source-object tags."""
    tags = {tag.k: tag.v for tag in area.tags}
    record = entities.get(entity_id)
    if record is None:
        record = {
            'entityId': entity_id,
            'entityVersion': area.version,
            'tags': tags,
            '_sourceRecordSeen': False,
        }
        entities[entity_id] = record
    elif record['entityVersion'] != area.version:
        record['inventoryConflict'] = (
            'PBF source and assembled area versions differ'
        )
    if geometry is not None:
        if 'geometry' in record and record['geometry'] != geometry:
            record['geometryError'] = 'duplicate PBF area geometries disagree'
        else:
            record['geometry'] = geometry
    if error:
        record['geometryError'] = error


def _new_report():
    return {
        'conflicts': [],
        'unmappedSourceFacts': [],
        'deduplicatedSourceFacts': [],
        'retiredAddressAggregates': [],
        'addressBuildingAssociationAnnotations': [],
        'unresolvedAddressStreetNames': [],
        'addressStreetBindingAnnotations': [],
        'retiredFieldCounts': {},
        'roadNodeFactTransfers': [],
        'resolvedOwnerCollisions': [],
    }


def _features_by_id(document, source_name, report):
    """Index features by exact entityId and record duplicate source IDs."""
    if not isinstance(document, dict) or not isinstance(
        document.get('features'), list
    ):
        raise ValueError(f'{source_name} input is not a feature collection')
    features = {}
    for feature_value in document['features']:
        properties = feature_value.get('properties')
        if not isinstance(properties, dict):
            _record_conflict(
                report,
                'identity',
                '',
                f'{source_name} feature has no properties',
            )
            continue
        entity_id = properties.get('entityId')
        if not isinstance(entity_id, str) or not entity_id:
            _record_conflict(
                report,
                'identity',
                '',
                f'{source_name} feature has no entityId',
            )
            continue
        if entity_id in features:
            _record_conflict(
                report,
                'identity',
                entity_id,
                f'{source_name} contains duplicate entityId values',
            )
            continue
        features[entity_id] = feature_value
    return features


def _identity_properties(properties, raw_entities, report, source_name):
    """Keep a source identity and attach honest upstream lineage."""
    entity_id = properties.get('entityId')
    version = properties.get('entityVersion')
    identity = {'entityId': entity_id, 'entityVersion': version}
    if 'entityPart' in properties:
        identity['entityPart'] = properties['entityPart']
    if not isinstance(entity_id, str):
        _record_conflict(report, 'identity', '', f'{source_name} has no entityId')
        identity['sourceMemberships'] = []
        return identity
    if OSM_ID_PATTERN.fullmatch(entity_id):
        _add_osm_identity(identity, raw_entities, entity_id, report, source_name)
    else:
        _add_non_osm_identity(identity, properties, entity_id, report, source_name)
    return identity


def _add_osm_identity(identity, raw_entities, entity_id, report, source_name):
    raw_entity = raw_entities.get(entity_id)
    version = identity['entityVersion']
    if raw_entity is None:
        _record_conflict(
            report,
            'identity',
            entity_id,
            f'{source_name} identity is absent from the pinned PBF',
        )
    elif version != raw_entity.get('entityVersion'):
        _record_conflict(
            report,
            'identity',
            entity_id,
            f'{source_name} and pinned PBF versions differ',
            {
                'reviewedVersion': version,
                'pbfVersion': raw_entity.get('entityVersion'),
            },
        )
    if not isinstance(version, int) or version < 1:
        _record_conflict(
            report,
            'identity',
            entity_id,
            f'{source_name} has an invalid OSM version',
        )
        if raw_entity is not None:
            version = raw_entity['entityVersion']
            identity['entityVersion'] = version
    identity['sourceMemberships'] = [{
        'sourceEntityId': entity_id,
        'sourceEntityVersion': version,
    }]


def _add_non_osm_identity(identity, properties, entity_id, report, source_name):
    memberships = properties.get('sourceMemberships', [])
    if not isinstance(memberships, list):
        _record_conflict(
            report,
            'identity',
            entity_id,
            f'{source_name} has invalid sourceMemberships',
        )
        memberships = []
    identity['sourceMemberships'] = list(memberships)
    version = identity['entityVersion']
    if not isinstance(version, str) or not version.startswith('sha256:'):
        _record_conflict(
            report,
            'identity',
            entity_id,
            f'{source_name} non-OSM identity has no content version',
        )


def _copy_allowed_properties(
    source_properties, allowed_fields, source_file, entity_id, report
):
    """Copy reviewed fields and report values outside the target vocabulary."""
    output = {}
    for key, value in source_properties.items():
        if key in allowed_fields:
            output[key] = value
        elif key in (
            'entityId', 'entityVersion', 'entityPart', 'kind',
            'sourceMemberships',
        ):
            continue
        elif key in ('addr:street', 'building_number'):
            _record_unmapped(report, source_file, entity_id, key, value)
        elif key in LEGACY_CACHE_FIELDS or key in {
            'addr:streetEntityId', 'entrances', 'buildingEntityId',
        }:
            _record_retired(report, source_file, key)
        else:
            _record_unmapped(report, source_file, entity_id, key, value)
    return output


def _check_geometry(feature_value, entity_id, allowed_types, report, source_name):
    """Check geometry presence and source type without validating topology."""
    geometry = feature_value.get('geometry')
    if not isinstance(geometry, dict):
        _record_conflict(
            report, 'geometry', entity_id, f'{source_name} is missing geometry'
        )
        return
    geometry_type = geometry.get('type')
    if geometry_type not in allowed_types:
        allowed = ', '.join(sorted(allowed_types))
        _record_conflict(
            report,
            'geometry',
            entity_id,
            f'{source_name} type {geometry_type!r} is not one of {allowed}',
        )
        return
    coordinates = geometry.get('coordinates')
    if not isinstance(coordinates, (list, tuple)) or not coordinates:
        _record_conflict(
            report,
            'geometry',
            entity_id,
            f'{source_name} has no coordinates',
        )


def _merge_fact(properties, key, value, entity_id, report, source_name):
    """Merge a fact only when its existing owner does not disagree."""
    if value in (None, ''):
        return
    existing_value = properties.get(key)
    if existing_value is not None and existing_value != value:
        _record_conflict(
            report,
            'fact',
            entity_id,
            f'{source_name} disagrees with existing {key!r}',
            {
                'field': key,
                'existingValue': existing_value,
                'incomingValue': value,
                'incomingSource': source_name,
            },
        )
        return
    properties[key] = value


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


def _street_entity_id_for_source(entity_id, bindings, report):
    if not isinstance(bindings, dict):
        return None
    street_entity_id = bindings.get(entity_id)
    if street_entity_id is None:
        return None
    if not isinstance(street_entity_id, str) or not OSM_ID_PATTERN.fullmatch(
        street_entity_id
    ):
        _record_conflict(
            report,
            'identity',
            entity_id,
            'caller-reviewed street binding has an invalid street entity ID',
            {'streetEntityId': street_entity_id},
        )
        return None
    annotation = {
        'entityId': entity_id,
        'streetEntityId': street_entity_id,
        'evidence': 'caller-reviewed keyed ID mapping; no street-text join',
    }
    if annotation not in report['addressStreetBindingAnnotations']:
        report['addressStreetBindingAnnotations'].append(annotation)
    return street_entity_id


def _record_unresolved_address_street(
    report, entity_id, street_name, source_file, owner_kind
):
    unresolved = {
        'entityId': entity_id,
        'streetName': street_name,
        'sourceFile': source_file,
        'ownerKind': owner_kind,
        'reason': 'no caller-reviewed addr:streetEntityId binding',
    }
    if unresolved not in report['unresolvedAddressStreetNames']:
        report['unresolvedAddressStreetNames'].append(unresolved)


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


def _record_conflict(report, category, entity_id, message, details=None):
    """Append one actionable source conflict."""
    conflict = {
        'category': category,
        'entityId': entity_id,
        'message': message,
    }
    if details:
        conflict.update(details)
    report['conflicts'].append(conflict)


def _record_retired(report, source_file, field_name):
    """Count one intentionally retired legacy cache or derived alias."""
    counts = report['retiredFieldCounts'].setdefault(source_file, {})
    counts[field_name] = counts.get(field_name, 0) + 1


def _record_unmapped(report, source_file, entity_id, field_name, value):
    """Preserve unsupported genuine facts in the report, not a property bag."""
    report['unmappedSourceFacts'].append({
        'sourceFile': source_file,
        'entityId': entity_id,
        'field': field_name,
        'value': value,
    })


def _retired_field_counts(sources):
    """Summarize source fields whose old representation will be retired."""
    counts = {}
    for filename, document in sources.items():
        field_counts = Counter(
            key
            for feature_value in document.get('features', [])
            for key in feature_value.get('properties', {})
            if (
                key in LEGACY_CACHE_FIELDS
                or key == 'addr:streetEntityId'
                or key == 'buildingEntityId'
                and filename != 'building-entrances.geojson'
                or key == 'addr:street'
                or key == 'source' and filename == 'places.geojson'
            )
        )
        if field_counts:
            counts[filename] = dict(sorted(field_counts.items()))
    return counts


def _combine_unmapped_facts(*reports):
    """Combine unmapped facts without discarding source values."""
    return [
        fact
        for report in reports
        for fact in report['unmappedSourceFacts']
    ]


def _feature_collection(features, schema_version):
    return {
        'type': 'FeatureCollection',
        'entitySchemaVersion': schema_version,
        'features': features,
    }


def _feature_sort_key(feature_value):
    properties = feature_value['properties']
    return (
        properties.get('entityId', ''),
        properties.get('entityPart', -1),
        properties.get('kind', ''),
    )


def _is_under_tmp(path):
    try:
        Path(path).resolve().relative_to(Path('/tmp').resolve())
    except ValueError:
        return False
    return True


def _read_sources(sources_directory):
    filenames = {
        filename for group in GROUP_FILES.values() for filename in group
    } | {
        filename
        for files in PLACE_OWNER_FILES.values()
        for filename in files
    }
    sources = {}
    for filename in filenames:
        source_path = Path(sources_directory) / filename
        if source_path.is_file():
            sources[filename] = json.loads(
                source_path.read_text(encoding='utf-8')
            )
    return sources


def _pbf_inventory(sources):
    inventory = {}
    for group, filenames in GROUP_FILES.items():
        inventory[group] = {
            feature_value.get('properties', {}).get('entityId')
            for filename in filenames
            for feature_value in sources[filename].get('features', [])
            if isinstance(
                feature_value.get('properties', {}).get('entityId'), str
            )
            and OSM_ID_PATTERN.fullmatch(
                feature_value['properties']['entityId']
            )
        }
    inventory['buildingAddressSources'] = building_address_source_ids(
        sources['buildings.geojson'], sources['building-labels.geojson']
    )
    return inventory


def collect_reviewed_entity_pbf_inventory(pbf_path, sources):
    """Collect reviewed entity records and report shared inventory conflicts."""
    required_files = {
        filename
        for filenames in GROUP_FILES.values()
        for filename in filenames
    }
    missing_files = sorted(required_files - set(sources))
    if missing_files:
        raise ValueError(
            'missing reviewed source files: ' + ', '.join(missing_files)
        )

    inventory = _pbf_inventory(sources)
    geometry_ids = set()
    for filename in (
        'places.geojson', 'buildings.geojson', 'building-entrances.geojson',
    ):
        for feature_value in sources[filename].get('features', []):
            entity_id = feature_value.get('properties', {}).get('entityId')
            if isinstance(entity_id, str):
                geometry_ids.add(entity_id)
    geometry_ids.update(inventory['buildingAddressSources'])

    road_audit_ids = set(ROAD_NODE_ADJACENT_WAYS)
    acquisition_inventory = {
        **inventory,
        'roadNodeAudit': road_audit_ids,
    }
    raw_entities = collect_reviewed_pbf_inventory(
        pbf_path, acquisition_inventory, geometry_ids=geometry_ids
    )
    inventory_report = {
        'conflicts': [],
        'pbfInventory': _inventory_report(inventory, raw_entities),
        'roadNodeAudit': [],
    }
    _record_inventory_conflicts(
        inventory_report, inventory, raw_entities, road_audit_ids
    )
    return raw_entities, inventory_report


def _inventory_report(inventory, raw_entities):
    expected_ids = set().union(*inventory.values()) if inventory else set()
    acquired_ids = expected_ids & set(raw_entities)
    missing_ids = sorted(expected_ids - set(raw_entities))
    group_counts = {
        group: {
            'reviewedOsmIds': len(entity_ids),
            'acquiredOsmIds': len(entity_ids & set(raw_entities)),
        }
        for group, entity_ids in sorted(inventory.items())
    }
    return {
        'reviewedOsmIds': len(expected_ids),
        'acquiredOsmIds': len(acquired_ids),
        'missingIds': missing_ids,
        'groups': group_counts,
    }


def merge_reviewed_pbf_inventory_report(report, inventory_report):
    """Add shared PBF inventory and audit findings to an entity report."""
    report['pbfInventory'] = inventory_report['pbfInventory']
    report['roadNodeAudit'] = inventory_report['roadNodeAudit']
    report['conflicts'].extend(inventory_report['conflicts'])


def _pbf_file_metadata(pbf_path):
    """Hash the pinned PBF and read its OSM replication header."""
    digest = hashlib.sha256()
    byte_count = 0
    with Path(pbf_path).open('rb') as source_file:
        for block in iter(lambda: source_file.read(1024 * 1024), b''):
            digest.update(block)
            byte_count += len(block)
    reader = osmium.io.Reader(str(Path(pbf_path)))
    try:
        header = reader.header()
        replication_timestamp = header.get('osmosis_replication_timestamp')
        replication_sequence = header.get(
            'osmosis_replication_sequence_number'
        )
        replication_base_url = header.get('osmosis_replication_base_url')
        has_multiple_object_versions = header.has_multiple_object_versions
    finally:
        reader.close()
    return {
        'path': str(Path(pbf_path)),
        'bytes': byte_count,
        'sha256': digest.hexdigest(),
        'replicationTimestamp': replication_timestamp,
        'replicationSequence': replication_sequence,
        'replicationBaseUrl': replication_base_url,
        'hasMultipleObjectVersions': has_multiple_object_versions,
    }


def _read_provenance(provenance_path):
    provenance = json.loads(Path(provenance_path).read_text(encoding='utf-8'))
    osm_inputs = [
        (section, section.get('inputs', {}).get('osm'))
        for section in provenance.values()
        if isinstance(section, dict)
        and isinstance(section.get('inputs'), dict)
        and isinstance(section['inputs'].get('osm'), dict)
    ]
    if not osm_inputs:
        raise ValueError('reviewed provenance has no pinned OSM PBF record')
    hashes = {osm_input.get('sha256') for _, osm_input in osm_inputs}
    snapshots = {section.get('osmSnapshot') for section, _ in osm_inputs}
    if len(hashes) != 1 or len(snapshots) != 1:
        raise ValueError('reviewed provenance has inconsistent PBF metadata')
    section, osm_input = osm_inputs[0]
    return {
        'expectedSha256': osm_input.get('sha256'),
        'snapshot': section.get('osmSnapshot'),
        'fileName': osm_input.get('fileName'),
    }


def _write_conflict_report(report, report_path):
    destination = Path(report_path)
    if not _is_under_tmp(destination) or destination.exists():
        raise EntityNormalizationError(
            f'report destination is not a new /tmp path: {destination}', report
        )
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + '\n',
        encoding='utf-8',
    )
    return str(destination)


def _run_inventory(args):
    sources, raw_entities, inventory_report = _load_inventory_sources(args)
    candidates, report = normalize_reviewed_entities(sources, raw_entities)
    _attach_pbf_provenance(report, args)
    merge_reviewed_pbf_inventory_report(report, inventory_report)
    report['candidateOutputDirectory'] = str(Path(args.output))
    if report['conflicts']:
        report_path = Path(args.output).with_name(
            Path(args.output).name + '-report.json'
        )
        report['reportPath'] = str(report_path)
        return None, report, _write_conflict_report(report, report_path)

    report['candidateOutputPaths'] = {
        'documents': sorted(
            str(Path(args.output) / filename) for filename in candidates
        ),
        'report': str(Path(args.output) / 'entity-normalization-report.json'),
    }
    paths = write_entity_candidates(candidates, report, args.output)
    return paths, report, paths['report']


def _load_inventory_sources(args):
    """Load reviewed IDs and collect only their exact pinned-PBF records."""
    sources = _read_sources(args.sources)
    raw_entities, inventory_report = collect_reviewed_entity_pbf_inventory(
        args.pbf, sources
    )
    return sources, raw_entities, inventory_report


def _attach_pbf_provenance(report, args):
    """Record and verify the pinned snapshot digest and filename."""
    pbf_metadata = _pbf_file_metadata(args.pbf)
    expected_provenance = _read_provenance(args.provenance)
    report['pinnedPbf'] = {
        **pbf_metadata,
        'expectedSha256': expected_provenance.get('expectedSha256'),
        'expectedSnapshot': expected_provenance.get('snapshot'),
        'snapshot': expected_provenance.get('snapshot'),
        'fileName': expected_provenance.get('fileName'),
    }
    expected_sha = expected_provenance.get('expectedSha256')
    if expected_sha and pbf_metadata['sha256'] != expected_sha:
        _record_conflict(
            report,
            'provenance',
            '',
            'pinned PBF SHA-256 does not match reviewed provenance',
        )
    expected_file_name = expected_provenance.get('fileName')
    if expected_file_name and Path(args.pbf).name != expected_file_name:
        _record_conflict(
            report,
            'provenance',
            '',
            'pinned PBF filename does not match reviewed provenance',
        )
    expected_snapshot = expected_provenance.get('snapshot')
    if (
        expected_snapshot
        and pbf_metadata['replicationTimestamp'] != expected_snapshot
    ):
        _record_conflict(
            report,
            'provenance',
            '',
            'pinned PBF replication timestamp does not match provenance',
        )


def _record_inventory_conflicts(
    report, inventory, raw_entities, road_audit_ids
):
    """Record missing reviewed identities and inconsistent PBF source records."""
    inventory_report = report['pbfInventory']
    for entity_id in inventory_report['missingIds']:
        _record_conflict(
            report,
            'identity',
            entity_id,
            'reviewed OSM identity is absent from the pinned PBF',
        )
    _record_road_audit_conflicts(report, raw_entities, road_audit_ids)
    for entity_id, raw_entity in raw_entities.items():
        if raw_entity.get('inventoryConflict'):
            _record_conflict(
                report,
                'identity',
                entity_id,
                raw_entity['inventoryConflict'],
            )


def _record_road_audit_conflicts(report, raw_entities, road_audit_ids):
    node_id = ROAD_NODE_ENTITY_ID
    report['roadNodeAudit'] = []
    for way_id in sorted(road_audit_ids):
        expected = ROAD_NODE_ADJACENT_WAYS[way_id]
        raw_entity = raw_entities.get(way_id)
        record = {
            'entityId': way_id,
            'expectedVersion': expected['entityVersion'],
            'acquiredVersion': (
                raw_entity.get('entityVersion') if raw_entity else None
            ),
            'nodeId': node_id,
            'containsNode': (
                node_id in raw_entity.get('nodeRefs', [])
                if raw_entity else False
            ),
            'expectedTags': expected['requiredTags'],
            'sourceTags': raw_entity.get('tags', {}) if raw_entity else {},
        }
        report['roadNodeAudit'].append(record)
        if raw_entity is None:
            _record_conflict(
                report,
                'identity',
                way_id,
                'audited road way is absent from the pinned PBF',
            )
            continue
        _check_road_audit_record(record, report)


def _check_road_audit_record(record, report):
    entity_id = record['entityId']
    if record['acquiredVersion'] != record['expectedVersion']:
        _record_conflict(
            report,
            'identity',
            entity_id,
            'audited road way version differs from the pinned snapshot',
            {
                'expectedVersion': record['expectedVersion'],
                'acquiredVersion': record['acquiredVersion'],
            },
        )
    if not record['containsNode']:
        _record_conflict(
            report,
            'identity',
            entity_id,
            'audited road way does not contain the road-node source ID',
            {'nodeId': record['nodeId']},
        )
    for key, value in record['expectedTags'].items():
        if record['sourceTags'].get(key) != value:
            _record_conflict(
                report,
                'fact',
                entity_id,
                f'audited road way tag {key!r} differs from source review',
                {
                    'field': key,
                    'expectedValue': value,
                    'acquiredValue': record['sourceTags'].get(key),
                },
            )


def main(argv=None):
    parser = argparse.ArgumentParser(
        description=(
            'Inventory reviewed entity IDs in the pinned PBF and stage '
            'owner-normalized candidates under /tmp.'
        )
    )
    parser.add_argument('pbf', type=Path)
    parser.add_argument('--sources', type=Path, default=DEFAULT_SOURCES_DIRECTORY)
    parser.add_argument(
        '--provenance',
        type=Path,
        default=DEFAULT_SOURCES_DIRECTORY / 'provenance.json',
    )
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        paths, report, report_path = _run_inventory(args)
    except (OSError, ValueError, RuntimeError) as error:
        print(f'canonical entity inventory failed: {error}', file=sys.stderr)
        return 2
    if report['conflicts']:
        print(
            f'candidate stage refused with {len(report["conflicts"])} '
            f'conflicts; report: {report_path}',
            file=sys.stderr,
        )
        return 2
    print(json.dumps({
        'candidatePaths': paths,
        'summary': report['summary'],
        'pbfInventory': report['pbfInventory'],
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())