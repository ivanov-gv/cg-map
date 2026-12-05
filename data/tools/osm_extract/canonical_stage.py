"""Orchestrate a full 13-file canonical candidate stage from reviewed inputs.

This module invokes existing normalizers, applies reviewed street and address
bindings, validates the complete candidate with Data's shared validators, and
writes the stage transactionally only when validation passes.
"""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import tempfile
from pathlib import Path

from .address_bindings import (
    apply_address_bindings,
    build_address_binding_report,
)
from .canonical_entities import (
    PLACE_OWNER_FILES,
    collect_reviewed_entity_pbf_inventory,
    merge_reviewed_pbf_inventory_report,
    normalize_reviewed_entities,
)
from .canonical_import import (
    DEFAULT_CONTRACTS_DIRECTORY,
    DEFAULT_REVIEWED_SOURCES,
    SCHEMA_VALIDATION_SCRIPT,
    build_surface_candidates,
)
from .canonical_road_pbf import collect_road_sources
from .canonical_road_pbf import collect_bridge_relation_members
from .canonical_roads import (
    build_settlement_scope_index,
    inspect_road_inventory,
    make_road_source_report,
    normalize_roads,
    way_id_sort_key,
)
from .canonical_road_identity import (
    deterministic_local_street_id,
    merge_source_memberships,
)
from .canonical_bridges import assign_bridge_links
from .identity import content_version
from . import remaining_domains
from .remaining_domains import _validate_pbf_digest
from .source_corrections import (
    DEFAULT_SOURCE_CORRECTIONS_PATH,
    SourceCorrectionTracker,
    load_source_corrections,
)


REPOSITORY_ROOT = Path(__file__).resolve().parents[3]
CANONICAL_FILE_NAMES = (
    'administrative.geojson',
    'surface.geojson',
    'green-areas.geojson',
    'settlements.geojson',
    'buildings.geojson',
    'roads.geojson',
    'relief.geojson',
    'canyon-rims.geojson',
    'bridges.geojson',
    'railways.geojson',
    'places.geojson',
    'transport-stops.geojson',
    'transit-routes.json',
)
HASH_CHUNK_SIZE = 1024 * 1024
PINNED_PBF_SHA256 = '70de54274bad52be8452852995f34280b5cbf37f2bbb207dcf56cb90410a3a5b'
PINNED_REVIEWED_RESTRICTION_COUNT = 286
NON_BLOCKING_ADDRESS_SCOPE_REASONS = frozenset({
    'no-settlement', 'ambiguous-settlement',
})
SURFACE_DOCUMENTS = (
    'administrative.geojson', 'surface.geojson', 'green-areas.geojson',
)
ENTITY_DOCUMENTS = ('buildings.geojson', 'settlements.geojson', 'places.geojson')
REMAINING_DOCUMENTS = (
    'relief.geojson', 'canyon-rims.geojson', 'bridges.geojson',
    'railways.geojson', 'transport-stops.geojson', 'transit-routes.json',
)
REMAINING_SOURCE_FILES = {
    'contours': 'contours.geojson',
    'summits': 'summits.geojson',
    'canyonRims': 'canyon-rims.geojson',
    'bridges': 'bridges.geojson',
    'railways': 'railways.geojson',
    'transportStops': 'transport-stops.geojson',
    'transitRoutes': 'transit-routes.json',
    'transitNetwork': 'transit-network.json',
}
REMAINING_PROVENANCE_FILES = {
    'transportStops': 'transport-stops.provenance.json',
    'transitRoutes': 'transit-routes.provenance.json',
    'transitNetwork': 'transit-network.provenance.json',
}


class CanonicalStageError(ValueError):
    """A refused 13-file stage with a structured report."""

    def __init__(self, message, report=None):
        super().__init__(message)
        self.report = report or {}


