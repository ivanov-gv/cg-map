"""Stage-only PBF acquisition for independent canonical surface documents."""

import argparse
import hashlib
import json
import math
import os
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

from shapely.geometry import box, mapping, shape

from ..canonical_geometry import validate_files
from .canonical_pbf import (
    SOURCE_COLLECTIONS,
    WATER_AREA_KINDS,
    WATER_LINE_KINDS,
    collect_pbf_sources,
    pbf_coverage_extent,
    read_context_sources,
)
from .canonical_surfaces import (
    _water_area_rule,
    GREEN_KINDS,
    acquire_administrative,
    acquire_green_areas,
    acquire_physical_surface,
    attach_green_area_label_lines,
    attach_surface_label_points,
    derive_green_area_shades,
)
from .geometry import rounded_geometry
from .identity import content_version, feature_content_version
from .canonical_waterways import normalize_waterways

REPOSITORY_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_REVIEWED_SOURCES = REPOSITORY_ROOT / 'data/sources'
DEFAULT_CONTEXT_SOURCES = DEFAULT_REVIEWED_SOURCES / 'context-countries.geojson'
DEFAULT_GREEN_RESOLUTIONS = DEFAULT_REVIEWED_SOURCES / 'green-resolutions.json'
DEFAULT_CONTRACTS_DIRECTORY = REPOSITORY_ROOT / 'packages/contracts'
DOCUMENT_FILES = {
    'administrative': 'administrative.geojson',
    'surface': 'surface.geojson',
    'green-areas': 'green-areas.geojson',
}
SCHEMA_VALIDATION_SCRIPT = r"""
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const payload = JSON.parse(readFileSync(0, 'utf8'));
const {pendingModel} = await import(pathToFileURL(payload.validatorPath).href);
const model = pendingModel(payload.contractsDirectory);
const failures = [];

for (const [filename, document] of Object.entries(payload.documents)) {
  const registeredSchema = model.canonicalSchemas.get(filename);
  if (registeredSchema === undefined) {
    failures.push(`${filename}: no schema registered in canonical v6`);
    continue;
  }
  const validate = model.ajv.getSchema(registeredSchema.schemaId)
    ?? model.ajv.compile(registeredSchema.schema);
  if (validate(document)) continue;
  const issues = (validate.errors ?? []).map(error => {
    const featureIndex = error.instancePath.match(/^\/features\/(\d+)/)?.[1];
    const feature = featureIndex === undefined
      ? undefined
      : document.features[Number(featureIndex)];
    return {
      path: error.instancePath || '/',
      message: error.message,
      entityId: feature?.properties?.entityId,
    };
  });
  failures.push({file: filename, issues});
}

const result = {
  passed: failures.length === 0,
  files: Object.keys(payload.documents).sort(),
  failures,
};
console.log(JSON.stringify(result));
if (!result.passed) process.exitCode = 1;
"""


class CanonicalStageError(ValueError):
    """A refused stage carrying source counts and geometry diagnostics."""

    def __init__(self, message, report):
        super().__init__(message)
        self.report = report


FEATURE_IDENTITY_PROPERTIES = frozenset({
    'kind', 'entityId', 'entityVersion', 'entityPart', 'sourceMemberships',
})
POI_ROLE_PROPERTIES = frozenset({
    'amenity', 'shop', 'tourism', 'historic', 'craft', 'office',
    'healthcare', 'man_made', 'leisure',
})
# The green schema forbids only these exact kind/role combinations.
FORBIDDEN_GREEN_KIND_LEISURE_PAIRS = frozenset({
    ('park', 'park'),
    ('garden', 'garden'),
    ('playground', 'playground'),
})
COMMON_SOURCE_PROPERTIES = frozenset({
    'name', 'name:en', 'name:sr-Latn', 'phone', 'website', 'email',
    'opening_hours', 'wheelchair', 'level', 'cuisine', 'wikidata',
    'wikipedia',
})
SURFACE_SOURCE_PROPERTIES = (
    COMMON_SOURCE_PROPERTIES
    | POI_ROLE_PROPERTIES
    | frozenset({
        'addr:streetEntityId', 'addr:housenumber', 'intermittent', 'tunnel',
        'labelPoint', 'riverEntityId',
    })
)
GREEN_SOURCE_PROPERTIES = COMMON_SOURCE_PROPERTIES | POI_ROLE_PROPERTIES
CANONICAL_PROPERTIES_BY_GROUP = {
    'administrative': FEATURE_IDENTITY_PROPERTIES | frozenset({
        'name', 'name:en', 'ISO3166-2', 'population', 'labelPoint',
    }),
    'surface': FEATURE_IDENTITY_PROPERTIES | SURFACE_SOURCE_PROPERTIES,
    'green-areas': FEATURE_IDENTITY_PROPERTIES | GREEN_SOURCE_PROPERTIES | {
        'greenAreaEntityId', 'labelLine', 'osmTag',
    },
}
SOURCE_TAG_PROPERTIES = {
    'administrative': frozenset({
        'name', 'name:en', 'ISO3166-2', 'population',
    }),
    'surface': SURFACE_SOURCE_PROPERTIES,
    'green-areas': GREEN_SOURCE_PROPERTIES,
}
ROLE_FACT_PROPERTIES = POI_ROLE_PROPERTIES
SOURCE_REPORT_NAMES = {
    'country_sources': 'country',
    'municipality_sources': 'municipality',
    'coastline_sources': 'coastline',
    'water_area_sources': 'water_area',
    'water_line_sources': 'water_line',
    'green_area_sources': 'green_area',
    'protected_area_sources': 'protected_area',
}


def build_canonical_candidates(
    sources,
    coverage_extent,
    context_sources=None,
    shade_sources=None,
    source_extent=None,
    administrative_annotations=None,
    green_exclusions=None,
    owner_fact_transfers=None,
    report=None,
    validate_geometry=True,
    expected_pbf_sha256=None,
    expected_pbf_replication_timestamp=None,
    resolution_pbf_sha256=None,
    resolution_pbf_replication_timestamp=None,
    reviewed_country_geometry=None,
    inland_sources=None,
    label_line_seeds=None,
    label_point_seeds=None,
    slope_features=None,
):
    """Group raw source records into three independently validated documents."""
    _validate_raw_sources(sources)
    context_sources = [] if context_sources is None else context_sources
    inland_sources = [] if inland_sources is None else inland_sources
    shade_sources = [] if shade_sources is None else shade_sources
    if not isinstance(context_sources, list):
        raise ValueError('Natural Earth context sources must be a list')
    if not isinstance(shade_sources, list):
        raise ValueError('Explicit shade sources must be a list')
    source_extent = (
        coverage_extent if source_extent is None else source_extent
    )
    green_exclusions = [] if green_exclusions is None else green_exclusions
    owner_fact_transfers = (
        {} if owner_fact_transfers is None else owner_fact_transfers
    )
    green_exclusions, owner_fact_transfers = _normalize_green_resolutions(
        sources,
        green_exclusions,
        owner_fact_transfers,
        expected_pbf_sha256=expected_pbf_sha256,
        expected_pbf_replication_timestamp=(
            expected_pbf_replication_timestamp
        ),
        resolution_pbf_sha256=resolution_pbf_sha256,
        resolution_pbf_replication_timestamp=(
            resolution_pbf_replication_timestamp
        ),
    )
    _validate_shade_sources(shade_sources)
    _validate_unique_source_roles(sources, shade_sources)

    feature_groups = _acquire_canonical_feature_groups(
        sources,
        coverage_extent,
        source_extent,
        administrative_annotations,
        shade_sources,
        green_exclusions,
        context_sources,
        reviewed_country_geometry,
        inland_sources,
        label_line_seeds,
        label_point_seeds,
        slope_features,
        report,
    )
    candidates = {
        'administrative': _feature_collection(feature_groups['administrative']),
        'surface': _feature_collection(
            feature_groups['surface'], coverage_extent
        ),
        'green-areas': _feature_collection(feature_groups['green-areas']),
    }
    precision_fallback_ids = _canonicalize_candidates(
        candidates, sources, shade_sources, [*context_sources, *inland_sources]
    )
    if report is not None:
        report['geometryPrecisionFallbacks'] = precision_fallback_ids
        report['surfacePrecisionGridFeatures'] = [
            feature['properties']['entityId']
            for feature in candidates['surface']['features']
            if feature['geometry']['type'] in ('Polygon', 'MultiPolygon')
        ]
        report['surfaceInlandLand'] = [
            source['identity']['entityId'] for source in inland_sources
        ]
    validate_canonical_candidates(
        candidates, coverage_extent, validate_geometry=validate_geometry
    )
    return candidates


def _validate_shade_sources(shade_sources):
    """Require explicit shade sources to name an existing owner ID."""
    for source in shade_sources:
        _validate_source_record(source, 'shade_sources')
        owner_id = source.get('owner_id')
        if not isinstance(owner_id, str) or not owner_id.strip():
            raise ValueError(
                f"{source['identity']['entityId']}: explicit shade has no owner"
            )


def _acquire_canonical_feature_groups(
    sources,
    coverage_extent,
    source_extent,
    administrative_annotations,
    shade_sources,
    green_exclusions,
    context_sources,
    reviewed_country_geometry,
    inland_sources,
    label_line_seeds,
    label_point_seeds,
    slope_features,
    report,
):
    """Acquire independent administrative, physical, and green features."""
    surface_features, label_point_report = _acquire_surface_features(
        sources, coverage_extent, context_sources, reviewed_country_geometry,
        inland_sources,
        label_point_seeds,
    )
    surface_features, waterway_report = normalize_waterways(
        surface_features, sources.get('waterway_relations', [])
    )
    administrative_features = acquire_administrative(
        sources['country_sources'],
        sources['municipality_sources'],
        source_extent,
        administrative_annotations,
    )
    green_features = _acquire_selected_green_features(
        sources,
        source_extent,
        shade_sources,
        green_exclusions,
        label_line_seeds,
        slope_features,
        report,
    )
    if report is not None and label_point_report is not None:
        report['surfaceLabelPoints'] = label_point_report
    if report is not None:
        report['waterways'] = waterway_report
    return {
        'administrative': administrative_features,
        'surface': surface_features,
        'green-areas': green_features,
    }


