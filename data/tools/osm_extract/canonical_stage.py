"""Orchestrate a full 13-file canonical candidate stage from reviewed inputs.

This module invokes existing normalizers, applies explicit identity bindings,
validates the complete candidate with Data's shared validators, and writes
the stage transactionally only when validation passes.
"""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import tempfile
import uuid
from pathlib import Path

from ..canonical_geometry import validate_files
from .address_bindings import (
    apply_address_bindings,
    build_address_binding_report,
)
from .canonical_entities import normalize_reviewed_entities
from .canonical_import import (
    DEFAULT_CONTRACTS_DIRECTORY,
    DEFAULT_REVIEWED_SOURCES,
    SCHEMA_VALIDATION_SCRIPT,
    acquire_administrative,
    acquire_green_areas,
    acquire_physical_surface,
    build_canonical_candidates,
    collect_pbf_sources,
    make_source_report,
    pbf_coverage_extent,
    read_context_sources,
    _canonicalize_candidates,
    _feature_collection,
    _physical_memberships,
    _derived_identity,
    _assign_derived_memberships,
    _normalize_green_resolutions,
    _validate_raw_sources,
    _validate_shade_sources,
    _validate_unique_source_roles,
    _acquire_canonical_feature_groups,
    validate_canonical_candidates,
)
from .canonical_road_pbf import collect_road_sources
from .canonical_roads import (
    RoadNormalizationError,
    build_street_resolver,
    inspect_road_inventory,
    make_road_source_report,
    normalize_roads,
)
from .identity import content_version
from .remaining_domains import (
    load_provenance_documents,
    load_source_documents,
    normalize_remaining_domains,
    recover_pinned_osm_source,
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
STREET_ID_NAMESPACE = uuid.UUID('d8f4d7d2-6db4-4e56-9ed4-59b5d3d4f5a1')


class CanonicalStageError(ValueError):
    """A refused 13-file stage with a structured report."""

    def __init__(self, message, report=None):
        super().__init__(message)
        self.report = report or {}


def _json_text(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')) + '\n'


def _read_json(path):
    return json.loads(Path(path).read_text(encoding='utf-8'))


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
            temporary_path.write_text(text, encoding='utf-8')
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


def load_document(path):
    """Load a canonical JSON document from disk."""
    return _read_json(path)


def load_documents_from_directory(directory, filenames=CANONICAL_FILE_NAMES):
    """Load selected canonical documents from a directory."""
    root = Path(directory)
    documents = {}
    for filename in filenames:
        file_path = root / filename
        if file_path.is_file():
            documents[filename] = _read_json(file_path)
    return documents


def deterministic_local_street_id(source_way_ids):
    """Allocate a stable local street ID from exact source way memberships."""
    canonical_key = '\n'.join(sorted(source_way_ids))
    return f'local:{uuid.uuid5(STREET_ID_NAMESPACE, canonical_key)}'


def _street_group_memberships(group, indexes):
    """Build current raw source memberships for a road street group."""
    source_way_ids = (*group['sourceWayIds'], *group['topologyConnectorWayIds'])
    contributors = [indexes['roads'][way_id]['identity'] for way_id in source_way_ids]
    contributors.extend(
        indexes['road_node_identities'][f'node/{node_id}']['identity']
        for way_id in source_way_ids
        for node_id in set(indexes['roads'][way_id]['nodeIds'])
    )
    contributors.extend(relation['identity'] for relation in group['streetRelations'])
    memberships_by_id = {}
    for identity in contributors:
        for membership in identity.get('sourceMemberships', []):
            source_id = membership['sourceEntityId']
            version = membership['sourceEntityVersion']
            previous = memberships_by_id.get(source_id)
            if previous is not None and previous != version:
                raise ValueError(f'{source_id}: conflicting source versions in street group')
            memberships_by_id[source_id] = version
    return [
        {'sourceEntityId': source_id, 'sourceEntityVersion': memberships_by_id[source_id]}
        for source_id in sorted(memberships_by_id)
    ]


def allocate_initial_street_identities(road_sources, approved_street_mappings=None):
    """Create honest local street identities for required raw way groups."""
    from .canonical_roads import _source_indexes, _street_groups

    indexes = _source_indexes(road_sources)
    groups, _ = _street_groups(indexes, None, approved_street_mappings)
    assignments = {}
    for group in groups:
        if not group['hasCanonicalName'] or group['entityId'] is not None:
            continue
        source_way_ids = tuple(sorted(group['sourceWayIds']))
        entity_id = deterministic_local_street_id(source_way_ids)
        source_memberships = _street_group_memberships(group, indexes)
        assignments[source_way_ids] = {
            'entityId': entity_id,
            'entityVersion': content_version({
                'entityId': entity_id,
                'kind': 'street',
                'sourceMemberships': source_memberships,
            }),
            'sourceMemberships': source_memberships,
        }
    return assignments


def street_assignments_from_roads(road_sources, approved_street_mappings=None):
    """Build exact street identity assignments for current road source groups."""
    assignments = allocate_initial_street_identities(
        road_sources, approved_street_mappings=approved_street_mappings
    )
    inventory = inspect_road_inventory(
        road_sources,
        street_identity_assignments=assignments,
        approved_street_mappings=approved_street_mappings,
    )
    return assignments, inventory


def approved_street_mappings_from_roads(road_collection):
    """Extract stored street identities for reuse on subsequent imports."""
    mappings = []
    if not isinstance(road_collection, dict):
        return mappings
    for feature in road_collection.get('features', []):
        properties = feature.get('properties', {})
        if properties.get('kind') != 'street':
            continue
        entity_id = properties.get('entityId')
        memberships = properties.get('sourceMemberships')
        if not isinstance(entity_id, str) or not isinstance(memberships, list):
            continue
        mappings.append({
            'entityId': entity_id,
            'entityVersion': properties.get('entityVersion'),
            'sourceMemberships': memberships,
        })
    return mappings


def build_roads_document(
    road_sources,
    approved_street_mappings=None,
    street_identity_assignments=None,
):
    """Normalize roads and return the document, resolver inputs, and report."""
    if street_identity_assignments is None:
        street_identity_assignments = allocate_initial_street_identities(
            road_sources, approved_street_mappings=approved_street_mappings
        )
    road_collection = normalize_roads(
        road_sources,
        street_identity_assignments=street_identity_assignments,
        approved_street_mappings=approved_street_mappings,
    )
    inventory = inspect_road_inventory(
        road_sources,
        street_identity_assignments=street_identity_assignments,
        approved_street_mappings=approved_street_mappings,
    )
    road_report = make_road_source_report(road_sources, inventory)
    road_report['streetIdentityAssignments'] = {
        str(list(key)): value['entityId']
        for key, value in sorted(street_identity_assignments.items())
    }
    road_report['approvedStreetMappingsUsed'] = len(approved_street_mappings or [])
    return road_collection, road_report, street_identity_assignments


def load_or_reuse_surface_documents(
    staged_surface_directory=None,
    pbf_path=None,
    expected_sha256=None,
    context_path=None,
    green_exclusions=None,
    owner_fact_transfers=None,
    report=None,
):
    """Reuse staged admin/surface/green docs or build them from the pinned PBF."""
    if staged_surface_directory is not None:
        directory = Path(staged_surface_directory)
        documents = load_documents_from_directory(
            directory,
            ('administrative.geojson', 'surface.geojson', 'green-areas.geojson'),
        )
        missing = [
            name for name in (
                'administrative.geojson', 'surface.geojson', 'green-areas.geojson'
            ) if name not in documents
        ]
        if missing:
            raise ValueError(f'Staged surface directory missing: {missing}')
        source_report = {}
        report_path = directory / 'acquisition-report.json'
        if report_path.is_file():
            source_report = _read_json(report_path)
        return documents, source_report

    if pbf_path is None or expected_sha256 is None:
        raise ValueError('Surface stage requires staged directory or pinned PBF inputs')
    sources = collect_pbf_sources(pbf_path)
    context_sources = read_context_sources(context_path) if context_path else []
    coverage_extent = pbf_coverage_extent(pbf_path)
    stage_report = {}
    candidates = build_canonical_candidates(
        sources,
        coverage_extent,
        context_sources=context_sources,
        shade_sources=[],
        source_extent=coverage_extent,
        green_exclusions=green_exclusions,
        owner_fact_transfers=owner_fact_transfers,
        report=stage_report,
        validate_geometry=False,
    )
    source_report = make_source_report(sources, coverage_extent)
    source_report.update(stage_report)
    if report is not None:
        report['surfaceAcquisition'] = source_report
    documents = {
        'administrative.geojson': candidates['administrative'],
        'surface.geojson': candidates['surface'],
        'green-areas.geojson': candidates['green-areas'],
    }
    return documents, source_report


def load_or_reuse_remaining_documents(staged_remaining_directory=None, **kwargs):
    """Reuse staged remaining 6 docs or normalize them from reviewed sources."""
    if staged_remaining_directory is not None:
        directory = Path(staged_remaining_directory)
        filenames = (
            'relief.geojson', 'canyon-rims.geojson', 'bridges.geojson',
            'railways.geojson', 'transport-stops.geojson', 'transit-routes.json',
        )
        documents = load_documents_from_directory(directory, filenames)
        missing = [name for name in filenames if name not in documents]
        if missing:
            raise ValueError(f'Staged remaining directory missing: {missing}')
        report_path = directory / 'inventory-report.json'
        report = _read_json(report_path) if report_path.is_file() else {}
        return documents, report

    result = normalize_remaining_domains(**kwargs)
    return result['documents'], result['report']


def load_or_reuse_entity_documents(
    staged_entity_directory=None,
    reviewed_sources=None,
    raw_entities=None,
):
    """Reuse staged entity docs or normalize reviewed building/settlement/place sources."""
    if staged_entity_directory is not None:
        directory = Path(staged_entity_directory)
        filenames = ('buildings.geojson', 'settlements.geojson', 'places.geojson')
        documents = load_documents_from_directory(directory, filenames)
        missing = [name for name in filenames if name not in documents]
        if missing:
            raise ValueError(f'Staged entity directory missing: {missing}')
        report_path = directory / 'entity-normalization-report.json'
        report = _read_json(report_path) if report_path.is_file() else {}
        return documents, report

    if reviewed_sources is None or raw_entities is None:
        raise ValueError('Entity stage requires staged directory or reviewed sources and raw entities')
    return normalize_reviewed_entities(reviewed_sources, raw_entities)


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


def stage_full_candidate(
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
):
    """Validate and write the complete 13-file candidate stage transactionally."""
    documents = assemble_candidate_documents(
        surface_documents, entity_documents, road_document, remaining_documents
    )

    binding_report = {'applied': [], 'conflicts': [], 'summary': {'applied': 0, 'conflicts': 0, 'unresolved': 0}}
    address_report = {}
    road_for_bindings = road_collection_for_bindings or road_document
    if reviewed_sources is not None:
        binding_report = apply_address_bindings(
            documents,
            road_for_bindings,
            reviewed_sources,
            explicit_bindings_path=explicit_address_bindings_path,
        )
        address_report = build_address_binding_report(
            documents, reviewed_sources, binding_report, road_for_bindings
        )
        report['addressBindings'] = address_report

    validation = validate_full_candidate(documents, contracts_directory=contracts_directory)
    report['validation'] = validation
    report['isComplete'] = validation.get('passed') is True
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

    output_path = _ensure_empty_stage_directory(output_directory)
    file_texts = {name: _json_text(documents[name]) for name in CANONICAL_FILE_NAMES}
    report['stageOutputDirectory'] = str(output_path)
    file_texts['stage-report.json'] = _json_text(report)
    written = _write_transactional(output_path, file_texts)
    report['writtenFiles'] = written
    return written


def _load_json_arg(value):
    if value is None:
        return None
    path = Path(value)
    if path.is_file():
        return _read_json(path)
    return json.loads(value)


def _load_reviewed_sources(sources_directory):
    directory = Path(sources_directory)
    names = [
        'buildings.geojson', 'building-labels.geojson', 'building-entrances.geojson',
        'settlements.geojson', 'settlement-areas.geojson', 'places.geojson',
        'land.geojson', 'water.geojson', 'protected-areas.geojson',
        'municipalities.geojson', 'contours.geojson', 'summits.geojson',
        'canyon-rims.geojson', 'bridges.geojson', 'railways.geojson',
        'transport-stops.geojson', 'transit-routes.json', 'transit-network.json',
    ]
    sources = {}
    for name in names:
        file_path = directory / name
        if file_path.is_file():
            sources[name] = _read_json(file_path)
    return sources


def _collect_entity_raw_entities(pbf_path, reviewed_sources):
    from .canonical_entities import collect_reviewed_pbf_inventory
    inventory = {}
    for filename, document in reviewed_sources.items():
        if not isinstance(document, dict):
            continue
        for feature in document.get('features', []):
            properties = feature.get('properties', {})
            entity_id = properties.get('entityId')
            if isinstance(entity_id, str):
                inventory.setdefault(filename, set()).add(entity_id)
    # also collect geometry for place owners and audited refs as normalizer expects
    geometry_ids = set()
    for filename in ('places.geojson', 'buildings.geojson'):
        for feature in reviewed_sources.get(filename, {}).get('features', []):
            entity_id = feature.get('properties', {}).get('entityId')
            if isinstance(entity_id, str):
                geometry_ids.add(entity_id)
    return collect_reviewed_pbf_inventory(pbf_path, inventory, geometry_ids=geometry_ids)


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
    explicit_address_bindings_path=None,
    approved_street_mappings_path=None,
    reviewed_restriction_ids=None,
    detail_bbox=None,
    all_details=False,
):
    """Run the full 13-file canonical candidate stage."""
    contracts_directory = str(Path(contracts_directory or DEFAULT_CONTRACTS_DIRECTORY).resolve())
    reviewed_sources_directory = str(
        Path(reviewed_sources_directory or DEFAULT_REVIEWED_SOURCES).resolve()
    )
    report = {
        'format': 'cg-map canonical full-stage report v1',
        'pbfPath': str(Path(pbf_path).resolve()) if pbf_path else None,
        'expectedSha256': expected_sha256,
        'contractsDirectory': contracts_directory,
        'reviewedSourcesDirectory': reviewed_sources_directory,
    }

    reviewed_sources = _load_reviewed_sources(reviewed_sources_directory)
    report['reviewedSourceFiles'] = sorted(reviewed_sources.keys())

    # Surface/admin/green (3 docs)
    green_exclusions_data = green_exclusions or []
    owner_transfers_data = owner_fact_transfers or {}
    if isinstance(green_exclusions_data, dict):
        owner_transfers_data = green_exclusions_data.get('ownerFactTransfers', owner_transfers_data)
        green_exclusions_data = green_exclusions_data.get('greenExclusions', [])
    if isinstance(owner_transfers_data, dict) and 'ownerFactTransfers' in owner_transfers_data:
        green_exclusions_data = owner_transfers_data.get('greenExclusions', green_exclusions_data)
        owner_transfers_data = owner_transfers_data.get('ownerFactTransfers', {})
    surface_documents, surface_report = load_or_reuse_surface_documents(
        staged_surface_directory=staged_surface_directory,
        pbf_path=pbf_path,
        expected_sha256=expected_sha256,
        green_exclusions=green_exclusions_data,
        owner_fact_transfers=owner_transfers_data,
        report=report,
    )
    report['surfaceReport'] = {
        'reused': staged_surface_directory is not None,
        'documentCounts': {
            name: len(surface_documents[name].get('features', []))
            for name in ('administrative.geojson', 'surface.geojson', 'green-areas.geojson')
        },
    }

    # Roads (1 doc)
    approved_mappings = []
    if approved_street_mappings_path:
        approved_mappings = _load_json_arg(approved_street_mappings_path)
        if isinstance(approved_mappings, dict) and 'approvedStreetMappings' in approved_mappings:
            approved_mappings = approved_mappings['approvedStreetMappings']
    if staged_roads_directory is not None:
        road_docs = load_documents_from_directory(Path(staged_roads_directory), ('roads.geojson',))
        if 'roads.geojson' not in road_docs:
            raise ValueError('Staged roads directory missing roads.geojson')
        road_document = road_docs['roads.geojson']
        road_report = _read_json(Path(staged_roads_directory) / 'acquisition-report.json') if (Path(staged_roads_directory) / 'acquisition-report.json').is_file() else {}
    else:
        if reviewed_restriction_ids is None:
            # derive from PBF collection by collecting sources; caller should pass explicit IDs
            reviewed_restriction_ids = []
        from .canonical_road_pbf import DETAIL_BBOX
        road_sources = collect_road_sources(
            pbf_path,
            expected_sha256=expected_sha256,
            reviewed_restriction_ids=reviewed_restriction_ids,
            detail_bbox=detail_bbox or DETAIL_BBOX,
            all_details=all_details,
        )
        assignments, inventory = street_assignments_from_roads(
            road_sources, approved_street_mappings=approved_mappings
        )
        road_document, road_report, assignments = build_roads_document(
            road_sources,
            approved_street_mappings=approved_mappings,
            street_identity_assignments=assignments,
        )
        report['roadInventory'] = {
            'isComplete': inventory.get('isComplete'),
            'counts': inventory.get('counts'),
            'requiredStreetIdentities': len(inventory.get('requiredStreetIdentities', [])),
            'ambiguousSourceGroups': len(inventory.get('ambiguousSourceGroups', [])),
        }
    report['roadReport'] = {
        'reused': staged_roads_directory is not None,
        'featureCount': len(road_document.get('features', [])),
    }

    # Entities (3 docs)
    entity_documents, entity_report = load_or_reuse_entity_documents(
        staged_entity_directory=staged_entity_directory,
        reviewed_sources=reviewed_sources if staged_entity_directory is None else None,
        raw_entities=_collect_entity_raw_entities(pbf_path, reviewed_sources) if staged_entity_directory is None else None,
    )
    report['entityReport'] = {
        'reused': staged_entity_directory is not None,
        'conflictCount': len(entity_report.get('conflicts', [])),
        'documentCounts': {
            name: len(entity_documents[name].get('features', []))
            for name in ('buildings.geojson', 'settlements.geojson', 'places.geojson')
            if name in entity_documents
        },
    }

    # Remaining (6 docs)
    if staged_remaining_directory is not None:
        remaining_documents, remaining_report = load_or_reuse_remaining_documents(
            staged_remaining_directory=staged_remaining_directory
        )
    else:
        source_paths = {k: str(Path(reviewed_sources_directory) / v) for k, v in {
            'contours': 'contours.geojson',
            'summits': 'summits.geojson',
            'canyonRims': 'canyon-rims.geojson',
            'bridges': 'bridges.geojson',
            'railways': 'railways.geojson',
            'transportStops': 'transport-stops.geojson',
            'transitRoutes': 'transit-routes.json',
            'transitNetwork': 'transit-network.json',
        }.items()}
        sources, input_inventory = load_source_documents(source_paths)
        remaining_documents, remaining_report = load_or_reuse_remaining_documents(
            sources=sources,
            input_inventory=input_inventory,
            owner_fact_transfers=owner_transfers_data or None,
        )
    report['remainingReport'] = {
        'reused': staged_remaining_directory is not None,
        'documentCounts': {
            name: (
                len(remaining_documents[name].get('features', []))
                if isinstance(remaining_documents[name], dict) and 'features' in remaining_documents[name]
                else {k: len(v) for k, v in remaining_documents[name].items() if isinstance(v, list)}
            )
            for name in (
                'relief.geojson', 'canyon-rims.geojson', 'bridges.geojson',
                'railways.geojson', 'transport-stops.geojson', 'transit-routes.json'
            ) if name in remaining_documents
        },
    }

    written = stage_full_candidate(
        output_directory=output_directory,
        surface_documents=surface_documents,
        entity_documents=entity_documents,
        road_document=road_document,
        remaining_documents=remaining_documents,
        report=report,
        contracts_directory=contracts_directory,
        reviewed_sources=reviewed_sources,
        road_collection_for_bindings=road_document,
        explicit_address_bindings_path=explicit_address_bindings_path,
    )
    return written, report
