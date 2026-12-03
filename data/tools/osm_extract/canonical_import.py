"""Stage-only PBF acquisition for independent canonical surface documents."""

import argparse
import hashlib
import json
import math
import os
import sys
from pathlib import Path

from shapely.geometry import box, mapping, shape
from shapely.ops import unary_union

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
    acquire_administrative,
    acquire_green_areas,
    acquire_physical_surface,
)
from .geometry import rounded_geometry
from .identity import content_version, feature_content_version

REPOSITORY_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_REVIEWED_SOURCES = REPOSITORY_ROOT / 'data/sources'
DOCUMENT_FILES = {
    'administrative': 'administrative.geojson',
    'surface': 'surface.geojson',
    'green-areas': 'green-areas.geojson',
}


class CanonicalStageError(ValueError):
    """A refused stage carrying source counts and geometry diagnostics."""

    def __init__(self, message, report):
        super().__init__(message)
        self.report = report


FEATURE_IDENTITY_PROPERTIES = frozenset({
    'kind', 'entityId', 'entityVersion', 'entityPart', 'sourceMemberships',
    'osmTag',
})
MAPPED_SOURCE_TAGS = frozenset({
    'name', 'name:en', 'name:sr-Latn', 'ISO3166-1', 'ISO3166-2',
    'population', 'addr:housenumber', 'phone', 'website', 'email',
    'opening_hours', 'wheelchair', 'level', 'cuisine', 'wikidata',
    'wikipedia', 'intermittent', 'tunnel',
})
CANONICAL_PROPERTIES = FEATURE_IDENTITY_PROPERTIES | MAPPED_SOURCE_TAGS | {
    'greenAreaEntityId', 'poiKind',
}
POI_KIND_VALUES = {
    'amenity': frozenset({
        'atm', 'bank', 'bar', 'cafe', 'clinic', 'drinking_water', 'fountain',
        'fuel', 'hospital', 'ice_cream', 'pharmacy', 'post_office',
        'restaurant', 'fast_food', 'pub', 'grave_yard',
    }),
    'historic': frozenset({
        'archaeological_site', 'castle', 'city_gate', 'fort', 'memorial',
        'monument', 'ruins',
    }),
    'leisure': frozenset({'playground', 'pitch', 'sports_centre', 'stadium'}),
    'man_made': frozenset({'lighthouse', 'tower'}),
    'shop': frozenset({
        'bakery', 'books', 'clothes', 'convenience', 'florist', 'gift',
        'jewelry', 'kiosk', 'mall', 'supermarket',
    }),
    'tourism': frozenset({
        'attraction', 'camp_site', 'gallery', 'guest_house', 'hostel', 'hotel',
        'museum', 'viewpoint',
    }),
}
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
):
    """Group raw source records into three independently validated documents."""
    _validate_raw_sources(sources)
    context_sources = [] if context_sources is None else context_sources
    shade_sources = [] if shade_sources is None else shade_sources
    if not isinstance(context_sources, list):
        raise ValueError('Natural Earth context sources must be a list')
    if not isinstance(shade_sources, list):
        raise ValueError('Explicit shade sources must be a list')
    source_extent = (
        coverage_extent if source_extent is None else source_extent
    )
    for source in shade_sources:
        _validate_source_record(source, 'shade_sources')
        owner_id = source.get('owner_id')
        if not isinstance(owner_id, str) or not owner_id.strip():
            raise ValueError(
                f"{source['identity']['entityId']}: explicit shade has no owner"
            )
    _validate_unique_source_roles(sources, shade_sources)

    memberships = _physical_memberships(sources, coverage_extent)
    derived_identities = {
        'land': _derived_identity('derived:land', 'land', memberships),
        'ocean': _derived_identity('derived:ocean', 'sea', memberships),
    }
    administrative_features = acquire_administrative(
        sources['country_sources'],
        sources['municipality_sources'],
        source_extent,
    )
    surface_features = acquire_physical_surface(
        sources['coastline_sources'],
        sources['water_area_sources'],
        sources['water_line_sources'],
        coverage_extent,
        derived_identities,
    )
    _assign_derived_memberships(surface_features, sources, coverage_extent)
    green_features = acquire_green_areas(
        sources['green_area_sources'],
        sources['protected_area_sources'],
        shade_sources,
        source_extent,
    )
    if not green_features:
        raise ValueError('No supported green-area source geometry was collected')
    administrative_features.extend(_context_candidates(context_sources))

    candidates = {
        'administrative': _feature_collection(administrative_features),
        'surface': _feature_collection(surface_features),
        'green-areas': _feature_collection(green_features),
    }
    _canonicalize_candidates(candidates, sources, shade_sources)
    validate_canonical_candidates(candidates, coverage_extent)
    return candidates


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