def _acquire_surface_features(
    sources, coverage_extent, context_sources, reviewed_country_geometry,
    inland_sources, label_point_seeds=None,
):
    """Build the physical partition from reviewed land and water sources."""
    land_inputs = [
        *sources['country_sources'], *sources['water_area_sources'],
    ]
    land_memberships = _memberships_for_sources([
        source for source in land_inputs
        if _intersects_extent(source['geometry'], coverage_extent)
    ])
    sea_memberships = _memberships_for_sources([
        source for source in [*land_inputs, *context_sources, *inland_sources]
        if _intersects_extent(source['geometry'], coverage_extent)
    ])
    derived_identities = {
        'land': _derived_identity('derived:land', 'land', land_memberships),
        'ocean': _derived_identity('derived:ocean', 'sea', sea_memberships),
    }
    surface_countries = sources['country_sources']
    if reviewed_country_geometry is not None:
        if len(surface_countries) != 1:
            raise ValueError('Expected one source country for reviewed land')
        surface_countries = [{
            **surface_countries[0], 'geometry': reviewed_country_geometry,
        }]
    surface_features = acquire_physical_surface(
        sources['water_area_sources'],
        sources['water_line_sources'],
        coverage_extent,
        derived_identities,
        country_sources=surface_countries,
        context_sources=context_sources,
        inland_sources=inland_sources,
    )
    if label_point_seeds is not None:
        surface_features, label_report = attach_surface_label_points(
            surface_features, label_point_seeds
        )
    else:
        label_report = None
    return surface_features, label_report


def _acquire_selected_green_features(
    sources,
    source_extent,
    shade_sources,
    green_exclusions,
    label_line_seeds=None,
    slope_features=None,
    report=None,
):
    """Acquire green owners after applying the reviewed exclusions."""
    excluded_green_ids = {
        resolution['entityId'] for resolution in green_exclusions
    }
    selected_green_sources = [
        source for source in sources['green_area_sources']
        if source['identity']['entityId'] not in excluded_green_ids
    ]
    acquired_features = acquire_green_areas(
        selected_green_sources,
        sources['protected_area_sources'],
        shade_sources,
        source_extent,
    )
    owner_features = [
        feature for feature in acquired_features
        if 'ownerId' not in feature['properties']
    ]
    explicit_shade_features = [
        feature for feature in acquired_features
        if 'ownerId' in feature['properties']
    ]
    if label_line_seeds is not None:
        owner_features, label_report = attach_green_area_label_lines(
            owner_features, label_line_seeds
        )
        if report is not None:
            report['greenAreaLabelLines'] = label_report
    generated_shades = []
    if slope_features is not None:
        for owner in owner_features:
            owner['geometry'], _ = _round_valid_geometry(
                owner['geometry'], owner['properties']['entityId']
            )
        generated_shades, shade_report = derive_green_area_shades(
            owner_features, slope_features
        )
        if report is not None:
            report['greenAreaShades'] = shade_report
    green_features = [
        *owner_features, *explicit_shade_features, *generated_shades,
    ]
    if not green_features:
        raise ValueError('No supported green-area source geometry was collected')

    return green_features


def read_reviewed_source_selection(reviewed_sources_directory):
    """Read exact source IDs, versions, labels, and retired copies."""
    source_directory = Path(reviewed_sources_directory)
    current_files = {
        'land': 'land.geojson',
        'water': 'water.geojson',
        'municipalities': 'municipalities.geojson',
        'protected': 'protected-areas.geojson',
    }
    reviewed_documents = {
        name: _read_reviewed_collection(source_directory / filename, filename)
        for name, filename in current_files.items()
    }
    reviewed_selection = {
        collection_name: {} for collection_name in SOURCE_COLLECTIONS
    }
    annotations_by_entity_id = {}
    retirements = {
        'context': [],
        'generatedOcean': [],
        'coastlineFeatureCopies': [],
        'unassignedWater': [],
    }
    _select_reviewed_land(
        reviewed_documents['land'], reviewed_selection, retirements
    )
    _select_reviewed_municipalities(
        reviewed_documents['municipalities'],
        reviewed_selection,
        annotations_by_entity_id,
        retirements,
    )
    _select_reviewed_water(
        reviewed_documents['water'], reviewed_selection, retirements
    )
    _select_reviewed_protected_areas(
        reviewed_documents['protected'], reviewed_selection
    )

    for collection_name, source_ids in reviewed_selection.items():
        if not source_ids:
            raise ValueError(
                f'{collection_name}: reviewed source selection is empty'
            )

    reviewed_source_files = [
        {
            'file': filename,
            'sha256': _sha256_file(source_directory / filename),
        }
        for filename in current_files.values()
    ]
    return {
        'collections': reviewed_selection,
        'administrativeAnnotations': annotations_by_entity_id,
        'retirements': retirements,
        'reviewedSourceFiles': reviewed_source_files,
    }


def select_reviewed_surface_inputs(
    raw_sources,
    context_sources,
    reviewed_sources_directory,
    reviewed=None,
):
    """Select reviewed surface inputs while retaining shared context sources."""
    if reviewed is None:
        reviewed = read_reviewed_source_selection(reviewed_sources_directory)
    sources, selection_report = select_reviewed_sources(
        raw_sources, reviewed['collections']
    )
    return sources, context_sources, selection_report, reviewed


def _select_reviewed_land(collection, selection, retirements):
    """Separate reviewed countries, green areas, and context copies."""
    for feature in collection['features']:
        properties = _reviewed_properties(feature, 'land.geojson')
        kind = properties.get('kind')
        if kind == 'country':
            collection_name = 'country_sources'
        elif kind == 'context':
            retirements['context'].append({
                **_reviewed_identity(properties),
                'supersededBy': 'context-countries.geojson',
            })
            continue
        else:
            collection_name = 'green_area_sources'
        _add_reviewed_identity(
            selection[collection_name], properties, collection_name
        )


def _select_reviewed_municipalities(
    collection,
    selection,
    annotations_by_entity_id,
    retirements,
):
    """Select municipality sources and preserve their reviewed labels."""
    for feature in collection['features']:
        properties = _reviewed_properties(feature, 'municipalities.geojson')
        kind = properties.get('kind')
        if kind == 'unassigned-water':
            retirements['unassignedWater'].append(
                _reviewed_identity(properties)
            )
            continue
        if kind != 'municipality':
            raise ValueError(
                f"{properties.get('entityId', 'unknown')}: unsupported "
                'reviewed municipality kind'
            )
        _add_reviewed_identity(
            selection['municipality_sources'],
            properties,
            'municipality_sources',
        )
        label_point = properties.get('labelPoint')
        if label_point is not None:
            annotations_by_entity_id[properties['entityId']] = {
                'labelPoint': label_point,
            }


def _select_reviewed_water(collection, selection, retirements):
    """Select raw water/coast sources and record duplicate source copies."""
    for feature in collection['features']:
        properties = _reviewed_properties(feature, 'water.geojson')
        kind = properties.get('kind')
        if kind == 'ocean':
            retirements['generatedOcean'].append(
                _reviewed_identity(properties)
            )
            continue
        if kind == 'coastline':
            collection_name = 'coastline_sources'
            retirements['coastlineFeatureCopies'].append(
                _reviewed_identity(properties)
            )
        else:
            collection_name = _water_collection_for_geometry(feature)
        _add_reviewed_identity(
            selection[collection_name], properties, collection_name
        )


def _select_reviewed_protected_areas(collection, selection):
    """Select current named protected-area source identities."""
    for feature in collection['features']:
        properties = _reviewed_properties(feature, 'protected-areas.geojson')
        if properties.get('kind') != 'protected-area':
            raise ValueError(
                f"{properties.get('entityId', 'unknown')}: unsupported "
                'reviewed protected-area kind'
            )
        _add_reviewed_identity(
            selection['protected_area_sources'],
            properties,
            'protected_area_sources',
        )


def _read_reviewed_collection(path, filename):
    """Read one current reviewed GeoJSON source collection."""
    collection = json.loads(path.read_text(encoding='utf-8'))
    if not isinstance(collection, dict):
        raise ValueError(f'{filename}: reviewed collection must be an object')
    if collection.get('type') != 'FeatureCollection':
        raise ValueError(f'{filename}: reviewed source is not a FeatureCollection')
    if not isinstance(collection.get('features'), list):
        raise ValueError(f'{filename}: reviewed features must be a list')
    return collection


def read_green_area_label_line_seed(path):
    """Read reviewed label lines keyed by their canonical green-area IDs."""
    payload = json.loads(path.read_text(encoding='utf-8'))
    if not isinstance(payload, dict):
        raise ValueError('Green-area label-line seed must be an object')
    if payload.get('format') != 'cg-map/green-area-label-lines/v1':
        raise ValueError('Green-area label-line seed has an unsupported format')
    derivation = payload.get('derivedFrom')
    if not isinstance(derivation, dict):
        raise ValueError('Green-area label-line seed has no derivation provenance')
    if derivation.get('rule') != (
        'greenAreaLabelLines from data/tools/green-area-labels.mjs'
    ):
        raise ValueError('Green-area label-line seed has an unsupported derivation rule')
    stage_document = derivation.get('stageDocument')
    if (
        not isinstance(stage_document, dict)
        or stage_document.get('file') != 'green-areas.geojson'
        or not isinstance(stage_document.get('sha256'), str)
        or len(stage_document['sha256']) != 64
        or any(character not in '0123456789abcdef' for character in stage_document['sha256'])
    ):
        raise ValueError('Green-area label-line seed has invalid stage document provenance')
    if derivation.get('greenKinds') != list(GREEN_KINDS):
        raise ValueError('Green-area label-line seed kinds are stale')
    placements = payload.get('ownerPlacements')
    if not isinstance(placements, list):
        raise ValueError('Green-area label-line seed ownerPlacements must be a list')
    for placement in placements:
        if not isinstance(placement, dict):
            raise ValueError('Green-area label-line placement must be an object')
        entity_id = placement.get('entityId')
        if not isinstance(entity_id, str) or not entity_id.strip():
            raise ValueError('Green-area label-line placement has no entityId')
    return placements


