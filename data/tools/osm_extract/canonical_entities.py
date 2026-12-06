"""Normalize reviewed building, settlement, and place owners."""

import argparse
import hashlib
import json
import sys
from pathlib import Path

import osmium

from .canonical_buildings import (
    _building_address_associations,
    building_address_source_ids,
    normalize_buildings,
)
from .canonical_entity_common import (
    DEFAULT_SOURCES_DIRECTORY,
    GROUP_FILES,
    OSM_ID_PATTERN,
    OSM_ROLE_FIELDS,
    PLACE_OWNER_FILES,
    ROAD_NODE_ADJACENT_WAYS,
    ROAD_NODE_ENTITY_ID,
    _combine_unmapped_facts,
    _new_report,
    _record_conflict,
    _retired_field_counts,
)
from .canonical_places import (
    _legacy_place_owners,
    _new_address_source_place_features,
    _resolve_building_green_owners,
    _source_owner_ids,
    _validate_address_street_bindings,
    normalize_places,
)
from .canonical_settlements import normalize_settlements
from .geometry import (
    area_geometry,
    area_source,
)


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


def _collect_entity_raw_entities(
    pbf_path, reviewed_sources, source_corrections=None
):
    """Collect entity records and apply exact reviewed raw-tag corrections."""
    raw_entities, inventory_report = collect_reviewed_entity_pbf_inventory(
        pbf_path, reviewed_sources
    )
    if source_corrections is not None:
        for entity_id, raw_entity in raw_entities.items():
            correction_entries = source_corrections.apply_to_tags(
                entity_id,
                raw_entity.get('entityVersion'),
                raw_entity.get('tags', {}),
                where='entities',
            )
            if correction_entries:
                raw_entity['sourceCorrections'] = correction_entries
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