def _physical_memberships(sources, coverage_extent):
    """Collect actual inputs that shape the derived physical polygons."""
    contributors = []
    for collection_name in (
        'coastline_sources', 'water_area_sources'
    ):
        contributors.extend(
            source for source in sources.get(collection_name, [])
            if _intersects_extent(source['geometry'], coverage_extent)
        )
    versions_by_id = {}
    for source in contributors:
        identity = source['identity']
        entity_id = identity['entityId']
        version = identity['entityVersion']
        existing_version = versions_by_id.get(entity_id)
        if existing_version is not None and existing_version != version:
            raise ValueError(
                f'{entity_id}: contributors have conflicting source versions'
            )
        versions_by_id[entity_id] = version
    memberships = [
        {
            'sourceEntityId': entity_id,
            'sourceEntityVersion': version,
        }
        for entity_id, version in sorted(versions_by_id.items())
    ]
    _validate_memberships(memberships, 'derived physical surface')
    return memberships


def _assign_derived_memberships(features, sources, coverage_extent):
    """Record only raw sources touching each completed land/sea boundary."""
    extent = shape(coverage_extent)
    coastline_sources = sources.get('coastline_sources', [])
    water_area_sources = sources.get('water_area_sources', [])
    for feature in features:
        properties = feature['properties']
        if properties.get('kind') not in ('land', 'sea'):
            continue
        geometry = shape(feature['geometry'])
        contributors = []
        contributors.extend(
            source for source in coastline_sources
            if _touches_boundary(
                source['geometry'], geometry.boundary, extent, is_area=False
            )
        )
        contributors.extend(
            source for source in water_area_sources
            if _touches_boundary(
                source['geometry'], geometry.boundary, extent, is_area=True
            )
        )
        memberships = _memberships_for_sources(contributors)
        _validate_memberships(memberships, properties['entityId'])
        properties['sourceMemberships'] = memberships


def _touches_boundary(source_geometry, result_boundary, extent, is_area):
    """Check whether a clipped source line or polygon bounds a result surface."""
    geometry = shape(source_geometry).intersection(extent)
    if geometry.is_empty:
        return False
    source_boundary = geometry.boundary if is_area else geometry
    return source_boundary.intersection(result_boundary).length > 0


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


def _feature_collection(features):
    """Wrap candidates in a plain GeoJSON collection without a schema claim."""
    return {
        'type': 'FeatureCollection',
        'features': features,
    }


def _canonicalize_candidates(candidates, sources, shade_sources):
    """Keep mapped canonical properties and retain raw tags only in reports."""
    source_by_id = {
        source['identity']['entityId']: source
        for collection_name in SOURCE_COLLECTIONS
        for source in sources.get(collection_name, [])
    }
    source_by_id.update({
        source['identity']['entityId']: source for source in shade_sources
    })
    for group_name, collection in candidates.items():
        for feature in collection['features']:
            source_properties = feature['properties']
            source = source_by_id.get(source_properties.get('entityId'))
            properties = {
                name: value
                for name, value in source_properties.items()
                if name in FEATURE_IDENTITY_PROPERTIES
            }
            if source_properties.get('kind') == 'context':
                properties['name'] = source_properties['name']
            if source is not None:
                properties.update(
                    _mapped_source_facts(
                        source['tags'],
                        source_properties['entityId'],
                        source_properties.get('osmTag'),
                    )
                )
            owner_id = source_properties.get('ownerId')
            if owner_id is not None:
                properties['greenAreaEntityId'] = owner_id
            if properties.get('kind') == 'ocean':
                properties['kind'] = 'sea'
            feature['properties'] = properties
            feature['geometry'] = rounded_geometry(feature['geometry'])
            entity_id = feature['properties']['entityId']
            if entity_id.startswith('derived:'):
                feature['properties']['entityVersion'] = (
                    feature_content_version(feature)
                )
        collection['features'] = _sorted_candidate_features(
            collection['features']
        )