def read_surface_label_point_seed(path):
    """Read reviewed still-water label points keyed by canonical owner ID."""
    payload = json.loads(path.read_text(encoding='utf-8'))
    if not isinstance(payload, dict):
        raise ValueError('Surface label-point seed must be an object')
    if payload.get('format') != 'cg-map/surface-label-points/v1':
        raise ValueError('Surface label-point seed has an unsupported format')
    stage_document = payload.get('derivedFrom', {}).get('stageDocument')
    if (
        not isinstance(stage_document, dict)
        or stage_document.get('file') != 'surface.geojson'
        or not isinstance(stage_document.get('sha256'), str)
        or len(stage_document['sha256']) != 64
    ):
        raise ValueError('Surface label-point seed has invalid stage document provenance')
    placements = payload.get('ownerPlacements')
    if not isinstance(placements, list):
        raise ValueError('Surface label-point seed ownerPlacements must be a list')
    return placements


def _reviewed_properties(feature, filename):
    """Require identity-bearing feature properties in a reviewed collection."""
    if not isinstance(feature, dict) or feature.get('type') != 'Feature':
        raise ValueError(f'{filename}: reviewed record is not a Feature')
    properties = feature.get('properties')
    if not isinstance(properties, dict):
        raise ValueError(f'{filename}: reviewed feature has no properties')
    return properties


def _reviewed_identity(properties):
    """Keep the identity and kind needed to explain a retired map copy."""
    return {
        name: properties[name]
        for name in ('entityId', 'entityVersion', 'kind')
        if name in properties
    }


def _add_reviewed_identity(selection, properties, collection_name):
    """Record one exact reviewed identity without changing its version."""
    entity_id = properties.get('entityId')
    version = properties.get('entityVersion')
    if not isinstance(entity_id, str) or not entity_id.strip():
        raise ValueError(f'{collection_name}: reviewed source has no entityId')
    if not _valid_version(version):
        raise ValueError(f'{entity_id}: reviewed source has no valid version')
    existing_version = selection.get(entity_id)
    if existing_version is not None and existing_version != version:
        raise ValueError(f'{entity_id}: reviewed source has conflicting versions')
    selection[entity_id] = version


def _water_collection_for_geometry(feature):
    """Select water areas or lines from the reviewed source geometry type."""
    geometry = feature.get('geometry')
    geometry_type = geometry.get('type') if isinstance(geometry, dict) else None
    if geometry_type in ('Polygon', 'MultiPolygon'):
        return 'water_area_sources'
    if geometry_type in ('LineString', 'MultiLineString'):
        return 'water_line_sources'
    entity_id = feature.get('properties', {}).get('entityId', 'unknown')
    raise ValueError(f'{entity_id}: reviewed water geometry has unsupported type')


def select_reviewed_sources(sources, reviewed_selection):
    """Keep only exact reviewed IDs at their recorded PBF versions."""
    if not isinstance(reviewed_selection, dict):
        raise ValueError('Reviewed source selection must be a mapping')
    missing_collections = set(SOURCE_COLLECTIONS) - set(reviewed_selection)
    if missing_collections:
        missing_names = ', '.join(sorted(missing_collections))
        raise ValueError(f'Reviewed source selection is missing: {missing_names}')

    raw_counts = {
        name: len(sources.get(name, [])) for name in SOURCE_COLLECTIONS
    }
    selected_sources = {
        name: _select_reviewed_collection(
            sources, name, reviewed_selection[name]
        )
        for name in SOURCE_COLLECTIONS
    }
    selected_waterway_ids = {
        source['identity']['entityId']
        for source in selected_sources['water_line_sources']
    }
    selected_sources['waterway_relations'] = [
        relation for relation in sources.get('waterway_relations', [])
        if any(f'way/{way_id}' in selected_waterway_ids for way_id in relation.get('wayIds', []))
    ]
    selected_ids = {
        entity_id
        for expected in reviewed_selection.values()
        for entity_id in expected
    }
    problems = _select_reviewed_problems(sources, selected_ids)
    selected_sources.update(problems)
    selection_report = _reviewed_selection_report(
        sources, reviewed_selection, selected_sources, raw_counts
    )
    return selected_sources, selection_report


def _select_reviewed_collection(sources, collection_name, expected):
    """Find every reviewed ID once and require its exact recorded version."""
    if not isinstance(expected, dict):
        raise ValueError(f'{collection_name}: reviewed identities must be a mapping')

    selected = []
    records = sources.get(collection_name, [])
    for entity_id, expected_version in sorted(expected.items()):
        matches = [
            source for source in records
            if source.get('identity', {}).get('entityId') == entity_id
        ]
        if len(matches) > 1:
            raise ValueError(
                f'{entity_id}: ambiguous {collection_name} source selection'
            )
        if not matches:
            _raise_missing_reviewed_source(entity_id, collection_name, sources)
        source = matches[0]
        actual_version = source['identity'].get('entityVersion')
        if actual_version != expected_version:
            raise ValueError(
                f'{entity_id}: version mismatch in {collection_name}; '
                f'reviewed {expected_version}, pinned PBF {actual_version}'
            )
        selected.append(source)
    return selected


def _select_reviewed_problems(sources, selected_ids):
    """Keep collector diagnostics only when they concern a reviewed source."""
    return {
        problem_name: [
            problem for problem in sources.get(problem_name, [])
            if problem.get('entityId') in selected_ids
        ]
        for problem_name in ('geometry_problems', 'classification_problems')
    }


def _reviewed_selection_report(sources, reviewed_selection, selected, raw_counts):
    """Summarize selected and intentionally ignored PBF records."""
    geometry_problems = sources.get('geometry_problems', [])
    classification_problems = sources.get('classification_problems', [])
    return {
        'rawCollectedCounts': raw_counts,
        'expectedCounts': {
            name: len(expected) for name, expected in reviewed_selection.items()
        },
        'selectedCounts': {
            name: len(selected[name]) for name in SOURCE_COLLECTIONS
        },
        'unselectedCounts': {
            name: raw_counts[name] - len(selected[name])
            for name in SOURCE_COLLECTIONS
        },
        'ignoredGeometryProblemCount': len(geometry_problems)
        - len(selected['geometry_problems']),
        'ignoredClassificationProblemCount': len(classification_problems)
        - len(selected['classification_problems']),
    }


def _raise_missing_reviewed_source(
    entity_id,
    collection_name,
    sources,
):
    """Explain whether a missing reviewed ID was collected under another role."""
    for other_collection in SOURCE_COLLECTIONS:
        if other_collection == collection_name:
            continue
        other_records = sources.get(other_collection, [])
        if any(
            source.get('identity', {}).get('entityId') == entity_id
            for source in other_records
        ):
            raise ValueError(
                f'{entity_id}: reviewed source belongs to '
                f'{other_collection}, not {collection_name}'
            )
    problems = [
        problem
        for problem in [
            *sources.get('geometry_problems', []),
            *sources.get('classification_problems', []),
        ]
        if problem.get('entityId') == entity_id
    ]
    if problems:
        message = problems[0].get('message', 'source acquisition failed')
        raise ValueError(
            f'{entity_id}: reviewed source could not be collected: {message}'
        )
    raise ValueError(
        f'{entity_id}: reviewed source is missing from {collection_name}'
    )


def _normalize_green_resolutions(
    sources,
    green_exclusions,
    owner_fact_transfers,
    expected_pbf_sha256=None,
    expected_pbf_replication_timestamp=None,
    resolution_pbf_sha256=None,
    resolution_pbf_replication_timestamp=None,
):
    """Validate explicit same-ID exclusions and their raw source fact transfers."""
    if not isinstance(green_exclusions, list):
        raise ValueError('Green exclusions must be a list of resolution records')
    if not isinstance(owner_fact_transfers, dict):
        raise ValueError('ownerFactTransfers must be keyed by source entity ID')
    _validate_green_resolution_pbf_binding(
        green_exclusions,
        expected_pbf_sha256,
        expected_pbf_replication_timestamp,
        resolution_pbf_sha256,
        resolution_pbf_replication_timestamp,
    )

    green_sources_by_id = {}
    for source in sources.get('green_area_sources', []):
        entity_id = source['identity']['entityId']
        if entity_id in green_sources_by_id:
            raise ValueError(f'{entity_id}: duplicate green source identity')
        green_sources_by_id[entity_id] = source

    exclusions_by_id = {}
    for resolution in green_exclusions:
        if not isinstance(resolution, dict):
            raise ValueError('Green exclusion must be a mapping')
        entity_id = resolution.get('entityId')
        owner_entity_id = resolution.get('ownerEntityId')
        reason = resolution.get('resolution')
        if not isinstance(entity_id, str) or not entity_id.strip():
            raise ValueError('Green exclusion has no entityId')
        if owner_entity_id != entity_id:
            raise ValueError(
                f'{entity_id}: exclusion requires an explicit same-ID owner'
            )
        if not isinstance(reason, str) or not reason.strip():
            raise ValueError(f'{entity_id}: exclusion has no resolution reason')
        if entity_id not in green_sources_by_id:
            raise ValueError(f'{entity_id}: excluded green source is not selected')
        if entity_id in exclusions_by_id:
            raise ValueError(f'{entity_id}: duplicate green exclusion')
        entity_version = resolution.get('entityVersion')
        selected_version = green_sources_by_id[entity_id]['identity'][
            'entityVersion'
        ]
        if (
            not _valid_version(entity_version)
            or entity_version != selected_version
        ):
            raise ValueError(
                f'{entity_id}: green exclusion version mismatch; reviewed '
                f'{entity_version}, pinned PBF {selected_version}'
            )
        exclusions_by_id[entity_id] = {
            'entityId': entity_id,
            'ownerEntityId': owner_entity_id,
            'entityVersion': entity_version,
            'resolution': reason,
        }

    transfer_ids = set(owner_fact_transfers)
    exclusion_ids = set(exclusions_by_id)
    if transfer_ids != exclusion_ids:
        missing_transfers = sorted(exclusion_ids - transfer_ids)
        unmatched_transfers = sorted(transfer_ids - exclusion_ids)
        raise ValueError(
            'ownerFactTransfers must match green exclusions exactly; '
            f'missing={missing_transfers}, unmatched={unmatched_transfers}'
        )

    normalized_transfers = {}
    for entity_id in sorted(exclusion_ids):
        transfer = owner_fact_transfers[entity_id]
        if not isinstance(transfer, dict):
            raise ValueError(f'{entity_id}: owner fact transfer must be a mapping')
        if transfer.get('ownerEntityId') != entity_id:
            raise ValueError(
                f'{entity_id}: owner fact transfer requires an explicit same-ID owner'
            )
        if transfer.get('entityVersion') != exclusions_by_id[entity_id][
            'entityVersion'
        ]:
            raise ValueError(
                f'{entity_id}: owner fact transfer version mismatch'
            )
        facts = transfer.get('facts')
        if not isinstance(facts, dict) or not facts:
            raise ValueError(f'{entity_id}: owner fact transfer has no facts')
        source_tags = green_sources_by_id[entity_id]['tags']
        for property_name, property_value in facts.items():
            if not isinstance(property_name, str) or not property_name.strip():
                raise ValueError(f'{entity_id}: owner transfer has an invalid fact name')
            if source_tags.get(property_name) != property_value:
                raise ValueError(
                    f'{entity_id}: transferred {property_name} does not match '
                    'the selected raw source tag'
                )
        normalized_transfers[entity_id] = {
            'ownerEntityId': entity_id,
            'entityVersion': transfer['entityVersion'],
            'facts': dict(sorted(facts.items())),
        }

    normalized_exclusions = [
        exclusions_by_id[entity_id] for entity_id in sorted(exclusions_by_id)
    ]
    return normalized_exclusions, normalized_transfers


