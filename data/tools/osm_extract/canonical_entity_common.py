"""Shared identity, reporting, and address helpers for entity domains."""

import re
from collections import Counter
from pathlib import Path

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