def _mapped_source_facts(tags, entity_id, classification_tag):
    """Map selected source facts without copying arbitrary OSM tags."""
    properties = {
        name: tags[name] for name in MAPPED_SOURCE_TAGS if name in tags
    }
    poi_values = [
        (tag_key, tags[tag_key])
        for tag_key, supported_values in POI_KIND_VALUES.items()
        if tags.get(tag_key) in supported_values
        and f'{tag_key}={tags[tag_key]}' != classification_tag
    ]
    distinct_poi_values = sorted({value for _, value in poi_values})
    if len(distinct_poi_values) > 1:
        raise ValueError(
            f'{entity_id}: ambiguous genuine POI roles: '
            + ', '.join(distinct_poi_values)
        )
    if distinct_poi_values:
        properties['poiKind'] = distinct_poi_values[0]

    population = tags.get('population')
    if population is not None:
        population_value = str(population)
        if not population_value.isdigit():
            raise ValueError(f'{entity_id}: invalid mapped population value')
        properties['population'] = int(population_value)

    for source_key, property_name in (
        ('contact:email', 'email'),
        ('contact:phone', 'phone'),
        ('contact:website', 'website'),
    ):
        if property_name not in properties and source_key in tags:
            properties[property_name] = tags[source_key]
    return properties


def _context_candidates(context_sources):
    """Place preserved Natural Earth inputs only in the admin-owned document."""
    features = []
    for source in context_sources:
        _validate_source_record(source, 'context_sources')
        tags = source['tags']
        identity = source['identity']
        if (
            not identity['entityId'].startswith('ne:')
            or not isinstance(identity['entityVersion'], str)
            or not identity['entityVersion'].startswith('sha256:')
        ):
            raise ValueError(
                f"{identity['entityId']}: context needs Natural Earth identity"
            )
        name = tags.get('name')
        if not isinstance(name, str) or not name.strip():
            raise ValueError(
                f"{identity['entityId']}: context source is missing name"
            )
        properties = {'kind': 'context', 'name': name, **identity}
        features.append({
            'type': 'Feature',
            'geometry': source['geometry'],
            'properties': properties,
        })
    return features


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


def validate_canonical_candidates(candidates, coverage_extent):
    """Validate complete identities, source membership, and local geometry."""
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
            if previous_group is not None:
                raise ValueError(
                    f'{entity_id}: duplicate canonical representation in '
                    f'{previous_group} and {group_name}'
                )
            owner_by_id[entity_id] = group_name
    _validate_administrative_geometry(candidates['administrative'])
    _validate_physical_geometry(candidates['surface'], coverage_extent)