def _validate_green_resolution_pbf_binding(
    green_exclusions,
    expected_pbf_sha256,
    expected_pbf_replication_timestamp,
    resolution_pbf_sha256,
    resolution_pbf_replication_timestamp,
):
    """Refuse reviewed exclusions when their ledger PBF binding is stale."""
    has_binding = (
        resolution_pbf_sha256 is not None
        or resolution_pbf_replication_timestamp is not None
    )
    has_expected_pbf = (
        expected_pbf_sha256 is not None
        or expected_pbf_replication_timestamp is not None
    )
    if not has_binding and (not green_exclusions or not has_expected_pbf):
        return
    if not isinstance(resolution_pbf_sha256, str) or not isinstance(
        resolution_pbf_replication_timestamp, str
    ):
        raise ValueError('Green resolution ledger needs a PBF hash and timestamp')
    if not isinstance(expected_pbf_sha256, str) or not isinstance(
        expected_pbf_replication_timestamp, str
    ):
        raise ValueError('Green resolution validation needs expected PBF inputs')
    if resolution_pbf_sha256.lower() != expected_pbf_sha256.lower():
        raise ValueError(
            'Green resolution PBF SHA-256 mismatch; '
            f'reviewed {resolution_pbf_sha256}, expected {expected_pbf_sha256}'
        )
    if resolution_pbf_replication_timestamp != expected_pbf_replication_timestamp:
        raise ValueError(
            'Green resolution PBF replication timestamp mismatch; '
            f'reviewed {resolution_pbf_replication_timestamp}, expected '
            f'{expected_pbf_replication_timestamp}'
        )


def _validate_raw_sources(sources):
    """Check collector results before grouping or producing fallbacks."""
    if not isinstance(sources, dict):
        raise ValueError('Raw OSM sources must be a mapping')
    missing_collections = [
        name for name in SOURCE_COLLECTIONS if name not in sources
    ]
    if missing_collections:
        raise ValueError(
            'Raw OSM sources are missing collections: '
            + ', '.join(missing_collections)
        )
    problems = [
        *sources.get('geometry_problems', []),
        *sources.get('classification_problems', []),
    ]
    if problems:
        affected = ', '.join(
            problem['entityId'] for problem in problems[:8]
        )
        raise ValueError(
            f'{len(problems)} source acquisition problems: '
            f'{affected}'
        )
    for collection_name in SOURCE_COLLECTIONS:
        collection = sources.get(collection_name, [])
        if not isinstance(collection, list):
            raise ValueError(f'{collection_name} must be a list')
        for source in collection:
            _validate_source_record(source, collection_name)
    for source in sources.get('water_area_sources', []):
        tags = source['tags']
        kind, _ = _water_area_rule(tags)
        if kind not in WATER_AREA_KINDS:
            raise ValueError(
                f"{source['identity']['entityId']}: "
                f'unsupported water classification {kind}'
            )
    for source in sources.get('water_line_sources', []):
        kind = source['tags'].get('waterway')
        if kind not in WATER_LINE_KINDS:
            raise ValueError(
                f"{source['identity']['entityId']}: "
                f'unsupported waterway classification {kind}'
            )


def _validate_source_record(source, collection_name):
    """Require raw geometry, tags, identity, and explicit lineage."""
    if not isinstance(source, dict):
        raise ValueError(f'{collection_name} contains a non-mapping source')
    if not isinstance(source.get('tags'), dict):
        raise ValueError(f'{collection_name} source is missing raw tags')
    identity = source.get('identity')
    if not isinstance(identity, dict):
        raise ValueError(f'{collection_name} source is missing identity')
    entity_id = identity.get('entityId')
    version = identity.get('entityVersion')
    if not isinstance(entity_id, str) or not entity_id.strip():
        raise ValueError(f'{collection_name} source has no entityId')
    if not _valid_version(version):
        raise ValueError(f'{entity_id}: source has no valid entityVersion')
    _validate_memberships(identity.get('sourceMemberships'), entity_id)
    geometry = source.get('geometry')
    if geometry is None:
        raise ValueError(f'{entity_id}: source has no geometry')


def _valid_version(version):
    """Recognize OSM revisions and content hashes used by source records."""
    is_osm_version = (
        isinstance(version, int)
        and not isinstance(version, bool)
        and version > 0
    )
    is_content_version = (
        isinstance(version, str)
        and len(version) == 71
        and version.startswith('sha256:')
        and all(character in '0123456789abcdef' for character in version[7:])
    )
    return is_osm_version or is_content_version


def _validate_memberships(memberships, entity_id):
    """Require complete, ordered source lineage for each candidate object."""
    if not isinstance(memberships, list):
        raise ValueError(f'{entity_id}: sourceMemberships must be a list')
    membership_keys = []
    for membership in memberships:
        if not isinstance(membership, dict):
            raise ValueError(f'{entity_id}: malformed source membership')
        source_id = membership.get('sourceEntityId')
        source_version = membership.get('sourceEntityVersion')
        if not isinstance(source_id, str) or not source_id.strip():
            raise ValueError(f'{entity_id}: source membership has no source ID')
        if not _valid_version(source_version):
            raise ValueError(f'{entity_id}: source membership has no version')
        membership_keys.append((source_id, str(source_version)))
    if not membership_keys:
        raise ValueError(f'{entity_id}: sourceMemberships cannot be empty')
    if membership_keys != sorted(set(membership_keys)):
        raise ValueError(f'{entity_id}: source memberships are not unique/sorted')


def _validate_unique_source_roles(sources, shade_sources):
    """Refuse source identities assigned to incompatible emitted groups."""
    emitted_collections = set(SOURCE_COLLECTIONS) - {'coastline_sources'}
    roles_by_id = {}
    for collection_name in emitted_collections:
        for source in sources.get(collection_name, []):
            entity_id = source['identity']['entityId']
            roles_by_id.setdefault(entity_id, set()).add(collection_name)
    for source in shade_sources:
        entity_id = source['identity']['entityId']
        roles_by_id.setdefault(entity_id, set()).add('shade_sources')
    ambiguous = {
        entity_id: roles
        for entity_id, roles in roles_by_id.items()
        if len(roles) > 1
    }
    if ambiguous:
        entity_id = sorted(ambiguous)[0]
        roles = ', '.join(sorted(ambiguous[entity_id]))
        raise ValueError(f'{entity_id}: ambiguous canonical roles: {roles}')


def _memberships_for_sources(sources):
    """Merge explicit source memberships into deterministic lineage order."""
    by_key = {}
    versions_by_id = {}
    for source in sources:
        identity = source['identity']
        for membership in identity['sourceMemberships']:
            source_id = membership['sourceEntityId']
            version = membership['sourceEntityVersion']
            existing_version = versions_by_id.get(source_id)
            if existing_version is not None and existing_version != version:
                raise ValueError(
                    f'{source_id}: contributor lineage has conflicting versions'
                )
            versions_by_id[source_id] = version
            by_key[(source_id, str(version))] = membership
    return [by_key[key] for key in sorted(by_key)]


def _intersects_extent(geometry_value, extent_value):
    """Check whether a source geometry contributes inside the declared frame."""
    try:
        geometry = shape(geometry_value)
        extent = shape(extent_value)
    except (AttributeError, TypeError, ValueError) as error:
        raise ValueError(f'Cannot inspect contributor geometry: {error}') from error
    return not geometry.is_empty and geometry.intersects(extent)


def _derived_identity(entity_id, kind, memberships):
    """Use a semantic joined-object ID and a content-bound revision."""
    version = content_version({
        'entityId': entity_id,
        'kind': kind,
        'sourceMemberships': memberships,
    })
    return {
        'entityId': entity_id,
        'entityVersion': version,
        'sourceMemberships': memberships,
    }


def _feature_collection(features, coverage_extent=None):
    """Create a version-2 collection, with a rectangle for physical coverage."""
    collection = {
        'type': 'FeatureCollection',
        'entitySchemaVersion': 2,
        'features': features,
    }
    if coverage_extent is not None:
        extent = shape(coverage_extent)
        west, south, east, north = extent.bounds
        if extent.geom_type != 'Polygon' or not extent.equals(
            box(west, south, east, north)
        ):
            raise ValueError('Physical coverage extent must be one rectangle')
        collection['coverageExtent'] = [west, south, east, north]
    return collection