def _json_text(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')) + '\n'


def _read_json_with_hash(path):
    contents = Path(path).read_bytes()
    document = json.loads(contents)
    digest = hashlib.sha256(contents).hexdigest()
    return document, digest


def _sha256_file(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as source_file:
        while chunk := source_file.read(HASH_CHUNK_SIZE):
            digest.update(chunk)
    return digest.hexdigest()


def _is_under_tmp(path):
    resolved = Path(path).resolve()
    tmp_root = Path(tempfile.gettempdir()).resolve()
    return resolved == tmp_root or tmp_root in resolved.parents


def _ensure_empty_stage_directory(output_directory):
    output_path = Path(output_directory).resolve()
    if not _is_under_tmp(output_path):
        raise ValueError('Canonical stage output must be under the system temp directory')
    if output_path.exists():
        if not output_path.is_dir():
            raise ValueError('Stage output must be a directory')
        if any(output_path.iterdir()):
            raise ValueError('Stage output directory must be empty')
    output_path.mkdir(parents=True, exist_ok=True)
    return output_path


def _write_transactional(output_path, file_texts):
    temporary_paths = []
    created_paths = []
    try:
        for filename, text in sorted(file_texts.items()):
            temporary_path = output_path / f'.{filename}.new'
            temporary_paths.append(temporary_path)
            temporary_path.write_bytes(text.encode('utf-8'))
        for filename in sorted(file_texts):
            temporary_path = output_path / f'.{filename}.new'
            destination = output_path / filename
            os.replace(temporary_path, destination)
            created_paths.append(destination)
    except Exception:
        for path in [*created_paths, *temporary_paths]:
            path.unlink(missing_ok=True)
        raise
    return [str(output_path / name) for name in sorted(file_texts)]


def _street_group_memberships(group, indexes):
    """Build current raw source memberships for a road street group."""
    source_way_ids = group['sourceWayIds']
    contributors = [indexes['roads'][way_id]['identity'] for way_id in source_way_ids]
    contributors.extend(relation['identity'] for relation in group['streetRelations'])
    return merge_source_memberships(contributors)


def allocate_initial_street_identities(
    road_sources,
    approved_street_mappings=None,
    *,
    settlement_scope_index,
):
    """Create honest local street identities for required raw way groups."""
    from .canonical_roads import _source_indexes, _street_groups

    indexes = _source_indexes(road_sources)
    groups, _ = _street_groups(
        indexes,
        None,
        approved_street_mappings,
        settlement_scope_index=settlement_scope_index,
    )
    assignments = {}
    for group in groups:
        if not group['hasCanonicalName'] or group['entityId'] is not None:
            continue
        source_way_ids = tuple(sorted(
            group['sourceWayIds'], key=way_id_sort_key
        ))
        settlement_id = group['settlementEntityId']
        assignment_key = (settlement_id, source_way_ids)
        entity_id = deterministic_local_street_id(
            source_way_ids, settlement_id
        )
        source_memberships = _street_group_memberships(group, indexes)
        assignments[assignment_key] = {
            'entityId': entity_id,
            'entityVersion': content_version({
                'entityId': entity_id,
                'kind': 'street',
                'sourceMemberships': source_memberships,
            }),
            'sourceMemberships': source_memberships,
        }
    return assignments


def approved_street_mappings_from_roads(road_collection):
    """Extract road-backed stored street identities for reuse on imports."""
    road_source_ids = {
        feature.get('properties', {}).get('entityId')
        for feature in road_collection.get('features', [])
        if feature.get('properties', {}).get('kind') != 'street'
    }
    return _street_mappings_from_roads(road_collection, road_source_ids)


def approved_address_only_street_mappings_from_roads(road_collection):
    """Extract address-only street identities for address binding reuse."""
    road_source_ids = {
        feature.get('properties', {}).get('entityId')
        for feature in road_collection.get('features', [])
        if feature.get('properties', {}).get('kind') != 'street'
    }
    return _street_mappings_from_roads(
        road_collection,
        excluded_source_ids=road_source_ids,
    )


def _street_mappings_from_roads(
    road_collection,
    included_source_ids=None,
    excluded_source_ids=None,
):
    """Select prior streets by whether their memberships back a raw road."""
    features = (
        road_collection.get('features')
        if isinstance(road_collection, dict) else None
    )
    if not isinstance(features, list):
        raise ValueError('Prior canonical roads document must contain a feature list')
    mappings = []
    for feature in features:
        if not isinstance(feature, dict):
            raise ValueError(
                'Prior canonical roads document contains an invalid feature'
            )
        properties = feature.get('properties', {})
        if not isinstance(properties, dict):
            raise ValueError(
                'Prior canonical roads feature properties must be an object'
            )
        if properties.get('kind') != 'street':
            continue
        entity_id = properties.get('entityId')
        memberships = properties.get('sourceMemberships')
        if not isinstance(entity_id, str) or not isinstance(memberships, list):
            raise ValueError('Prior canonical street is missing its identity memberships')
        source_ids = {
            membership.get('sourceEntityId')
            for membership in memberships
            if isinstance(membership, dict)
        }
        has_road_membership = bool(source_ids & (
            included_source_ids or excluded_source_ids or set()
        ))
        if included_source_ids is not None and not has_road_membership:
            continue
        if excluded_source_ids is not None and has_road_membership:
            continue
        mappings.append({
            'entityId': entity_id,
            'entityVersion': properties.get('entityVersion'),
            'sourceMemberships': memberships,
            'settlementEntityId': properties.get('settlementEntityId'),
        })
    return mappings


def build_roads_document(
    road_sources,
    approved_street_mappings=None,
    street_identity_assignments=None,
    *,
    settlement_scope_index,
):
    """Normalize roads and return the document, resolver inputs, and report."""
    from .canonical_roads import _normalized_assignments

    if street_identity_assignments is None:
        street_identity_assignments = allocate_initial_street_identities(
            road_sources,
            approved_street_mappings=approved_street_mappings,
            settlement_scope_index=settlement_scope_index,
        )
    road_collection = normalize_roads(
        road_sources,
        street_identity_assignments=street_identity_assignments,
        approved_street_mappings=approved_street_mappings,
        settlement_scope_index=settlement_scope_index,
    )
    inventory = inspect_road_inventory(
        road_sources,
        street_identity_assignments=street_identity_assignments,
        approved_street_mappings=approved_street_mappings,
        settlement_scope_index=settlement_scope_index,
    )
    road_report = make_road_source_report(
        road_sources,
        inventory,
        settlement_scope_index=settlement_scope_index,
    )
    normalized_assignments = _normalized_assignments(
        street_identity_assignments
    )
    road_report['streetIdentityAssignments'] = {
        json.dumps({
            'settlementEntityId': key[0],
            'sourceWayIds': list(key[1]),
        }, sort_keys=True): value['entityId']
        for key, value in sorted(
            normalized_assignments.items(),
            key=lambda item: (item[0][0] or '', item[0][1]),
        )
    }
    road_report['approvedStreetMappingsUsed'] = len(approved_street_mappings or [])
    return road_collection, road_report, street_identity_assignments


def _load_staged_document_set(directory, filenames, report_filename):
    root = Path(directory)
    documents = {}
    file_hashes = {}
    for filename in filenames:
        file_path = root / filename
        if not file_path.is_file():
            raise ValueError(f'Staged input directory missing {filename}: {root}')
        documents[filename], file_hashes[filename] = _read_json_with_hash(file_path)

    report_path = root / report_filename
    producer_report = None
    if report_path.is_file():
        producer_report, file_hashes[report_filename] = _read_json_with_hash(report_path)
        if not isinstance(producer_report, dict):
            raise ValueError(f'Staged producer report must be a JSON object: {report_path}')

    input_hashes = {
        'directory': str(root.resolve()),
        'files': file_hashes,
    }
    return documents, producer_report, input_hashes


def load_surface_documents(
    staged_surface_directory,
    pbf_path=None,
    expected_sha256=None,
    context_path=None,
    green_exclusions=None,
    owner_fact_transfers=None,
    reviewed_sources_directory=None,
    green_resolutions_path=None,
):
    """Reuse staged admin/surface/green docs or build them from the pinned PBF."""
    if staged_surface_directory is not None:
        return _load_staged_document_set(
            staged_surface_directory,
            SURFACE_DOCUMENTS,
            'acquisition-report.json',
        )

    if pbf_path is None or expected_sha256 is None:
        raise ValueError('Surface stage requires staged directory or pinned PBF inputs')
    source_directory = Path(
        reviewed_sources_directory or DEFAULT_REVIEWED_SOURCES
    )
    surface_stage = build_surface_candidates(
        pbf_path,
        reviewed_sources_directory=source_directory,
        context_path=context_path,
        expected_pbf_sha256=expected_sha256,
        expected_pbf_replication_timestamp=(
            remaining_domains.PINNED_OSM_TIMESTAMP
        ),
        resolutions_path=green_resolutions_path,
        green_exclusions=green_exclusions,
        owner_fact_transfers=owner_fact_transfers,
    )
    documents = {
        'administrative.geojson': surface_stage['candidates']['administrative'],
        'surface.geojson': surface_stage['candidates']['surface'],
        'green-areas.geojson': surface_stage['candidates']['green-areas'],
    }
    return documents, surface_stage['report'], {}


def load_remaining_documents(
    staged_remaining_directory,
    pbf_path=None,
    expected_sha256=None,
    reviewed_sources_directory=None,
    prior_transit_document=None,
):
    """Reuse a staged remaining set or normalize the committed inputs and PBF."""
    if staged_remaining_directory is not None:
        documents, producer_report, input_hashes = _load_staged_document_set(
            staged_remaining_directory,
            REMAINING_DOCUMENTS,
            'inventory-report.json',
        )
        return documents, producer_report, input_hashes, None

    prior_document, prior_transit_report = _load_prior_transit_document(
        prior_transit_document
    )
    return _normalize_remaining_sources(
        pbf_path,
        expected_sha256,
        reviewed_sources_directory,
        prior_document,
        prior_transit_report,
    )


def _normalize_remaining_sources(
    pbf_path,
    expected_sha256,
    reviewed_sources_directory,
    prior_document,
    prior_transit_report,
):
    """Normalize committed remaining inputs and retain prior transit IDs."""
    if pbf_path is None or expected_sha256 is None:
        raise ValueError(
            'Remaining stage requires a staged directory or pinned PBF inputs'
        )
    source_directory = Path(
        reviewed_sources_directory or DEFAULT_REVIEWED_SOURCES
    )
    source_paths = {
        source_name: source_directory / filename
        for source_name, filename in REMAINING_SOURCE_FILES.items()
    }
    provenance_paths = {
        source_name: source_directory / filename
        for source_name, filename in REMAINING_PROVENANCE_FILES.items()
    }
    with tempfile.TemporaryDirectory(prefix='cg-map-remaining-stage-') as temporary_directory:
        output_directory = Path(temporary_directory) / 'normalized'
        normalization_result = remaining_domains.load_sources_and_normalize(
            source_paths,
            output_directory,
            pbf_path=pbf_path,
            expected_pbf_sha256=expected_sha256,
            expected_pbf_replication_timestamp=(
                remaining_domains.PINNED_OSM_TIMESTAMP
            ),
            provenance_paths=provenance_paths,
            prior_transit_document=prior_document,
        )

    normalized_documents = normalization_result['documents']
    producer_report = normalization_result['report']
    missing_documents = [
        filename
        for filename in REMAINING_DOCUMENTS
        if filename not in normalized_documents
    ]
    if missing_documents:
        error = ValueError(
            f'Remaining-domain normalization is missing documents: {missing_documents}'
        )
        error.report = producer_report
        raise error
    documents = {
        filename: normalized_documents[filename]
        for filename in REMAINING_DOCUMENTS
    }
    return documents, producer_report, {}, prior_transit_report


def load_entity_documents(
    staged_entity_directory,
    reviewed_sources=None,
    raw_entities=None,
):
    """Reuse staged entity docs or normalize reviewed building/settlement/place sources."""
    if staged_entity_directory is not None:
        return _load_staged_document_set(
            staged_entity_directory,
            ENTITY_DOCUMENTS,
            'entity-normalization-report.json',
        )

    if reviewed_sources is None or raw_entities is None:
        raise ValueError('Entity stage requires staged directory or reviewed sources and raw entities')
    documents, producer_report = normalize_reviewed_entities(reviewed_sources, raw_entities)
    return documents, producer_report, {}


def _load_prior_roads_mappings(prior_roads_document):
    if prior_roads_document is None:
        return [], [], None
    if isinstance(prior_roads_document, dict):
        road_document = prior_roads_document
        provenance = {'source': 'provided_document'}
    else:
        path = Path(prior_roads_document)
        if not path.is_file():
            raise ValueError(f'Prior canonical roads document does not exist: {path}')
        road_document, digest = _read_json_with_hash(path)
        provenance = {
            'source': 'prior_roads_document',
            'path': str(path.resolve()),
            'sha256': digest,
        }

    if (
        not isinstance(road_document, dict)
        or road_document.get('type') != 'FeatureCollection'
        or not isinstance(road_document.get('features'), list)
    ):
        raise ValueError('Prior canonical roads document must be a FeatureCollection')
    mappings = approved_street_mappings_from_roads(road_document)
    address_only_mappings = approved_address_only_street_mappings_from_roads(
        road_document
    )
    provenance['approvedStreetMappingCount'] = len(mappings)
    provenance['approvedAddressOnlyStreetMappingCount'] = len(
        address_only_mappings
    )
    return mappings, address_only_mappings, provenance


def _load_prior_transit_document(prior_transit_document):
    """Read an optional prior transit document and record its provenance."""
    if prior_transit_document is None:
        return None, None
    if isinstance(prior_transit_document, dict):
        return prior_transit_document, {'source': 'provided_document'}

    path = Path(prior_transit_document)
    if not path.is_file():
        raise ValueError(f'Prior canonical transit document does not exist: {path}')
    transit_document, digest = _read_json_with_hash(path)
    provenance = {
        'source': 'prior_transit_document',
        'path': str(path.resolve()),
        'sha256': digest,
    }
    return transit_document, provenance


def load_road_documents(
    staged_roads_directory,
    pbf_path,
    expected_sha256,
    reviewed_restriction_ids,
    detail_bbox,
    all_details,
    prior_roads_document,
    settlements_document=None,
    source_corrections=None,
    bridge_relation_ids=(),
):
    """Reuse staged roads or normalize the pinned PBF with reviewed identities."""
    if staged_roads_directory is not None:
        documents, producer_report, input_hashes = _load_staged_document_set(
            staged_roads_directory,
            ('roads.geojson',),
            'acquisition-report.json',
        )
        bridge_relation_members = collect_bridge_relation_members(
            pbf_path, bridge_relation_ids
        )
        return (
            documents['roads.geojson'],
            producer_report,
            input_hashes,
            None,
            [],
            bridge_relation_members,
        )

    _validate_reviewed_restriction_inventory(reviewed_restriction_ids, expected_sha256)

    (
        approved_mappings,
        approved_address_only_mappings,
        prior_roads_provenance,
    ) = _load_prior_roads_mappings(
        prior_roads_document
    )
    from .canonical_road_pbf import DETAIL_BBOX

    road_sources = collect_road_sources(
        pbf_path,
        expected_sha256=expected_sha256,
        reviewed_restriction_ids=reviewed_restriction_ids,
        detail_bbox=detail_bbox or DETAIL_BBOX,
        all_details=all_details,
        source_corrections=source_corrections,
        bridge_relation_ids=bridge_relation_ids,
    )
    settlement_scope_index = build_settlement_scope_index(
        settlements_document
    )
    road_document, road_report, _ = build_roads_document(
        road_sources,
        approved_street_mappings=approved_mappings,
        settlement_scope_index=settlement_scope_index,
    )
    return (
        road_document,
        road_report,
        {},
        prior_roads_provenance,
        approved_address_only_mappings,
        road_sources.get('bridge_relations', {}),
    )


def validate_full_candidate(documents, contracts_directory=None):
    """Validate all 13 canonical docs with shared schema, geometry, and cross-file checks."""
    contracts_directory = str(
        Path(contracts_directory or DEFAULT_CONTRACTS_DIRECTORY).resolve()
    )
    file_map = {name: documents[name] for name in CANONICAL_FILE_NAMES}
    validator_path = REPOSITORY_ROOT / 'data/tools/validate-pending-data.mjs'
    script = r"""
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const payload = JSON.parse(readFileSync(0, 'utf8'));
const {validateCanonicalDocuments} = await import(pathToFileURL(payload.validatorPath).href);
try {
  const result = validateCanonicalDocuments(new Map(Object.entries(payload.documents)), {
    contractsDirectory: payload.contractsDirectory,
  });
  console.log(JSON.stringify({passed: true, result}));
} catch (error) {
  console.log(JSON.stringify({
    passed: false,
    error: {
      message: error.message,
      name: error.name,
    },
  }));
  process.exitCode = 1;
}
"""
    payload = {
        'contractsDirectory': contracts_directory,
        'validatorPath': str(validator_path),
        'documents': file_map,
    }
    env = os.environ.copy()
    env.setdefault('PYTHON', str(Path.home() / '.cache/cg-map/venv/bin/python'))
    result = subprocess.run(
        ['node', '--input-type=module', '--eval', script],
        input=json.dumps(payload, ensure_ascii=False),
        capture_output=True,
        check=False,
        cwd=REPOSITORY_ROOT,
        text=True,
        env=env,
    )
    try:
        parsed = json.loads(result.stdout) if result.stdout.strip() else {}
    except json.JSONDecodeError:
        parsed = {
            'passed': False,
            'error': {
                'message': (result.stderr.strip() or result.stdout.strip() or 'validator produced no JSON'),
                'name': 'ValidatorOutputError',
            },
        }
    parsed['exitCode'] = result.returncode
    if result.stderr.strip():
        parsed['stderr'] = result.stderr.strip()
    if result.returncode == 0 and parsed.get('passed') is True:
        return parsed
    return parsed


def assemble_candidate_documents(
    surface_documents,
    entity_documents,
    road_document,
    remaining_documents,
):
    """Assemble the full 13-file candidate document map."""
    documents = {}
    documents.update(surface_documents)
    documents.update(entity_documents)
    documents['roads.geojson'] = road_document
    documents.update(remaining_documents)
    missing = [name for name in CANONICAL_FILE_NAMES if name not in documents]
    if missing:
        raise ValueError(f'Candidate stage is missing documents: {missing}')
    extra = [name for name in documents if name not in CANONICAL_FILE_NAMES]
    if extra:
        raise ValueError(f'Candidate stage has unexpected documents: {extra}')
    return {name: documents[name] for name in CANONICAL_FILE_NAMES}


def _valid_address_binding_entity_ids(documents, road_document):
    if not isinstance(road_document, dict):
        return set()
    street_entity_ids = set()
    road_features = road_document.get('features')
    if not isinstance(road_features, list):
        return set()
    for feature in road_features:
        if not isinstance(feature, dict):
            continue
        properties = feature.get('properties', {})
        if not isinstance(properties, dict) or properties.get('kind') != 'street':
            continue
        street_entity_id = properties.get('entityId')
        if isinstance(street_entity_id, str):
            street_entity_ids.add(street_entity_id)
    target_ids_by_entity = {}
    for filename in ('buildings.geojson', 'places.geojson'):
        document = documents.get(filename)
        if not isinstance(document, dict):
            continue
        candidate_features = document.get('features')
        if not isinstance(candidate_features, list):
            continue
        for feature in candidate_features:
            if not isinstance(feature, dict):
                continue
            properties = feature.get('properties', {})
            if not isinstance(properties, dict):
                continue
            entity_id = properties.get('entityId')
            if not isinstance(entity_id, str):
                continue
            target_id = properties.get('addr:streetEntityId')
            if target_id not in street_entity_ids:
                target_id = None
            target_ids_by_entity.setdefault(entity_id, set()).add(target_id)
    return {
        entity_id
        for entity_id, target_ids in target_ids_by_entity.items()
        if len(target_ids) == 1 and None not in target_ids
    }


def _has_report_items(value):
    if isinstance(value, dict):
        return any(_has_report_items(item) for item in value.values())
    if isinstance(value, (list, tuple, set)):
        return bool(value)
    return bool(value)


def _append_producer_rows(
    blockers,
    report_name,
    producer_report,
    field_name,
    resolved_ids=None,
    report_only_scope_entity_ids=None,
):
    rows = producer_report.get(field_name)
    if not isinstance(rows, list):
        blockers.append({
            'source': report_name,
            'reason': f'{field_name} is missing or not a list',
        })
        return

    resolved_ids = resolved_ids or set()
    report_only_scope_entity_ids = report_only_scope_entity_ids or set()
    for row in rows:
        entity_id = row.get('entityId') if isinstance(row, dict) else None
        is_resolved_street_blocker = (
            entity_id in resolved_ids
            and (
                field_name == 'unresolvedAddressStreetNames'
                or row.get('code') == 'unresolved_address_street'
            )
        )
        is_report_only_scope_street = (
            entity_id in report_only_scope_entity_ids
            and (
                field_name == 'unresolvedAddressStreetNames'
                or (
                    field_name == 'adoptionBlockers'
                    and row.get('code') == 'unresolved_address_street'
                )
            )
        )
        if is_resolved_street_blocker or is_report_only_scope_street:
            continue
        blockers.append({'source': f'{report_name}.{field_name}', 'details': row})


def _report_only_scope_entity_ids(address_report):
    """Return owners with address bindings unresolved for lack of settlement scope."""
    unresolved_bindings = address_report.get('unresolvedAddressBindings', [])
    if not isinstance(unresolved_bindings, list):
        return set()

    entity_ids = set()
    for unresolved in unresolved_bindings:
        if not isinstance(unresolved, dict):
            continue
        entity_id = unresolved.get('entityId')
        reason = unresolved.get('reason')
        if (
            isinstance(entity_id, str)
            and reason in NON_BLOCKING_ADDRESS_SCOPE_REASONS
        ):
            entity_ids.add(entity_id)
    return entity_ids


def _road_inventory_blockers(producer_reports):
    road_report = producer_reports.get('roads')
    road_inventory = road_report.get('inventory') if isinstance(road_report, dict) else None
    if isinstance(road_inventory, dict) and road_inventory.get('isComplete') is True:
        return []
    return [{
        'source': 'roads.inventory',
        'details': road_inventory if road_inventory is not None else {
            'reason': 'road inventory report is missing',
        },
    }]


def _surface_stage_blockers(producer_reports):
    """Return blockers when surface classification evidence is missing or unresolved."""
    surface_report = producer_reports.get('surfaces')
    if not isinstance(surface_report, dict) or not surface_report:
        return [{'source': 'surfaces', 'reason': 'producer report is missing'}]

    classification_field = 'classificationProblems'
    classification_source = f'surfaces.{classification_field}'
    if classification_field not in surface_report:
        return [{
            'source': classification_source,
            'reason': 'required report field is missing',
        }]

    classification_problems = surface_report[classification_field]
    if not isinstance(classification_problems, list):
        return [{
            'source': classification_source,
            'reason': 'report field must be a list',
            'details': classification_problems,
        }]
    if not classification_problems:
        return []
    return [{
        'source': classification_source,
        'details': classification_problems,
    }]


def _remaining_domain_blockers(producer_reports):
    remaining_report = producer_reports.get('remaining')
    if not isinstance(remaining_report, dict):
        return [{'source': 'remaining', 'reason': 'producer report is missing'}]

    unresolved_items = remaining_report.get('unresolved', {})
    is_complete = remaining_report.get('complete') is True
    if is_complete and not _has_report_items(unresolved_items):
        return []
    return [{
        'source': 'remaining',
        'details': {
            'complete': remaining_report.get('complete'),
            'unresolved': unresolved_items,
            'missingDocuments': remaining_report.get('missingDocuments', []),
            'sourceMembershipLimitations': remaining_report.get(
                'sourceMembershipLimitations', []
            ),
        },
    }]


def _collect_stage_blockers(producer_reports, address_report, documents, road_document):
    blockers = _surface_stage_blockers(producer_reports)
    report_only_scope_entity_ids = _report_only_scope_entity_ids(address_report)
    entity_report = producer_reports.get('entities')
    if not isinstance(entity_report, dict):
        blockers.append({'source': 'entities', 'reason': 'producer report is missing'})
    else:
        resolved_entity_ids = _valid_address_binding_entity_ids(documents, road_document)
        _append_producer_rows(
            blockers,
            'entities',
            entity_report,
            'adoptionBlockers',
            resolved_entity_ids,
            report_only_scope_entity_ids,
        )
        _append_producer_rows(
            blockers,
            'entities',
            entity_report,
            'unresolvedAddressStreetNames',
            resolved_entity_ids,
            report_only_scope_entity_ids,
        )
        _append_producer_rows(
            blockers,
            'entities',
            entity_report,
            'conflicts',
        )

    for conflict in address_report.get('bindingConflicts', []):
        blockers.append({'source': 'addressBindings.bindingConflicts', 'details': conflict})
    for unresolved in address_report.get('unresolvedAddressBindings', []):
        is_report_only_scope_gap = (
            isinstance(unresolved, dict)
            and unresolved.get('reason') in NON_BLOCKING_ADDRESS_SCOPE_REASONS
        )
        if is_report_only_scope_gap:
            continue
        blockers.append({'source': 'addressBindings.unresolvedAddressBindings', 'details': unresolved})
    blockers.extend(_road_inventory_blockers(producer_reports))
    blockers.extend(_remaining_domain_blockers(producer_reports))
    return blockers


def _owner_icon_point_transfer_conflict(entity_id, target_collection, message):
    """Build a report row for a rejected reviewed iconPoint transfer."""
    return {
        'category': 'owner-icon-point-transfer',
        'entityId': entity_id,
        'targetCollection': target_collection,
        'message': message,
    }


def _apply_reviewed_owner_icon_point_transfers(documents, transfer_rows):
    """Return applied exact-owner placements and structured transfer conflicts."""
    applied = []
    conflicts = []
    if not isinstance(transfer_rows, list):
        return {
            'applied': applied,
            'conflicts': [
                _owner_icon_point_transfer_conflict(
                    None, None, 'owner fact transfers must be a list'
                )
            ],
        }

    for transfer in transfer_rows:
        applied_transfer, conflict = _apply_reviewed_owner_icon_point_transfer(
            documents, transfer
        )
        if applied_transfer is not None:
            applied.append(applied_transfer)
        if conflict is not None:
            conflicts.append(conflict)

    return {'applied': applied, 'conflicts': conflicts}


def _apply_reviewed_owner_icon_point_transfer(documents, transfer):
    """Apply one iconPoint transfer or return its conflict; ignore other facts."""
    if not isinstance(transfer, dict):
        conflict = _owner_icon_point_transfer_conflict(
            None, None, 'owner fact transfer must be an object'
        )
        return None, conflict

    transfer_properties = transfer.get('properties')
    if (
        not isinstance(transfer_properties, dict)
        or 'iconPoint' not in transfer_properties
    ):
        return None, None

    entity_id = transfer.get('entityId')
    target_collection = transfer.get('targetCollection')
    owner, conflict = _find_reviewed_icon_point_owner(
        documents, entity_id, target_collection
    )
    if conflict is not None:
        return None, conflict

    icon_point = transfer_properties['iconPoint']
    if not isinstance(icon_point, (list, tuple)) or len(icon_point) != 2:
        conflict = _owner_icon_point_transfer_conflict(
            entity_id,
            target_collection,
            'reviewed iconPoint must contain a coordinate pair',
        )
        return None, conflict

    owner['properties']['iconPoint'] = icon_point
    return {
        'targetCollection': target_collection,
        'entityId': entity_id,
    }, None


def _find_reviewed_icon_point_owner(documents, entity_id, target_collection):
    """Find one non-Point owner by exact ID in an allowed owner collection."""
    is_owner_collection = (
        isinstance(target_collection, str)
        and target_collection in PLACE_OWNER_FILES
    )
    if not is_owner_collection:
        conflict = _owner_icon_point_transfer_conflict(
            entity_id,
            target_collection,
            'reviewed iconPoint target must be an owner collection',
        )
        return None, conflict

    target_document = documents.get(target_collection)
    target_features = (
        target_document.get('features')
        if isinstance(target_document, dict)
        else None
    )
    if not isinstance(target_features, list):
        conflict = _owner_icon_point_transfer_conflict(
            entity_id,
            target_collection,
            'reviewed iconPoint target has no feature list',
        )
        return None, conflict

    matching_owners = [
        feature_value
        for feature_value in target_features
        if (
            isinstance(feature_value, dict)
            and isinstance(feature_value.get('properties'), dict)
            and feature_value['properties'].get('entityId') == entity_id
        )
    ]
    if len(matching_owners) != 1:
        conflict = _owner_icon_point_transfer_conflict(
            entity_id,
            target_collection,
            'reviewed iconPoint requires exactly one same-ID owner; '
            f'found {len(matching_owners)}',
        )
        return None, conflict

    owner = matching_owners[0]
    owner_geometry = owner.get('geometry')
    owner_properties = owner.get('properties')
    has_non_point_geometry = (
        isinstance(owner_geometry, dict)
        and owner_geometry.get('type') != 'Point'
    )
    if not has_non_point_geometry or not isinstance(owner_properties, dict):
        conflict = _owner_icon_point_transfer_conflict(
            entity_id,
            target_collection,
            'reviewed iconPoint owner must have non-Point geometry and object properties',
        )
        return None, conflict
    return owner, None


def _count_reviewed_place_icon_points(documents, reviewed_sources):
    """Count final places with iconPoint values backed by reviewed Point IDs."""
    if not isinstance(reviewed_sources, dict):
        return 0
    reviewed_places = reviewed_sources.get('places.geojson', {})
    if not isinstance(reviewed_places, dict):
        return 0
    reviewed_point_ids = {
        feature_value.get('properties', {}).get('entityId')
        for feature_value in reviewed_places.get('features', [])
        if (
            isinstance(feature_value, dict)
            and isinstance(feature_value.get('geometry'), dict)
            and feature_value['geometry'].get('type') == 'Point'
        )
    }
    places_document = documents.get('places.geojson', {})
    if not isinstance(places_document, dict):
        return 0
    return sum(
        feature_value.get('properties', {}).get('entityId')
        in reviewed_point_ids
        and 'iconPoint' in feature_value.get('properties', {})
        for feature_value in places_document.get('features', [])
    )


def write_candidate(
    output_directory,
    surface_documents,
    entity_documents,
    road_document,
    remaining_documents,
    report,
    contracts_directory=None,
    reviewed_sources=None,
    road_collection_for_bindings=None,
    explicit_address_bindings_path=None,
    approved_address_only_mappings=None,
):
    """Validate and write the complete 13-file candidate stage transactionally."""
    documents = assemble_candidate_documents(
        surface_documents, entity_documents, road_document, remaining_documents
    )
    producer_reports = report.get('producerReports', {})
    if not isinstance(producer_reports, dict):
        producer_reports = {}
    entity_report = producer_reports.get('entities')
    if isinstance(entity_report, dict):
        icon_point_transfer_report = _apply_reviewed_owner_icon_point_transfers(
            documents, entity_report.get('ownerFactTransfers', [])
        )
        entity_report['ownerIconPointTransfers'] = (
            icon_point_transfer_report
        )
        entity_conflicts = entity_report.get('conflicts')
        if not isinstance(entity_conflicts, list):
            entity_conflicts = []
        entity_report['conflicts'] = [
            *entity_conflicts, *icon_point_transfer_report['conflicts']
        ]
        entity_report['iconPointsFromReviewedPoints'] = (
            len(icon_point_transfer_report['applied'])
            + _count_reviewed_place_icon_points(documents, reviewed_sources)
        )

    binding_report = {
        'applied': [],
        'conflicts': [],
        'addressOnlyStreets': [],
        'summary': {'applied': 0, 'conflicts': 0, 'unresolved': 0},
    }
    address_report = {
        'bindingConflicts': [],
        'unresolvedAddressBindings': [],
    }
    road_for_bindings = road_collection_for_bindings or road_document
    if reviewed_sources is not None:
        binding_report = apply_address_bindings(
            documents,
            road_for_bindings,
            reviewed_sources,
            explicit_bindings_path=explicit_address_bindings_path,
            entity_report=producer_reports.get('entities'),
            approved_address_only_mappings=approved_address_only_mappings,
        )
        address_report = build_address_binding_report(
            documents, reviewed_sources, binding_report, road_for_bindings
        )
        report['addressBindings'] = address_report

    blockers = _collect_stage_blockers(
        producer_reports,
        address_report,
        documents,
        road_document,
    )
    validation = validate_full_candidate(documents, contracts_directory=contracts_directory)
    report['validation'] = validation
    report['blockers'] = blockers
    report['isComplete'] = validation.get('passed') is True and not blockers
    report['documentCounts'] = {
        name: (
            len(documents[name].get('features', []))
            if isinstance(documents[name], dict) and 'features' in documents[name]
            else {k: len(v) for k, v in documents[name].items() if isinstance(v, list)}
        )
        for name in CANONICAL_FILE_NAMES
    }

    if not validation.get('passed'):
        raise CanonicalStageError(
            'Full canonical candidate validation failed: '
            + str(validation.get('error', {}).get('message', 'unknown error')),
            report=report,
        )
    if blockers:
        raise CanonicalStageError(
            f'Full canonical candidate has {len(blockers)} adoption blockers',
            report=report,
        )

    output_path = _ensure_empty_stage_directory(output_directory)
    file_texts = {name: _json_text(documents[name]) for name in CANONICAL_FILE_NAMES}
    report['documentHashes'] = {
        filename: hashlib.sha256(file_texts[filename].encode('utf-8')).hexdigest()
        for filename in CANONICAL_FILE_NAMES
    }
    report['stageOutputDirectory'] = str(output_path)
    report['writtenFiles'] = [
        str(output_path / filename)
        for filename in sorted((*CANONICAL_FILE_NAMES, 'stage-report.json'))
    ]
    file_texts['stage-report.json'] = _json_text(report)
    written = _write_transactional(output_path, file_texts)
    return written


stage_full_candidate = write_candidate


def _load_reviewed_sources(sources_directory):
    directory = Path(sources_directory)
    names = [
        'buildings.geojson', 'building-labels.geojson', 'building-entrances.geojson',
        'settlements.geojson', 'settlement-areas.geojson', 'places.geojson',
        'land.geojson', 'water.geojson', 'protected-areas.geojson',
        'municipalities.geojson', 'contours.geojson', 'summits.geojson',
        'canyon-rims.geojson', 'bridges.geojson', 'railways.geojson',
        'transport-stops.geojson', 'transit-routes.json', 'transit-network.json',
        'green-resolutions.json', 'context-countries.geojson', 'inland-land.geojson',
        'slopes.geojson', 'green-area-label-lines.json', 'surface-label-points.json',
        'turn-restrictions.json',
    ]
    sources = {}
    source_hashes = {}
    for name in names:
        file_path = directory / name
        if file_path.is_file():
            sources[name], source_hashes[name] = _read_json_with_hash(file_path)
    return sources, source_hashes


def _bridge_relation_ids(bridge_document):
    if not isinstance(bridge_document, dict):
        return []
    return sorted({
        feature.get('properties', {}).get('entityId')
        for feature in bridge_document.get('features', [])
        if isinstance(feature, dict)
        and isinstance(feature.get('properties'), dict)
        and feature['properties'].get('kind') == 'bridge'
        and feature['properties'].get('method') == 'osm'
        and isinstance(feature['properties'].get('entityId'), str)
        and feature['properties']['entityId'].startswith('relation/')
    })


def _reviewed_bridge_relation_ids(sources_directory):
    bridge_path = Path(sources_directory) / 'bridges.geojson'
    if not bridge_path.is_file():
        return []
    bridge_document = json.loads(bridge_path.read_text(encoding='utf-8'))
    return _bridge_relation_ids(bridge_document)


def _collect_entity_raw_entities(
    pbf_path, reviewed_sources, source_corrections=None
):
    """Collect raw entities and their shared reviewed-PBF audit report."""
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


def _pbf_input_report(pbf_path, expected_sha256, readers):
    input_report = {
        'path': str(Path(pbf_path).resolve()) if pbf_path is not None else None,
        'expectedSha256': expected_sha256,
        'actualSha256': None,
        'verified': False,
        'readBy': readers,
    }
    if not readers:
        return input_report
    if pbf_path is None or not Path(pbf_path).is_file():
        raise ValueError(f'Pinned PBF does not exist: {pbf_path}')

    actual_sha256 = _sha256_file(pbf_path)
    input_report['actualSha256'] = actual_sha256
    try:
        _validate_pbf_digest(actual_sha256, expected_sha256)
    except ValueError as error:
        error.pbf_input_report = input_report
        raise
    input_report['verified'] = True
    return input_report


def _validate_reviewed_restriction_inventory(restriction_ids, expected_sha256):
    if not isinstance(restriction_ids, (list, tuple)) or not restriction_ids:
        raise ValueError('PBF roads require the nonempty reviewed restriction IDs inventory')
    if any(
        not isinstance(relation_id, str)
        or not relation_id.startswith('relation/')
        or not relation_id.removeprefix('relation/').isdigit()
        for relation_id in restriction_ids
    ):
        raise ValueError('Reviewed restriction IDs must be typed relation/N IDs')
    if len(set(restriction_ids)) != len(restriction_ids):
        raise ValueError('Reviewed restriction IDs must be unique')
    if (
        isinstance(expected_sha256, str)
        and expected_sha256.lower() == PINNED_PBF_SHA256
        and len(restriction_ids) != PINNED_REVIEWED_RESTRICTION_COUNT
    ):
        raise ValueError(
            'The pinned PBF requires all 286 reviewed restriction IDs; '
            f'received {len(restriction_ids)}'
        )


def _surface_options(green_exclusions, owner_fact_transfers):
    if green_exclusions is None and owner_fact_transfers is None:
        return None, None
    green_exclusions_data = green_exclusions or []
    owner_transfers_data = owner_fact_transfers or {}
    if isinstance(green_exclusions_data, dict):
        owner_transfers_data = green_exclusions_data.get(
            'ownerFactTransfers', owner_transfers_data
        )
        green_exclusions_data = green_exclusions_data.get('greenExclusions', [])
    if isinstance(owner_transfers_data, dict) and 'ownerFactTransfers' in owner_transfers_data:
        green_exclusions_data = owner_transfers_data.get(
            'greenExclusions', green_exclusions_data
        )
        owner_transfers_data = owner_transfers_data.get('ownerFactTransfers', {})
    return green_exclusions_data, owner_transfers_data


def load_candidate_inputs(
    report,
    pbf_path,
    expected_sha256,
    reviewed_sources_directory,
    staged_surface_directory,
    staged_roads_directory,
    staged_entity_directory,
    staged_remaining_directory,
    green_exclusions,
    owner_fact_transfers,
    green_resolutions_path,
    prior_roads_document,
    prior_transit_document,
    reviewed_restriction_ids,
    detail_bbox,
    all_details,
    source_corrections,
):
    """Load candidate documents and retain stage reports and input hashes."""
    reviewed_sources, reviewed_source_hashes = _load_reviewed_sources(
        reviewed_sources_directory
    )
    report['reviewedSourceFiles'] = sorted(reviewed_sources)
    report['reviewedSourceHashes'] = reviewed_source_hashes
    bridge_relation_ids = _bridge_relation_ids(
        reviewed_sources.get('bridges.geojson')
    )
    producer_reports = {}
    staged_input_hashes = {}
    report['producerReports'] = producer_reports
    report['stagedInputHashes'] = staged_input_hashes

    green_exclusions_data, owner_transfers_data = _surface_options(
        green_exclusions, owner_fact_transfers
    )
    surface_documents, surface_report, surface_hashes = load_surface_documents(
        staged_surface_directory=staged_surface_directory,
        pbf_path=pbf_path,
        expected_sha256=expected_sha256,
        green_exclusions=green_exclusions_data,
        owner_fact_transfers=owner_transfers_data,
        reviewed_sources_directory=reviewed_sources_directory,
        green_resolutions_path=green_resolutions_path,
    )
    producer_reports['surfaces'] = surface_report
    staged_input_hashes['surfaces'] = surface_hashes
    raw_entities = None
    inventory_report = None
    if staged_entity_directory is None:
        raw_entities, inventory_report = _collect_entity_raw_entities(
            pbf_path, reviewed_sources, source_corrections
        )
    entity_documents, entity_report, entity_hashes = load_entity_documents(
        staged_entity_directory=staged_entity_directory,
        reviewed_sources=reviewed_sources if staged_entity_directory is None else None,
        raw_entities=raw_entities,
    )
    if inventory_report is not None:
        merge_reviewed_pbf_inventory_report(entity_report, inventory_report)
    elif staged_entity_directory is not None:
        source_corrections.restore_applied_evidence(
            entity_report.get('sourceCorrections')
        )
    producer_reports['entities'] = entity_report
    staged_input_hashes['entities'] = entity_hashes
    (
        road_document,
        road_report,
        road_hashes,
        prior_roads_report,
        approved_address_only_mappings,
        bridge_relation_members,
    ) = load_road_documents(
        staged_roads_directory=staged_roads_directory,
        pbf_path=pbf_path,
        expected_sha256=expected_sha256,
        reviewed_restriction_ids=reviewed_restriction_ids,
        detail_bbox=detail_bbox,
        all_details=all_details,
        prior_roads_document=prior_roads_document,
        settlements_document=entity_documents['settlements.geojson'],
        source_corrections=source_corrections,
        bridge_relation_ids=bridge_relation_ids,
    )
    producer_reports['roads'] = road_report
    if staged_roads_directory is not None:
        source_corrections.restore_applied_evidence(
            road_report.get('sourceCorrections')
        )
    staged_input_hashes['roads'] = road_hashes
    report['priorRoads'] = prior_roads_report
    (
        remaining_documents,
        remaining_report,
        remaining_hashes,
        prior_transit_report,
    ) = load_remaining_documents(
        staged_remaining_directory=staged_remaining_directory,
        pbf_path=pbf_path,
        expected_sha256=expected_sha256,
        reviewed_sources_directory=reviewed_sources_directory,
        prior_transit_document=prior_transit_document,
    )
    producer_reports['remaining'] = remaining_report
    staged_input_hashes['remaining'] = remaining_hashes
    report['priorTransit'] = prior_transit_report
    report['bridgeLinks'] = assign_bridge_links(
        road_document,
        remaining_documents['railways.geojson'],
        remaining_documents['bridges.geojson'],
        bridge_relation_members,
    )
    report['sourceCorrections'] = source_corrections.finalize()
    source_corrections.raise_if_stale()
    return {
        'reviewedSources': reviewed_sources,
        'approvedAddressOnlyStreetMappings': (
            approved_address_only_mappings
        ),
        'documents': {
            'surfaces': surface_documents,
            'entities': entity_documents,
            'roads': road_document,
            'remaining': remaining_documents,
        },
    }


def _record_reused_stages(report, stage_directories):
    report['reusedStages'] = [
        stage_name
        for stage_name, directory in stage_directories.items()
        if directory is not None
    ]


def _verify_stage_pbf_input(
    pbf_path,
    expected_sha256,
    staged_surface_directory,
    staged_roads_directory,
    staged_entity_directory,
    staged_remaining_directory,
    reviewed_restriction_ids,
    reviewed_sources_directory=None,
):
    if staged_roads_directory is None:
        _validate_reviewed_restriction_inventory(
            reviewed_restriction_ids,
            expected_sha256,
        )
    pbf_readers = [
        stage_name
        for stage_name, directory in (
            ('surfaces', staged_surface_directory),
            ('roads', staged_roads_directory),
            ('entities', staged_entity_directory),
            ('remaining', staged_remaining_directory),
        )
        if directory is None
    ]
    if (
        staged_roads_directory is not None
        and reviewed_sources_directory is not None
        and _reviewed_bridge_relation_ids(reviewed_sources_directory)
    ):
        pbf_readers.append('bridgeLinks')
    return _pbf_input_report(pbf_path, expected_sha256, pbf_readers)


def _attach_stage_error_report(error, report):
    if isinstance(error, CanonicalStageError):
        return
    pbf_input_report = getattr(error, 'pbf_input_report', None)
    if isinstance(pbf_input_report, dict):
        report['pbfInput'] = pbf_input_report
    producer_report = getattr(error, 'report', None)
    if isinstance(producer_report, dict) and producer_report:
        report['producerErrorReport'] = producer_report
    source_correction_report = getattr(
        error, 'source_corrections_report', None
    )
    if isinstance(source_correction_report, dict):
        report['sourceCorrections'] = source_correction_report
        report['blockers'] = [
            {
                'source': 'sourceCorrections',
                'details': blocker,
            }
            for blocker in source_correction_report['blockers']
        ]
    error.report = report


def run_stage(
    output_directory,
    pbf_path,
    expected_sha256,
    contracts_directory=None,
    reviewed_sources_directory=None,
    staged_surface_directory=None,
    staged_entity_directory=None,
    staged_remaining_directory=None,
    staged_roads_directory=None,
    green_exclusions=None,
    owner_fact_transfers=None,
    green_resolutions_path=None,
    explicit_address_bindings_path=None,
    prior_roads_document=None,
    prior_transit_document=None,
    reviewed_restriction_ids=None,
    detail_bbox=None,
    all_details=False,
    source_corrections_path=DEFAULT_SOURCE_CORRECTIONS_PATH,
):
    """Run the full 13-file canonical candidate stage."""
    contracts_directory = str(Path(contracts_directory or DEFAULT_CONTRACTS_DIRECTORY).resolve())
    reviewed_sources_directory = str(
        Path(reviewed_sources_directory or DEFAULT_REVIEWED_SOURCES).resolve()
    )
    report = {
        'format': 'cg-map canonical full-stage report v1',
        'contractsDirectory': contracts_directory,
        'reviewedSourcesDirectory': reviewed_sources_directory,
    }
    try:
        loaded_corrections = load_source_corrections(
            source_corrections_path
        )
        source_corrections = SourceCorrectionTracker(loaded_corrections)
        report['sourceCorrections'] = source_corrections.report()
        report['pbfInput'] = _verify_stage_pbf_input(
            pbf_path=pbf_path,
            expected_sha256=expected_sha256,
            staged_surface_directory=staged_surface_directory,
            staged_roads_directory=staged_roads_directory,
            staged_entity_directory=staged_entity_directory,
            staged_remaining_directory=staged_remaining_directory,
            reviewed_restriction_ids=reviewed_restriction_ids,
            reviewed_sources_directory=reviewed_sources_directory,
        )
        candidate_inputs = load_candidate_inputs(
            report=report,
            pbf_path=pbf_path,
            expected_sha256=expected_sha256,
            reviewed_sources_directory=reviewed_sources_directory,
            staged_surface_directory=staged_surface_directory,
            staged_roads_directory=staged_roads_directory,
            staged_entity_directory=staged_entity_directory,
            staged_remaining_directory=staged_remaining_directory,
            green_exclusions=green_exclusions,
            owner_fact_transfers=owner_fact_transfers,
            green_resolutions_path=green_resolutions_path,
            prior_roads_document=prior_roads_document,
            prior_transit_document=prior_transit_document,
            reviewed_restriction_ids=reviewed_restriction_ids,
            detail_bbox=detail_bbox,
            all_details=all_details,
            source_corrections=source_corrections,
        )
        _record_reused_stages(
            report,
            {
                'surfaces': staged_surface_directory,
                'roads': staged_roads_directory,
                'entities': staged_entity_directory,
                'remaining': staged_remaining_directory,
            },
        )
        documents = candidate_inputs['documents']
        written = write_candidate(
            output_directory=output_directory,
            surface_documents=documents['surfaces'],
            entity_documents=documents['entities'],
            road_document=documents['roads'],
            remaining_documents=documents['remaining'],
            report=report,
            contracts_directory=contracts_directory,
            reviewed_sources=candidate_inputs['reviewedSources'],
            road_collection_for_bindings=documents['roads'],
            explicit_address_bindings_path=explicit_address_bindings_path,
            approved_address_only_mappings=(
                candidate_inputs['approvedAddressOnlyStreetMappings']
            ),
        )
        return written, report
    except ValueError as error:
        _attach_stage_error_report(error, report)
        raise