def _validate_collection(group_name, collection):
    """Validate one candidate document without using importer-built schemas."""
    if not isinstance(collection, dict):
        raise ValueError(f'{group_name}: expected a collection mapping')
    if collection.get('type') != 'FeatureCollection':
        raise ValueError(f'{group_name}: expected a FeatureCollection')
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
        unexpected = set(properties) - CANONICAL_PROPERTIES
        if unexpected:
            names = ', '.join(sorted(unexpected))
            raise ValueError(f'{entity_id}: unmapped source properties: {names}')
        geometry = _validate_feature_geometry(feature, entity_id)
        kind = properties.get('kind')
        if not isinstance(kind, str) or not kind:
            raise ValueError(f'{entity_id}: candidate has no canonical kind')
        if group_name == 'administrative' and kind not in (
            'country', 'municipality', 'context'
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


def _validate_administrative_geometry(collection):
    """Check country separation and municipality ownership within country."""
    features = collection['features']
    countries = [
        shape(feature['geometry']) for feature in features
        if feature['properties'].get('kind') == 'country'
    ]
    municipalities = [
        feature for feature in features
        if feature['properties'].get('kind') == 'municipality'
    ]
    if not countries:
        raise ValueError('Administrative candidates contain no country geometry')
    country_union = unary_union(countries)
    for index, country in enumerate(countries):
        if any(
            country.intersection(other).area > 0
            for other in countries[index + 1:]
        ):
            raise ValueError('Administrative country polygons overlap')
    for index, feature in enumerate(municipalities):
        municipality = shape(feature['geometry'])
        entity_id = feature['properties']['entityId']
        if not country_union.covers(municipality):
            raise ValueError(f'{entity_id}: municipality lies outside country')
        if any(
            municipality.intersection(shape(other['geometry'])).area > 0
            for other in municipalities[index + 1:]
        ):
            raise ValueError(f'{entity_id}: municipality polygons overlap')


def _validate_physical_geometry(collection, coverage_extent):
    """Require a gap-free, non-overlapping physical candidate partition."""
    extent = shape(coverage_extent)
    polygons = []
    for feature in collection['features']:
        geometry = shape(feature['geometry'])
        if geometry.geom_type not in ('Polygon', 'MultiPolygon'):
            continue
        if not extent.covers(geometry):
            raise ValueError(
                f"{feature['properties']['entityId']}: surface exceeds extent"
            )
        polygons.append((feature['properties']['entityId'], geometry))
    if not polygons:
        raise ValueError('Physical candidates contain no polygon geometry')
    for index, (entity_id, geometry) in enumerate(polygons):
        for other_id, other_geometry in polygons[index + 1:]:
            if geometry.intersection(other_geometry).area > 1e-12:
                raise ValueError(
                    f'{entity_id} overlaps surface candidate {other_id}'
                )
    covered = unary_union([geometry for _, geometry in polygons])
    missing_area = extent.difference(covered).area
    excess_area = covered.difference(extent).area
    if not math.isclose(missing_area, 0, abs_tol=1e-12):
        raise ValueError('Physical candidates do not cover the declared extent')
    if not math.isclose(excess_area, 0, abs_tol=1e-12):
        raise ValueError('Physical candidates extend beyond the declared extent')


def make_source_report(
    sources,
    context_sources=None,
    metadata=None,
    coverage_extent=None,
    shade_sources=None,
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


def stage_candidates(
    candidates,
    output_directory,
    source_report,
    coverage_extent,
    reviewed_sources_directory=None,
):
    """Validate in memory, then write candidates to an empty staging directory."""
    validate_canonical_candidates(candidates, coverage_extent)
    report_text = _json_text(source_report)
    texts = {
        DOCUMENT_FILES[group_name]: _json_text(collection)
        for group_name, collection in candidates.items()
    }
    texts['acquisition-report.json'] = report_text

    output_path = Path(output_directory).resolve()
    reviewed_path = Path(
        reviewed_sources_directory or DEFAULT_REVIEWED_SOURCES
    ).resolve()
    _refuse_reviewed_path(output_path, reviewed_path)
    if output_path.exists():
        if not output_path.is_dir():
            raise ValueError('Stage output must be a directory')
        if any(output_path.iterdir()):
            raise ValueError('Stage output directory must be empty')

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


def stage_pbf(
    input_pbf,
    output_directory,
    coverage_extent,
    provenance_path,
    context_path,
    shade_path=None,
):
    """Collect, group, validate, and stage one pinned PBF without adoption."""
    pbf_path = Path(input_pbf).resolve()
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
    source_extent = pbf_coverage_extent(pbf_path)
    coverage_extent_source = 'pinned PBF header bounds'
    if coverage_extent is None:
        reviewed_bounds = metadata.get('physical_coverage_bbox')
        if reviewed_bounds is None:
            coverage_extent = source_extent
        else:
            coverage_extent = _extent_from_bbox(
                reviewed_bounds, 'reviewed physical_coverage_bbox'
            )
            coverage_extent_source = (
                'reviewed provenance physical_coverage_bbox'
            )
    else:
        coverage_extent_source = 'caller-supplied physical rectangle'
    sources = collect_pbf_sources(pbf_path)
    context_sources = read_context_sources(context_path)
    shade_sources = _read_shade_sources(shade_path)
    report = make_source_report(
        sources,
        context_sources,
        metadata,
        coverage_extent,
        shade_sources,
    )
    report['sourceCoverageExtent'] = source_extent
    report['coverageExtentSource'] = coverage_extent_source
    try:
        candidates = build_canonical_candidates(
            sources,
            coverage_extent,
            context_sources,
            shade_sources,
            source_extent,
        )
    except ValueError as error:
        report['stageError'] = str(error)
        report['stageErrorSources'] = _stage_error_sources(
            sources, context_sources, shade_sources, str(error)
        )
        raise CanonicalStageError(str(error), report) from error
    stage_candidates(
        candidates,
        output_directory,
        report,
        coverage_extent=coverage_extent,
    )
    return report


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
        default=DEFAULT_REVIEWED_SOURCES / 'context-countries.geojson',
    )
    parser.add_argument('--explicit-shades', type=Path)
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
        )
    except CanonicalStageError as error:
        print(json.dumps({
            'sourceCounts': error.report['sourceCounts'],
            'geometryProblems': error.report['geometryProblems'],
            'classificationProblems': error.report['classificationProblems'],
            'coverageExtent': error.report['coverageExtent'],
            'coverageExtentSource': error.report['coverageExtentSource'],
            'sourceCoverageExtent': error.report['sourceCoverageExtent'],
            'stageErrorSources': error.report.get('stageErrorSources', []),
            'stageError': str(error),
        }, ensure_ascii=False, sort_keys=True), file=sys.stderr)
        return 2
    print(json.dumps({
        'output': str(args.output.resolve()),
        'sourceCounts': report['sourceCounts'],
        'geometryProblems': report['geometryProblems'],
    }, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())