def _canonicalize_candidates(candidates, sources, shade_sources, context_sources=None):
    """Keep schema-owned facts and leave raw classification in the report."""
    precision_fallback_ids = []
    source_by_id = {
        source['identity']['entityId']: source
        for collection_name in SOURCE_COLLECTIONS
        for source in sources.get(collection_name, [])
    }
    source_by_id.update({
        source['identity']['entityId']: source for source in shade_sources
    })
    source_by_id.update({
        source['identity']['entityId']: source for source in context_sources or []
    })
    for group_name, collection in candidates.items():
        for feature in collection['features']:
            source_properties = feature['properties']
            entity_id = source_properties['entityId']
            source = source_by_id.get(source_properties.get('entityId'))
            properties = {
                name: value
                for name, value in source_properties.items()
                if name in FEATURE_IDENTITY_PROPERTIES
            }
            if group_name == 'administrative':
                label_point = source_properties.get('labelPoint')
                if label_point is not None:
                    properties['labelPoint'] = label_point
            if group_name == 'green-areas':
                label_line = source_properties.get('labelLine')
                if label_line is not None:
                    properties['labelLine'] = label_line
            if group_name == 'surface':
                properties.update({
                    name: value
                    for name, value in source_properties.items()
                    if name in SURFACE_SOURCE_PROPERTIES
                })
            if source is not None:
                properties.update(
                    _mapped_source_facts(
                        source['tags'],
                        source_properties['entityId'],
                        source_properties.get('osmTag'),
                        source_properties.get('kind'),
                        group_name,
                    )
                )
            if (
                group_name == 'green-areas'
                and source_properties.get('kind') == 'protected-area'
            ):
                osm_tag = source_properties.get('osmTag')
                if osm_tag is not None:
                    properties['osmTag'] = osm_tag
            owner_id = source_properties.get(
                'ownerId', source_properties.get('greenAreaEntityId')
            )
            if owner_id is not None:
                properties['greenAreaEntityId'] = owner_id
            if properties.get('kind') == 'ocean':
                properties['kind'] = 'sea'
            feature['properties'] = properties
            # Derived land/sea and source water share boundaries; avoid
            # rounding each feature independently.
            preserve_source_precision = group_name == 'surface'
            feature['geometry'], used_source_precision = (
                _round_valid_geometry(
                    feature['geometry'],
                    entity_id,
                    preserve_source_precision=preserve_source_precision,
                )
            )
            if used_source_precision:
                precision_fallback_ids.append(entity_id)
            if entity_id.startswith('derived:'):
                feature['properties']['entityVersion'] = (
                    feature_content_version(feature)
                )
        collection['features'] = _sorted_candidate_features(
            collection['features']
        )
    return precision_fallback_ids


def _round_valid_geometry(
    geometry, entity_id, preserve_source_precision=False
):
    """Round valid geometry unless its precision preserves topology."""
    if preserve_source_precision:
        source_shape = shape(geometry)
        if source_shape.is_empty or not source_shape.is_valid:
            raise ValueError(
                f'{entity_id}: source geometry must be valid and nonempty'
            )
        return geometry, False

    rounded = rounded_geometry(geometry)
    rounded_shape = shape(rounded)
    if not rounded_shape.is_empty and rounded_shape.is_valid:
        return rounded, False

    source_shape = shape(geometry)
    if source_shape.is_empty or not source_shape.is_valid:
        raise ValueError(f'{entity_id}: source geometry must be valid and nonempty')
    return geometry, True


def _mapped_source_facts(
    tags, entity_id, classification_tag, kind, group_name
):
    """Map direct source facts allowed by one canonical document schema."""
    allowed_properties = SOURCE_TAG_PROPERTIES[group_name]
    classification_key, separator, classification_value = (
        classification_tag.partition('=')
        if isinstance(classification_tag, str)
        else ('', '', '')
    )
    properties = {}
    for property_name in allowed_properties:
        value = tags.get(property_name)
        if value is None:
            continue
        is_classification_alias = (
            property_name == classification_key
            and value == classification_value
            and separator
        )
        is_forbidden_green_leisure_duplicate = (
            group_name == 'green-areas'
            and property_name == 'leisure'
            and (kind, value) in FORBIDDEN_GREEN_KIND_LEISURE_PAIRS
        )
        if is_forbidden_green_leisure_duplicate:
            continue
        # Leisure remains an independent role even when it classified the kind.
        if is_classification_alias:
            if property_name != 'leisure':
                continue
        if property_name in ('name', 'name:en', 'name:sr-Latn'):
            if not isinstance(value, str) or not value.strip():
                continue
        properties[property_name] = value

    _map_contact_facts(tags, allowed_properties, entity_id, properties)
    if 'population' in allowed_properties and 'population' in tags:
        population_value = str(tags['population'])
        if not population_value.isdigit():
            raise ValueError(f'{entity_id}: invalid mapped population value')
        properties['population'] = int(population_value)

    if 'leisure' in tags and 'leisure' not in allowed_properties:
        leisure_value = tags['leisure']
        is_classification_alias = (
            classification_key == 'leisure'
            and classification_value == leisure_value
            and separator
        )
        if not is_classification_alias:
            raise ValueError(
                f'{entity_id}: contract has no direct leisure role field for '
                f'{leisure_value!r}'
            )
    return properties


def _map_contact_facts(tags, allowed_properties, entity_id, properties):
    """Normalize contact-tag spellings without hiding conflicting values."""
    for source_key, property_name in (
        ('contact:email', 'email'),
        ('contact:phone', 'phone'),
        ('contact:website', 'website'),
    ):
        if property_name not in allowed_properties or source_key not in tags:
            continue
        source_value = tags[source_key]
        direct_value = properties.get(property_name)
        if direct_value is not None and direct_value != source_value:
            raise ValueError(
                f'{entity_id}: conflicting {property_name} and {source_key} facts'
            )
        properties[property_name] = source_value


def _sorted_candidate_features(features):
    """Sort by identity and canonical bytes for stable stage output."""
    return sorted(
        features,
        key=lambda feature: (
            feature['properties'].get('entityId', ''),
            str(feature['properties'].get('entityPart', '')),
            json.dumps(
                feature['properties'], sort_keys=True, separators=(',', ':')
            ),
            json.dumps(
                feature['geometry'], sort_keys=True, separators=(',', ':')
            ),
        ),
    )


def validate_canonical_candidates(
    candidates,
    coverage_extent,
    validate_geometry=True,
):
    """Validate candidate structure and optionally its shared geometry rules."""
    if not isinstance(candidates, dict):
        raise ValueError('Canonical candidate groups must be a mapping')
    expected_groups = set(DOCUMENT_FILES)
    if set(candidates) != expected_groups:
        raise ValueError('Canonical candidate groups are incomplete')
    owner_by_id = {}
    for group_name, collection in candidates.items():
        _validate_collection(group_name, collection)
        for feature in collection['features']:
            entity_id = feature['properties']['entityId']
            previous_group = owner_by_id.get(entity_id)
            if previous_group is not None and previous_group != group_name:
                raise ValueError(
                    f'{entity_id}: duplicate canonical representation in '
                    f'{previous_group} and {group_name}'
                )
            owner_by_id[entity_id] = group_name
    if validate_geometry:
        has_country_geometry = any(
            feature['properties'].get('kind') == 'country'
            for feature in candidates['administrative']['features']
        )
        if not has_country_geometry:
            raise ValueError(
                'Administrative candidates contain no country geometry'
            )
        expected_coverage_extent = list(shape(coverage_extent).bounds)
        actual_coverage_extent = candidates['surface'].get('coverageExtent')
        if actual_coverage_extent != expected_coverage_extent:
            raise ValueError(
                'Surface candidate coverageExtent does not match the declared extent'
            )
        geometry_documents = {
            DOCUMENT_FILES[group_name]: candidates[group_name]
            for group_name in ('administrative', 'surface')
        }
        violations = validate_files(geometry_documents)
        if violations:
            details = []
            for violation in violations:
                location = violation['file']
                entity_id = violation['entityId']
                if entity_id:
                    location = f'{location} ({entity_id})'
                details.append(
                    f"{location}: {violation['code']}: {violation['message']}"
                )
            raise ValueError(
                'Canonical candidate geometry validation failed: '
                + '; '.join(details)
            )


def _validate_collection(group_name, collection):
    """Validate one candidate document without using importer-built schemas."""
    if not isinstance(collection, dict):
        raise ValueError(f'{group_name}: expected a collection mapping')
    if collection.get('type') != 'FeatureCollection':
        raise ValueError(f'{group_name}: expected a FeatureCollection')
    if collection.get('entitySchemaVersion') != 2:
        raise ValueError(f'{group_name}: expected entitySchemaVersion 2')
    features = collection.get('features')
    if not isinstance(features, list):
        raise ValueError(f'{group_name}: features must be a list')
    if group_name == 'green-areas' and not features:
        raise ValueError('Green-area candidates cannot be an empty fallback')
    seen = set()
    for feature in features:
        if not isinstance(feature, dict):
            raise ValueError(f'{group_name}: candidate is not a feature mapping')
        if feature.get('type') != 'Feature':
            raise ValueError(f'{group_name}: candidate is not a Feature')
        properties = feature.get('properties')
        if not isinstance(properties, dict):
            raise ValueError(f'{group_name}: feature has no properties')
        entity_id = properties.get('entityId')
        if not isinstance(entity_id, str) or not entity_id.strip():
            raise ValueError(f'{group_name}: feature has no entityId')
        if not _valid_version(properties.get('entityVersion')):
            raise ValueError(f'{entity_id}: invalid entityVersion')
        _validate_memberships(properties.get('sourceMemberships'), entity_id)
        identity_key = (entity_id, properties.get('entityPart'))
        if identity_key in seen:
            raise ValueError(f'{entity_id}: duplicate canonical representation')
        seen.add(identity_key)
        unexpected = set(properties) - CANONICAL_PROPERTIES_BY_GROUP[group_name]
        if unexpected:
            names = ', '.join(sorted(unexpected))
            raise ValueError(f'{entity_id}: unmapped source properties: {names}')
        geometry = _validate_feature_geometry(feature, entity_id)
        kind = properties.get('kind')
        if not isinstance(kind, str) or not kind:
            raise ValueError(f'{entity_id}: candidate has no canonical kind')
        if group_name == 'administrative' and kind not in (
            'country', 'municipality'
        ):
            raise ValueError(
                f'{entity_id}: {kind} does not belong in administrative'
            )
        if group_name == 'surface' and kind in (
            'coastline', 'context', 'country', 'municipality'
        ):
            raise ValueError(
                f'{entity_id}: {kind} does not belong in physical surface'
            )
        if group_name == 'green-areas' and kind in (
            'coastline', 'context', 'country', 'municipality', 'land', 'sea'
        ):
            raise ValueError(f'{entity_id}: {kind} does not belong in green areas')
        if (
            group_name == 'green-areas'
            and 'osmTag' in properties
            and kind != 'protected-area'
        ):
            raise ValueError(
                f'{entity_id}: osmTag is only a protected-area subtype'
            )
        polygonal_group = group_name in ('administrative', 'green-areas')
        if polygonal_group and geometry.geom_type not in (
            'Polygon', 'MultiPolygon'
        ):
            raise ValueError(f'{entity_id}: {group_name} geometry must be polygonal')
        if group_name == 'surface' and geometry.geom_type not in (
            'Polygon', 'MultiPolygon', 'LineString', 'MultiLineString'
        ):
            raise ValueError(f'{entity_id}: unsupported physical geometry type')


def _validate_feature_geometry(feature, entity_id):
    """Reject invalid, empty, or non-WGS84 candidate geometries."""
    try:
        geometry = shape(feature.get('geometry'))
    except (AttributeError, TypeError, ValueError) as error:
        raise ValueError(f'{entity_id}: invalid geometry: {error}') from error
    if geometry.is_empty or not geometry.is_valid:
        raise ValueError(f'{entity_id}: geometry must be valid and nonempty')
    west, south, east, north = geometry.bounds
    if west < -180 or east > 180 or south < -90 or north > 90:
        raise ValueError(f'{entity_id}: geometry is outside WGS84 bounds')
    return geometry


def make_source_report(
    sources,
    context_sources=None,
    metadata=None,
    coverage_extent=None,
    shade_sources=None,
    source_selection=None,
    reviewed_source_files=None,
    retirements=None,
    green_exclusions=None,
    owner_fact_transfers=None,
):
    """Describe source IDs, versions, raw tags, and source acquisition inputs."""
    reported_sources = {}
    for collection_name, report_name in SOURCE_REPORT_NAMES.items():
        reported_sources[report_name] = [
            _reported_source(source)
            for source in sorted(
                sources.get(collection_name, []),
                key=lambda item: item['identity']['entityId'],
            )
        ]
    reported_sources['context'] = [
        _reported_source(source)
        for source in sorted(
            context_sources or [],
            key=lambda item: item['identity']['entityId'],
        )
    ]
    reported_sources['shade'] = [
        _reported_source(source)
        for source in sorted(
            shade_sources or [],
            key=lambda item: item['identity']['entityId'],
        )
    ]
    report = {
        'format': 'cg-map canonical acquisition report v1',
        'sourceCounts': {
            name: len(records) for name, records in reported_sources.items()
        },
        'sources': reported_sources,
        'geometryProblems': sources.get('geometry_problems', []),
        'classificationProblems': sources.get(
            'classification_problems', []
        ),
    }
    if source_selection is not None:
        report['sourceSelection'] = source_selection
    if reviewed_source_files is not None:
        report['reviewedSourceFiles'] = reviewed_source_files
    green_exclusions = [] if green_exclusions is None else green_exclusions
    owner_fact_transfers = (
        {} if owner_fact_transfers is None else owner_fact_transfers
    )
    if green_exclusions or owner_fact_transfers:
        green_exclusions, owner_fact_transfers = _normalize_green_resolutions(
            sources, green_exclusions, owner_fact_transfers
        )
    report_retirements = {
        name: list(records) for name, records in (retirements or {}).items()
    }
    report_retirements['greenOwnerExclusions'] = green_exclusions
    report['retirements'] = report_retirements
    report['ownerFactTransfers'] = [
        {
            'sourceEntityId': entity_id,
            **transfer,
        }
        for entity_id, transfer in sorted(owner_fact_transfers.items())
    ]
    if metadata is not None:
        report['input'] = _safe_input_metadata(metadata)
    if coverage_extent is not None:
        report['coverageExtent'] = coverage_extent
    return report


def _reported_source(source):
    """Retain raw source tags in provenance, not canonical properties."""
    identity = source['identity']
    report = {
        'entityId': identity['entityId'],
        'entityVersion': identity['entityVersion'],
        'sourceMemberships': identity.get('sourceMemberships', []),
        'tags': source.get('tags', {}),
    }
    owner_id = source.get('owner_id')
    if owner_id is not None:
        report['ownerEntityId'] = owner_id
    return report


def _safe_input_metadata(metadata):
    """Keep source URL/date/hash but omit machine-specific input paths."""
    fields = (
        'input_url', 'input_date', 'upstream_snapshot', 'input_pbf_sha256',
        'input_size_bytes',
    )
    return {name: metadata[name] for name in fields if name in metadata}


def _validate_canonical_stage_documents(
    candidates,
    contracts_directory,
    report,
):
    """Record exact v6 schema and Data-owned geometry validation results."""
    documents = {
        DOCUMENT_FILES[group_name]: collection
        for group_name, collection in candidates.items()
    }
    payload = {
        'contractsDirectory': str(Path(contracts_directory).resolve()),
        'validatorPath': str(
            REPOSITORY_ROOT / 'data/tools/validate-pending-data.mjs'
        ),
        'documents': documents,
    }
    try:
        result = subprocess.run(
            ['node', '--input-type=module', '--eval', SCHEMA_VALIDATION_SCRIPT],
            input=json.dumps(payload, ensure_ascii=False),
            capture_output=True,
            check=False,
            cwd=REPOSITORY_ROOT,
            text=True,
        )
    except OSError as error:
        schema_validation = {
            'passed': False,
            'details': f'Canonical schema validator could not run: {error}',
        }
    else:
        try:
            schema_validation = json.loads(result.stdout)
        except json.JSONDecodeError:
            details = result.stderr.strip() or result.stdout.strip()
            schema_validation = {'passed': False, 'details': details}
        schema_validation['passed'] = (
            result.returncode == 0 and schema_validation.get('passed') is True
        )
        schema_validation['contractsDirectory'] = str(
            Path(contracts_directory).resolve()
        )
    report['schemaValidation'] = schema_validation

    violations = validate_files(documents)
    report['localGeometryValidation'] = {
        'passed': not violations,
        'violationCount': len(violations),
        'violations': violations,
    }
    failures = []
    if not schema_validation['passed']:
        for failure in schema_validation.get('failures', []):
            if not isinstance(failure, dict):
                failures.append(str(failure))
                continue
            filename = failure.get('file', 'unknown schema')
            for issue in failure.get('issues', []):
                entity_id = issue.get('entityId')
                entity = f' ({entity_id})' if entity_id else ''
                failures.append(
                    f"{filename}{entity}: {issue.get('path', '/')} "
                    f"{issue.get('message', 'schema validation failed')}"
                )
        if not failures:
            failures.append(schema_validation.get('details', 'unknown schema error'))
    if violations:
        findings = [
            f"{item['file']} ({item['entityId']}): {item['code']}: "
            f"{item['message']}"
            for item in violations[:12]
        ]
        remaining_count = len(violations) - len(findings)
        if remaining_count:
            findings.append(f'{remaining_count} more geometry finding(s)')
        failures.append('local geometry: ' + '; '.join(findings))
    if failures:
        raise ValueError('Canonical validation failed: ' + '; '.join(failures))


def stage_candidates(
    candidates,
    output_directory,
    source_report,
    coverage_extent,
    reviewed_sources_directory=None,
    contracts_directory=None,
):
    """Validate in memory, then write candidates to an empty staging directory."""
    output_path = Path(output_directory).resolve()
    reviewed_path = Path(
        reviewed_sources_directory or DEFAULT_REVIEWED_SOURCES
    ).resolve()
    _refuse_reviewed_path(output_path, reviewed_path)
    temporary_root = Path(tempfile.gettempdir()).resolve()
    if output_path != temporary_root and temporary_root not in output_path.parents:
        raise ValueError('Canonical stage output must be under the system temp directory')
    if output_path.exists():
        if not output_path.is_dir():
            raise ValueError('Stage output must be a directory')
        if any(output_path.iterdir()):
            raise ValueError('Stage output directory must be empty')

    validate_canonical_candidates(
        candidates, coverage_extent, validate_geometry=False
    )
    _validate_canonical_stage_documents(
        candidates,
        contracts_directory or DEFAULT_CONTRACTS_DIRECTORY,
        source_report,
    )
    report_text = _json_text(source_report)
    texts = {
        DOCUMENT_FILES[group_name]: _json_text(collection)
        for group_name, collection in candidates.items()
    }
    texts['acquisition-report.json'] = report_text

    output_path.mkdir(parents=True, exist_ok=True)
    temporary_paths = []
    created_paths = []
    try:
        for filename, text in sorted(texts.items()):
            temporary_path = output_path / f'.{filename}.new'
            temporary_paths.append(temporary_path)
            temporary_path.write_text(text, encoding='utf-8')
        for filename in sorted(texts):
            temporary_path = output_path / f'.{filename}.new'
            destination = output_path / filename
            os.replace(temporary_path, destination)
            created_paths.append(destination)
    except Exception:
        for path in [*created_paths, *temporary_paths]:
            path.unlink(missing_ok=True)
        raise
    return sorted(texts)


def _refuse_reviewed_path(output_path, reviewed_path):
    """Refuse staging inside, over, or above the reviewed source directory."""
    paths_overlap = (
        _is_relative_to(output_path, reviewed_path)
        or _is_relative_to(reviewed_path, output_path)
    )
    if paths_overlap:
        raise ValueError(
            'Stage output must not overlap the reviewed source directory'
        )


def _is_relative_to(path, parent):
    """Return whether path is equal to or nested beneath parent."""
    try:
        path.relative_to(parent)
        return True
    except ValueError:
        return False


def _json_text(value):
    """Encode stable UTF-8 JSON with canonical numeric values."""
    return json.dumps(
        _canonical_numbers(value),
        ensure_ascii=False,
        sort_keys=True,
        separators=(',', ':'),
    ) + '\n'


def _canonical_numbers(value):
    """Normalize integral floats throughout deterministic stage documents."""
    if isinstance(value, dict):
        return {
            name: _canonical_numbers(item) for name, item in value.items()
        }
    if isinstance(value, (list, tuple)):
        return [_canonical_numbers(item) for item in value]
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return value


def read_inland_land_sources(path):
    """Read the reviewed, identity-bearing inland land polygons."""
    collection = _read_reviewed_collection(path, 'inland-land.geojson')
    provenance = collection.get('provenance')
    required_fields = ('decidedBy', 'date', 'issue', 'reason', 'sourceCandidateSurfaceSha256')
    if not isinstance(provenance, dict) or any(
        not isinstance(provenance.get(field), str) or not provenance[field].strip()
        for field in required_fields
    ):
        raise ValueError('Inland land source is missing its review provenance')
    sources = []
    seen = set()
    for feature in collection['features']:
        properties = _reviewed_properties(feature, 'inland-land.geojson')
        identity = {
            name: properties.get(name)
            for name in ('entityId', 'entityVersion', 'sourceMemberships')
        }
        entity_id = identity['entityId']
        if properties.get('kind') != 'land' or not isinstance(entity_id, str):
            raise ValueError('Inland land source requires a land identity')
        try:
            local_uuid = uuid.UUID(entity_id.removeprefix('local:'))
        except ValueError as error:
            raise ValueError(f'{entity_id}: invalid inland UUID') from error
        if (
            not entity_id.startswith('local:')
            or local_uuid.version != 4
            or str(local_uuid) != entity_id.removeprefix('local:')
            or entity_id in seen
        ):
            raise ValueError(f'{entity_id}: invalid or duplicate inland identity')
        if feature_content_version(feature) != identity['entityVersion']:
            raise ValueError(f'{entity_id}: inland content version mismatch')
        seen.add(entity_id)
        source = {'geometry': feature.get('geometry'), 'identity': identity, 'tags': {}}
        _validate_source_record(source, 'inland-land')
        sources.append(source)
    if not sources:
        raise ValueError('Inland land source cannot be empty')
    return sources


def validate_reviewed_surface_reference(surface, reviewed_land):
    """Check the reviewed inland point and one connected sea component."""
    countries = [
        feature for feature in reviewed_land['features']
        if feature['properties'].get('kind') == 'country'
    ]
    if len(countries) != 1:
        raise ValueError('Expected exactly one reviewed country polygon')
    point = shape(countries[0]['geometry']).representative_point()
    extent_bounds = surface.get('coverageExtent')
    lands = [
        shape(feature['geometry']) for feature in surface['features']
        if feature['properties'].get('kind') == 'land'
    ]
    seas = [
        shape(feature['geometry']) for feature in surface['features']
        if feature['properties'].get('kind') == 'sea'
    ]
    _validate_reviewed_land_point(point, extent_bounds, lands, seas)
    _validate_sea_components(lands, seas)


def _validate_reviewed_land_point(point, extent_bounds, lands, seas):
    """Require the reviewed inland reference to stay on land when covered."""
    point_in_extent = extent_bounds is None or box(*extent_bounds).covers(point)
    if point_in_extent:
        if not any(land.covers(point) for land in lands) or any(
            sea.covers(point) for sea in seas
        ):
            raise ValueError('Surface misclassifies the reviewed country representative point')


def _validate_sea_components(lands, seas):
    """Require one connected sea and reject any positive-area land overlap."""
    components = []
    for sea in seas:
        components.extend(list(sea.geoms) if sea.geom_type == 'MultiPolygon' else [sea])
    if len(components) != 1:
        locations = [
            f'component {index}: {component.representative_point().wkt}'
            for index, component in enumerate(components, start=1)
        ]
        raise ValueError(f'sea has {len(components)} components: {locations}')
    if any(components[0].intersection(land).area > 0 for land in lands):
        raise ValueError('Sea component overlaps reviewed surface land')


def build_surface_candidates(
    input_pbf,
    *,
    reviewed_sources_directory,
    context_path=None,
    expected_pbf_sha256=None,
    expected_pbf_replication_timestamp=None,
    coverage_extent=None,
    shade_path=None,
    resolutions_path=None,
    green_exclusions=None,
    owner_fact_transfers=None,
    metadata=None,
):
    """Collect, select, build, and report a reviewed surface candidate.

    Full candidate staging uses the complete PBF header bounds and no shade
    sources; both choices preserve its reproducible 13-document output. The
    standalone importer may instead provide a reviewed coverage rectangle and
    explicit shade sources.
    """
    pbf_path = Path(input_pbf).resolve()
    source_directory = Path(reviewed_sources_directory).resolve()
    if context_path is None or (
        Path(context_path).resolve() == DEFAULT_CONTEXT_SOURCES.resolve()
        and source_directory != DEFAULT_REVIEWED_SOURCES.resolve()
    ):
        context_path = source_directory / DEFAULT_CONTEXT_SOURCES.name
    else:
        context_path = Path(context_path)
    resolutions_path = Path(
        resolutions_path
        or source_directory / DEFAULT_GREEN_RESOLUTIONS.name
    )

    source_extent = pbf_coverage_extent(pbf_path)
    if coverage_extent is None:
        reviewed_bounds = (
            metadata.get('physical_coverage_bbox')
            if metadata is not None
            else None
        )
        if reviewed_bounds is not None:
            coverage_extent = _extent_from_bbox(
                reviewed_bounds, 'reviewed physical_coverage_bbox'
            )
            coverage_extent_source = (
                'reviewed provenance physical_coverage_bbox'
            )
        else:
            coverage_extent = source_extent
            coverage_extent_source = 'pinned PBF header bounds'
    else:
        coverage_extent_source = 'caller-supplied physical rectangle'

    raw_sources = collect_pbf_sources(pbf_path)
    context_sources = read_context_sources(context_path)
    inland_path = source_directory / 'inland-land.geojson'
    slope_path = source_directory / 'slopes.geojson'
    label_line_seed_path = source_directory / 'green-area-label-lines.json'
    label_point_seed_path = source_directory / 'surface-label-points.json'
    land_path = source_directory / 'land.geojson'
    inland_sources = read_inland_land_sources(inland_path)
    slope_collection = _read_reviewed_collection(slope_path, slope_path.name)
    slope_features = slope_collection['features']
    label_line_seeds = read_green_area_label_line_seed(label_line_seed_path)
    label_point_seeds = read_surface_label_point_seed(label_point_seed_path)
    shade_sources = _read_shade_sources(shade_path)
    resolution_pbf_sha256 = None
    resolution_pbf_replication_timestamp = None
    if green_exclusions is None and owner_fact_transfers is None:
        (
            green_exclusions,
            owner_fact_transfers,
            resolution_pbf_sha256,
            resolution_pbf_replication_timestamp,
        ) = read_green_resolutions(resolutions_path)
    reviewed = read_reviewed_source_selection(source_directory)
    reviewed['reviewedSourceFiles'].append({
        'file': Path(context_path).name,
        'sha256': _sha256_file(context_path),
    })
    reviewed['reviewedSourceFiles'].append({
        'file': inland_path.name,
        'sha256': _sha256_file(inland_path),
    })
    reviewed['reviewedSourceFiles'].extend([
        {
            'file': slope_path.name,
            'sha256': _sha256_file(slope_path),
        },
        {
            'file': label_line_seed_path.name,
            'sha256': _sha256_file(label_line_seed_path),
        },
        {
            'file': label_point_seed_path.name,
            'sha256': _sha256_file(label_point_seed_path),
        },
    ])
    reviewed_land = _read_reviewed_collection(
        source_directory / 'land.geojson', 'land.geojson'
    )
    reviewed_countries = [
        feature for feature in reviewed_land['features']
        if feature['properties'].get('kind') == 'country'
    ]
    if len(reviewed_countries) != 1:
        raise ValueError('Expected exactly one reviewed country polygon')

    try:
        (
            sources,
            context_sources,
            selection_report,
            reviewed,
        ) = select_reviewed_surface_inputs(
            raw_sources,
            context_sources,
            source_directory,
            reviewed=reviewed,
        )
    except ValueError as error:
        report = make_source_report(
            raw_sources,
            context_sources,
            metadata,
            coverage_extent,
            shade_sources,
            retirements=reviewed['retirements'],
        )
        _add_surface_stage_context(
            report,
            metadata,
            source_extent,
            coverage_extent_source,
        )
        report['stageError'] = str(error)
        report['stageErrorSources'] = _stage_error_sources(
            raw_sources, context_sources, shade_sources, str(error)
        )
        raise CanonicalStageError(str(error), report) from error

    stage_report = {}
    report = make_source_report(
        sources,
        context_sources,
        metadata,
        coverage_extent,
        shade_sources,
        source_selection=selection_report,
        reviewed_source_files=reviewed['reviewedSourceFiles'],
        retirements=reviewed['retirements'],
        green_exclusions=green_exclusions,
        owner_fact_transfers=owner_fact_transfers,
    )
    _add_surface_stage_context(
        report,
        metadata,
        source_extent,
        coverage_extent_source,
    )
    try:
        candidates = build_canonical_candidates(
            sources,
            coverage_extent,
            context_sources=context_sources,
            shade_sources=shade_sources,
            source_extent=source_extent,
            administrative_annotations=reviewed['administrativeAnnotations'],
            green_exclusions=green_exclusions,
            owner_fact_transfers=owner_fact_transfers,
            report=stage_report,
            validate_geometry=False,
            expected_pbf_sha256=expected_pbf_sha256,
            expected_pbf_replication_timestamp=(
                expected_pbf_replication_timestamp
            ),
            resolution_pbf_sha256=resolution_pbf_sha256,
            resolution_pbf_replication_timestamp=(
                resolution_pbf_replication_timestamp
            ),
            reviewed_country_geometry=reviewed_countries[0]['geometry'],
            inland_sources=inland_sources,
            label_line_seeds=label_line_seeds,
            label_point_seeds=label_point_seeds,
            slope_features=slope_features,
        )
        validate_reviewed_surface_reference(candidates['surface'], reviewed_land)
        report.update(stage_report)
    except ValueError as error:
        report['stageError'] = str(error)
        report['stageErrorSources'] = _stage_error_sources(
            sources, context_sources, shade_sources, str(error)
        )
        raise CanonicalStageError(str(error), report) from error

    return {
        'candidates': candidates,
        'report': report,
        'coverageExtent': coverage_extent,
        'sources': sources,
        'contextSources': context_sources,
        'shadeSources': shade_sources,
    }


def _add_surface_stage_context(
    report,
    metadata,
    source_extent,
    coverage_extent_source,
):
    if metadata is None:
        return
    report['sourceCoverageExtent'] = source_extent
    report['coverageExtentSource'] = coverage_extent_source
    report['reviewedDetailBbox'] = metadata.get('detail_bbox')


def stage_pbf(
    input_pbf,
    output_directory,
    coverage_extent,
    provenance_path,
    context_path,
    shade_path=None,
    reviewed_sources_directory=None,
    resolutions_path=None,
    contracts_directory=None,
):
    """Collect, group, validate, and stage one pinned PBF without adoption."""
    pbf_path = Path(input_pbf).resolve()
    reviewed_sources_directory = Path(
        reviewed_sources_directory or DEFAULT_REVIEWED_SOURCES
    ).resolve()
    metadata = json.loads(Path(provenance_path).read_text(encoding='utf-8'))
    input_hash = _sha256_file(pbf_path)
    expected_hash = metadata.get('input_pbf_sha256')
    if not expected_hash or input_hash != expected_hash:
        raise ValueError(
            'Input PBF does not match reviewed provenance SHA-256: '
            f'expected {expected_hash}, received {input_hash}'
        )
    metadata = {
        **metadata,
        'input_size_bytes': pbf_path.stat().st_size,
    }
    report = {}
    surface_stage = None
    try:
        surface_stage = build_surface_candidates(
            pbf_path,
            reviewed_sources_directory=reviewed_sources_directory,
            context_path=context_path,
            expected_pbf_sha256=input_hash,
            expected_pbf_replication_timestamp=metadata.get(
                'upstream_snapshot'
            ),
            coverage_extent=coverage_extent,
            shade_path=shade_path,
            resolutions_path=resolutions_path,
            metadata=metadata,
        )
        report = surface_stage['report']
        candidates = surface_stage['candidates']
        report['candidateCounts'] = {
            DOCUMENT_FILES[group_name]: len(collection['features'])
            for group_name, collection in candidates.items()
        }
        stage_candidates(
            candidates,
            output_directory,
            report,
            coverage_extent=surface_stage['coverageExtent'],
            reviewed_sources_directory=reviewed_sources_directory,
            contracts_directory=contracts_directory,
        )
    except ValueError as error:
        report = getattr(error, 'report', report)
        report['stageError'] = str(error)
        if not isinstance(error, CanonicalStageError):
            if surface_stage is None:
                report['stageErrorSources'] = []
            else:
                report['stageErrorSources'] = _stage_error_sources(
                    surface_stage['sources'],
                    surface_stage['contextSources'],
                    surface_stage['shadeSources'],
                    str(error),
                )
        raise CanonicalStageError(str(error), report) from error
    return report


def read_green_resolutions(resolutions_path):
    """Read reviewed green decisions and their single root-level PBF binding."""
    if resolutions_path is None:
        return [], {}, None, None
    value = json.loads(Path(resolutions_path).read_text(encoding='utf-8'))
    if not isinstance(value, dict):
        raise ValueError('Green resolution input must be an object')
    supported_fields = {
        'pbfSha256',
        'pbfReplicationTimestamp',
        'greenExclusions',
        'ownerFactTransfers',
    }
    unsupported = set(value) - supported_fields
    if unsupported:
        names = ', '.join(sorted(unsupported))
        raise ValueError(f'Unsupported green resolution fields: {names}')
    exclusions = value.get('greenExclusions', [])
    transfers = value.get('ownerFactTransfers', {})
    if not isinstance(exclusions, list) or not isinstance(transfers, dict):
        raise ValueError('Green resolution input has invalid collection types')
    resolution_pbf_sha256 = value.get('pbfSha256')
    resolution_pbf_timestamp = value.get('pbfReplicationTimestamp')
    has_valid_pbf_binding = (
        isinstance(resolution_pbf_sha256, str)
        and bool(resolution_pbf_sha256.strip())
        and isinstance(resolution_pbf_timestamp, str)
        and bool(resolution_pbf_timestamp.strip())
    )
    if exclusions and not has_valid_pbf_binding:
        raise ValueError('Green resolution ledger needs a PBF hash and timestamp')
    return (
        exclusions,
        transfers,
        resolution_pbf_sha256,
        resolution_pbf_timestamp,
    )


def _read_shade_sources(shade_path):
    """Read explicit, caller-mapped shade candidates without synthesizing."""
    if shade_path is None:
        return []
    value = json.loads(Path(shade_path).read_text(encoding='utf-8'))
    sources = value.get('sources') if isinstance(value, dict) else value
    if not isinstance(sources, list):
        raise ValueError('Explicit shade input must contain a source list')
    for source in sources:
        _validate_source_record(source, 'shade_sources')
        owner_id = source.get('owner_id')
        if not isinstance(owner_id, str) or not owner_id.strip():
            raise ValueError(
                f"{source['identity']['entityId']}: explicit shade has no owner"
            )
    return sources


def _stage_error_sources(sources, context_sources, shade_sources, message):
    """Include raw tags for source identities named by a refused stage error."""
    source_records = [
        source
        for collection_name in SOURCE_COLLECTIONS
        for source in sources.get(collection_name, [])
    ]
    source_records.extend(context_sources)
    source_records.extend(shade_sources)
    affected = [
        source for source in source_records
        if source['identity']['entityId'] in message
    ]
    return [
        _reported_source(source)
        for source in sorted(
            affected,
            key=lambda item: item['identity']['entityId'],
        )
    ]


def _sha256_file(path):
    """Hash the PBF bytes so a stage report binds to the pinned source."""
    digest = hashlib.sha256()
    with path.open('rb') as source:
        for block in iter(lambda: source.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def _extent_from_bbox(bounds, description):
    """Build the explicit rectangle from four reviewed WGS84 bounds."""
    if not isinstance(bounds, list) or len(bounds) != 4:
        raise ValueError(f'{description} must contain four numbers')
    if any(
        isinstance(value, bool)
        or not isinstance(value, (int, float))
        or not math.isfinite(value)
        for value in bounds
    ):
        raise ValueError(f'{description} contains invalid coordinates')
    west, south, east, north = bounds
    if west >= east or south >= north:
        raise ValueError(f'{description} bounds are not ordered')
    if west < -180 or east > 180 or south < -90 or north > 90:
        raise ValueError(f'{description} is outside WGS84 bounds')
    return mapping(box(west, south, east, north))


def parse_args(argv=None):
    """Parse the isolated canonical acquisition CLI arguments."""
    parser = argparse.ArgumentParser(
        description=(
            'Collect canonical surface candidates into an empty stage directory; '
            'never publish reviewed sources.'
        )
    )
    parser.add_argument('input_pbf', type=Path)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument(
        '--coverage-bbox',
        nargs=4,
        type=float,
        metavar=('WEST', 'SOUTH', 'EAST', 'NORTH'),
        help='explicit physical frame; defaults to the pinned PBF header bounds',
    )
    parser.add_argument(
        '--provenance',
        type=Path,
        default=DEFAULT_REVIEWED_SOURCES / 'provenance.json',
    )
    parser.add_argument(
        '--context',
        type=Path,
        default=DEFAULT_CONTEXT_SOURCES,
    )
    parser.add_argument('--explicit-shades', type=Path)
    parser.add_argument(
        '--reviewed-sources',
        type=Path,
        default=DEFAULT_REVIEWED_SOURCES,
    )
    parser.add_argument('--green-resolutions', type=Path)
    parser.add_argument(
        '--contracts-directory',
        type=Path,
        default=DEFAULT_CONTRACTS_DIRECTORY,
    )
    return parser.parse_args(argv)


def main(argv=None):
    """Run the stage-only acquisition and report its deterministic counts."""
    args = parse_args(argv)
    extent = None
    if args.coverage_bbox is not None:
        extent = _extent_from_bbox(args.coverage_bbox, 'coverage bbox')
    try:
        report = stage_pbf(
            args.input_pbf,
            args.output,
            extent,
            args.provenance,
            args.context,
            args.explicit_shades,
            args.reviewed_sources,
            args.green_resolutions,
            args.contracts_directory,
        )
    except CanonicalStageError as error:
        print(json.dumps({
            'sourceCounts': error.report['sourceCounts'],
            'geometryProblems': error.report['geometryProblems'],
            'classificationProblems': error.report['classificationProblems'],
            'coverageExtent': error.report['coverageExtent'],
            'coverageExtentSource': error.report['coverageExtentSource'],
            'sourceCoverageExtent': error.report['sourceCoverageExtent'],
            'reviewedDetailBbox': error.report.get('reviewedDetailBbox'),
            'sourceSelection': error.report.get('sourceSelection'),
            'reviewedSourceFiles': error.report.get('reviewedSourceFiles'),
            'retirements': error.report.get('retirements'),
            'ownerFactTransfers': error.report.get('ownerFactTransfers'),
            'candidateCounts': error.report.get('candidateCounts'),
            'schemaValidation': error.report.get('schemaValidation'),
            'localGeometryValidation': error.report.get(
                'localGeometryValidation'
            ),
            'geometryPrecisionFallbacks': error.report.get(
                'geometryPrecisionFallbacks', []
            ),
            'stageErrorSources': error.report.get('stageErrorSources', []),
            'stageError': str(error),
        }, ensure_ascii=False, sort_keys=True), file=sys.stderr)
        return 2
    except ValueError as error:
        print(json.dumps({
            'stageError': str(error),
        }, ensure_ascii=False, sort_keys=True), file=sys.stderr)
        return 2
    print(json.dumps({
        'output': str(args.output.resolve()),
        'sourceCounts': report['sourceCounts'],
        'sourceSelection': report.get('sourceSelection'),
        'candidateCounts': report.get('candidateCounts'),
        'retirements': report.get('retirements'),
        'ownerFactTransfers': report.get('ownerFactTransfers'),
        'geometryPrecisionFallbacks': report.get(
            'geometryPrecisionFallbacks', []
        ),
        'coverageExtent': report['coverageExtent'],
        'coverageExtentSource': report['coverageExtentSource'],
        'reviewedDetailBbox': report.get('reviewedDetailBbox'),
        'geometryProblems': report['geometryProblems'],
    }, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
