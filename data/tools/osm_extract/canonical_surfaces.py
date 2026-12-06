"""Testable raw-source acquisition helpers for independent canonical surface groups.

This module provides pure functions that transform already-collected raw upstream
geometries, tags, and identities into normalized candidate features for three
independent canonical documents: administrative, physical surface, green-areas.
It does not collect from PBF, integrate the OSM CLI, validate the complete
canonical document set, or write snapshots.

Source metadata/identity is passed explicitly. No invented zero coordinates,
missing names, geometry, fake sea, placeholder IDs, or forced municipality
coverage. ID allocation and source memberships for joined surfaces are explicit
caller input. Reviewed land and water polygons partition the physical surface;
source water features retain their identities and unmapped tags.
"""

import json
import re
import unicodedata
from collections import Counter

from shapely import set_precision
from shapely.geometry import LineString
from shapely.geometry import MultiLineString
from shapely.geometry import MultiPolygon
from shapely.geometry import Point
from shapely.geometry import Polygon
from shapely.geometry import box
from shapely.geometry import mapping
from shapely.geometry import shape
from shapely.geometry.polygon import orient
from shapely.ops import polygonize, unary_union
from shapely.prepared import prep
from shapely.strtree import STRtree

from ..geo_area import SQUARE_DEGREES_TO_SQUARE_METRES
from .geometry import COORDINATE_DECIMALS, rounded_geometry
from .identity import feature_content_version

# Keep these kinds aligned with the canonical land-water contract.
GREEN_KINDS = (
    'park', 'garden', 'woods', 'meadow', 'grass', 'scrub', 'sports',
    'cemetery', 'playground',
)
# PBF locations use seven decimal places; noding on that grid gives shared edges.
SURFACE_PRECISION_DEGREES = 0.0000001
SHADE_GRID_SIZE_DEGREES = 10 ** -COORDINATE_DECIMALS
LABEL_LINE_OWNER_KINDS = frozenset((*GREEN_KINDS, 'protected-area'))
LABEL_POINT_OWNER_KINDS = frozenset({
    'lake', 'pond', 'reservoir', 'water', 'basin',
})
UNCONVERTED_SUNLIT = 'aspect is sunlit, not shaded'
UNCONVERTED_OUTSIDE = 'shaded slope has no shared area with a reviewed green area'
UNCONVERTED_UNUSED_AREA = 'no shaded slope portion inside this green area'
UNCONVERTED_NOT_SLOPE = 'feature is not a slope'


def entity_slug(value):
    """Return a lowercase, contract-safe segment for a derived entity ID."""
    normalized = unicodedata.normalize('NFKD', str(value))
    ascii_text = normalized.encode('ascii', 'ignore').decode('ascii').lower()
    return re.sub(r'[^a-z0-9]+', '-', ascii_text).strip('-') or 'unnamed'


def acquire_administrative(
    country_sources,
    municipality_sources,
    coverage_extent,
    annotations_by_entity_id=None,
):
    """Return administrative candidate features from raw OSM relations.

    Args:
        country_sources: Raw polygon records with explicit identity and tags.
        municipality_sources: Raw polygon records with explicit identity and
            tags; in-extent records require an ISO3166-2 tag.
        coverage_extent: Valid WGS84 GeoJSON Polygon or MultiPolygon.

    Returns:
        GeoJSON Features containing the independently clipped country and
        municipality geometries. Municipality sources outside the extent are
        omitted; all nonempty source tags are retained as feature properties.

    Raises:
        ValueError: If source metadata or geometry is invalid, no country
        geometry intersects the extent, or an in-extent municipality lacks
        ISO3166-2.
    """
    extent = _validated_extent(coverage_extent)
    country_sources = _source_list(country_sources, 'country')
    municipality_sources = _source_list(municipality_sources, 'municipality')
    annotations_by_entity_id = (
        {} if annotations_by_entity_id is None else annotations_by_entity_id
    )
    if not isinstance(annotations_by_entity_id, dict):
        raise ValueError('Administrative annotations must be keyed by entity ID')
    features = []

    for source in country_sources:
        tags, identity = _source_metadata(source, 'country')
        geometry = _clip_area_geometry(
            source.get('geometry'), extent, identity['entityId']
        )
        if geometry is None:
            continue
        features.append(_source_feature(geometry, tags, identity, 'country'))

    if not features:
        raise ValueError('No valid country geometry within coverage extent')

    municipality_ids = set()
    for source in municipality_sources:
        tags, identity = _source_metadata(source, 'municipality')
        geometry = _clip_area_geometry(
            source.get('geometry'), extent, identity['entityId']
        )
        if geometry is None:
            continue
        iso_code = tags.get('ISO3166-2')
        if not isinstance(iso_code, str) or not iso_code.strip():
            raise ValueError(
                f"{identity['entityId']}: municipality is missing ISO3166-2"
            )
        municipality_ids.add(identity['entityId'])
        feature = _source_feature(geometry, tags, identity, 'municipality')
        feature['properties'].update(
            _municipality_annotations(
                annotations_by_entity_id, identity['entityId']
            )
        )
        features.append(feature)

    unknown_annotation_ids = set(annotations_by_entity_id) - municipality_ids
    if unknown_annotation_ids:
        entity_id = sorted(unknown_annotation_ids)[0]
        raise ValueError(
            f'{entity_id}: administrative annotation has no municipality owner'
        )

    return _sorted_features(features)


def _municipality_annotations(annotations_by_entity_id, entity_id):
    """Keep only caller-reviewed annotations on their exact municipality."""
    annotations = annotations_by_entity_id.get(entity_id, {})
    if not isinstance(annotations, dict):
        raise ValueError(f'{entity_id}: municipality annotations must be a mapping')
    unsupported = set(annotations) - {'labelPoint'}
    if unsupported:
        fields = ', '.join(sorted(unsupported))
        raise ValueError(f'{entity_id}: unsupported administrative annotations: {fields}')
    return dict(annotations)


def acquire_physical_surface(
    water_area_sources,
    water_line_sources,
    coverage_extent,
    derived_identities,
    country_sources=None,
    context_sources=None,
    inland_sources=None,
):
    """Return land/sea and water candidates from raw physical sources.

    Each source record is a mapping with ``geometry``, ``identity`` and
    ``tags``. Identity mappings require a nonblank ``entityId`` and an
    ``entityVersion`` that is a positive integer or nonblank string. Geometry
    must be valid, nonempty WGS84 GeoJSON; water-line geometry is LineString
    or MultiLineString, and land and water-area geometry is Polygon or MultiPolygon.

    Reviewed country, neighbour, and inland land polygons bound land and
    sea within the coverage extent; coastline geometry is not an input.
    ``water_area_sources`` require ``waterway=riverbank``, ``water`` in
    lake/reservoir/pond/basin/river/canal, ``natural=water``, or
    ``landuse=reservoir``. ``water_line_sources`` require a nonblank
    ``waterway`` tag. Clipped source water features retain their identity and
    unmapped tags; the classification tag is represented by ``kind`` and
    ``osmTag`` instead of being copied again.

    ``derived_identities`` is keyed by ``land`` and ``ocean``; ocean is
    emitted as ``sea``. Reviewed inland polygons retain their own identity.
    Each nonempty derived polygon needs a value with required identity fields.
    All supplied identity fields, including ``sourceMemberships``, are passed
    through unchanged. Source memberships must be supplied by the caller;
    they are never inferred or fabricated.

    Returns only land/sea polygons and clipped source water-area/water-line
    features. Administrative and green-area sources are not included.
    """
    extent = _validated_extent(coverage_extent)
    reviewed_land = _source_list(country_sources, 'reviewed land')
    if not reviewed_land:
        raise ValueError('Reviewed land sources cannot be empty')
    return _acquire_reviewed_land_surface(
        reviewed_land,
        _source_list(context_sources or [], 'context'),
        _source_list(inland_sources or [], 'inland land'),
        _source_list(water_area_sources, 'water area'),
        _source_list(water_line_sources, 'water line'), extent, derived_identities,
    )


def _acquire_reviewed_land_surface(
    country_sources, context_sources, inland_sources, water_area_sources,
    water_line_sources, extent, derived_identities,
):
    """Partition the frame using reviewed country, neighbour, and inland land."""
    extent = set_precision(extent, SURFACE_PRECISION_DEGREES)
    country_geometries = [
        _clip_area_geometry(source['geometry'], extent, source['identity']['entityId'])
        for source in country_sources
    ]
    country = unary_union([
        set_precision(geometry, SURFACE_PRECISION_DEGREES)
        for geometry in country_geometries if geometry is not None
    ])
    water_geometries, water_features = _collect_water_area_features(
        water_area_sources, extent
    )
    water_geometries = [
        set_precision(geometry, SURFACE_PRECISION_DEGREES)
        for geometry in water_geometries
    ]
    context_inputs = []
    land_sources = [
        *((source, True) for source in sorted(
            context_sources, key=lambda item: item['identity']['entityId']
        )),
        *((source, False) for source in sorted(
            inland_sources, key=lambda item: item['identity']['entityId']
        )),
    ]
    for source, snap_to_grid in land_sources:
        tags, identity = _source_metadata(source, 'context')
        source_extent = extent if snap_to_grid else box(*extent.bounds)
        geometry = _clip_area_geometry(source['geometry'], source_extent, identity['entityId'])
        if geometry is None:
            continue
        if snap_to_grid:
            geometry = set_precision(geometry, SURFACE_PRECISION_DEGREES)
        tags.pop('kind', None)
        context_inputs.append((geometry, tags, identity))
    land, sea, context_areas, water_areas = _partition_reviewed_areas(
        extent, country, context_inputs, water_geometries
    )
    context_features = [
        _source_feature(geometry, tags, identity, 'land')
        for geometry, (_, tags, identity) in zip(context_areas, context_inputs)
        if not geometry.is_empty
    ]
    for feature, geometry in zip(water_features, water_areas):
        feature['geometry'] = mapping(geometry)
    features = []
    for kind, identity_kind, geometry in (
        ('land', 'land', land), ('sea', 'ocean', sea),
    ):
        if not geometry.is_empty and geometry.area > 0:
            features.append(_derived_feature(
                geometry, kind, _derived_identity(derived_identities, identity_kind)
            ))
    return _sorted_features([
        *features, *context_features, *water_features,
        *_water_line_features(water_line_sources, extent),
    ])


def _partition_reviewed_areas(extent, country, context_inputs, water_geometries):
    """Node all boundaries once so neighbouring owners share exact edges."""
    context_geometries = [item[0] for item in context_inputs]
    boundaries = [
        extent.boundary, country.boundary,
        *(geometry.boundary for geometry in context_geometries),
        *(geometry.boundary for geometry in water_geometries),
    ]
    cells = polygonize(unary_union(boundaries))
    water_index = STRtree(water_geometries)
    land_cells = []
    sea_cells = []
    context_cells = [[] for _ in context_geometries]
    water_cells = [[] for _ in water_geometries]
    for cell in cells:
        point = cell.representative_point()
        water_indices = [
            int(index) for index in water_index.query(point)
            if water_geometries[int(index)].covers(point)
        ]
        if water_indices:
            for index in water_indices:
                water_cells[index].append(cell)
        elif country.covers(point):
            land_cells.append(cell)
        else:
            context_index = next((
                index for index, geometry in enumerate(context_geometries)
                if geometry.covers(point)
            ), None)
            if context_index is None:
                sea_cells.append(cell)
            else:
                context_cells[context_index].append(cell)
    return (
        unary_union(land_cells), unary_union(sea_cells),
        [unary_union(group) for group in context_cells],
        [unary_union(group) for group in water_cells],
    )


def _collect_water_area_features(sources, extent):
    """Clip and classify named source water areas without merging their identity."""
    geometries = []
    features = []
    for source in sources:
        tags, identity = _source_metadata(source, 'water area')
        kind, osm_tag = _water_area_rule(tags)
        geometry = _clip_area_geometry(
            source.get('geometry'), extent, identity['entityId']
        )
        if geometry is None:
            continue
        geometries.append(geometry)
        features.append(
            _source_feature(
                geometry, tags, identity, kind, {'osmTag': osm_tag}
            )
        )
    return geometries, features


def _water_line_features(sources, extent):
    """Clip waterway lines and retain each source identity and attributes."""
    features = []
    for source in sources:
        tags, identity = _source_metadata(source, 'water line')
        kind = tags.get('waterway')
        if not isinstance(kind, str) or not kind.strip():
            raise ValueError(
                f"{identity['entityId']}: water line is missing waterway tag"
            )
        geometry = _clip_line_geometry(
            source.get('geometry'), extent, identity['entityId']
        )
        if geometry is None:
            continue
        features.append(
            _source_feature(
                geometry,
                tags,
                identity,
                kind,
                {'osmTag': f'waterway={kind}'},
            )
        )
    return features


def _water_area_rule(tags):
    """Return a mapped water kind and its source-defining OSM tag."""
    if tags.get('waterway') == 'riverbank':
        return 'river', 'waterway=riverbank'
    water_kind = tags.get('water')
    if water_kind in ('lake', 'reservoir', 'pond', 'basin', 'river', 'canal'):
        return water_kind, f'water={water_kind}'
    if tags.get('natural') == 'water':
        if water_kind:
            return 'water', f'water={water_kind}'
        return 'water', 'natural=water'
    if tags.get('landuse') == 'reservoir':
        return 'reservoir', 'landuse=reservoir'
    raise ValueError('Water area source has no supported water tags')


def acquire_green_areas(
    green_area_sources,
    protected_area_sources,
    shade_sources,
    coverage_extent,
):
    """Return independent green, protected-area, and explicit shade features.

    Inputs are clipped only to coverage. Green geometry is not modified from
    water or administrative boundaries; slope-derived shades are assembled
    separately by the canonical importer.
    """
    extent = _validated_extent(coverage_extent)
    green_area_sources = _source_list(green_area_sources, 'green area')
    protected_area_sources = _source_list(
        protected_area_sources, 'protected area'
    )
    shade_sources = _source_list(shade_sources, 'shade')
    green_features = _green_area_features(green_area_sources, extent)
    protected_features = _protected_area_features(
        protected_area_sources, extent
    )
    owner_features = [*green_features, *protected_features]
    owner_ids = {
        feature['properties']['entityId'] for feature in owner_features
    }
    shade_features = _shade_features(shade_sources, extent, owner_ids)
    features = [*owner_features, *shade_features]
    return _sorted_features(features)


def attach_green_area_label_lines(owner_features, placements):
    """Store reviewed label lines on matching green owners and report refusals."""
    if not isinstance(placements, list):
        raise ValueError('Green-area label-line placements must be a list')
    features, owners_by_id = _index_label_owners(owner_features)
    placements_by_id = _index_label_placements(placements)
    report = _attach_label_placements(owners_by_id, placements_by_id)
    report['namedOwnersWithoutSeed'] = _named_owners_without_seed(
        features, placements_by_id
    )
    return features, report


def attach_surface_label_points(surface_features, placements):
    """Store reviewed label points on the owner part that contains each point."""
    if not isinstance(placements, list):
        raise ValueError('Surface label-point placements must be a list')
    features = [
        {**feature, 'properties': dict(feature['properties'])}
        for feature in surface_features
    ]
    owners_by_id = {}
    for feature in features:
        entity_id = feature['properties']['entityId']
        owners_by_id.setdefault(entity_id, []).append(feature)
    placements_by_id = {}
    for placement in placements:
        if not isinstance(placement, dict):
            raise ValueError('Surface label-point placement must be an object')
        entity_id = placement.get('entityId')
        if not isinstance(entity_id, str) or not entity_id.strip():
            raise ValueError('Surface label-point placement has no entityId')
        placements_by_id.setdefault(entity_id, []).append(placement)

    report = {
        'attachedEntityIds': [],
        'unmatchedSeedEntityIds': [],
        'ambiguousSeedEntityIds': [],
        'contractBlockedPlacements': [],
    }
    for entity_id, owner_placements in sorted(placements_by_id.items()):
        owners = owners_by_id.get(entity_id, [])
        if not owners:
            report['unmatchedSeedEntityIds'].append(entity_id)
            continue
        if len(owner_placements) != 1:
            report['ambiguousSeedEntityIds'].append(entity_id)
            continue
        owner_kind = owners[0]['properties'].get('kind')
        if owner_kind not in LABEL_POINT_OWNER_KINDS:
            report['contractBlockedPlacements'].append({
                'entityId': entity_id,
                'kind': owner_kind,
                'reason': 'surface contract does not allow labelPoint for this kind',
            })
            continue
        label_point = owner_placements[0].get('labelPoint')
        if (
            not isinstance(label_point, list)
            or len(label_point) != 2
            or not all(isinstance(value, (int, float)) for value in label_point)
        ):
            raise ValueError(f'{entity_id}: surface labelPoint must be a coordinate pair')
        label_owner = _label_point_owner(owners, label_point)
        if label_owner is None:
            report['unmatchedSeedEntityIds'].append(entity_id)
            continue
        label_owner['properties']['labelPoint'] = label_point
        report['attachedEntityIds'].append(entity_id)
    return features, report


def _label_point_owner(owners, label_point):
    """Return the deterministic owner part whose union contains a label point."""
    point = Point(label_point)
    owner_geometries = [shape(owner['geometry']) for owner in owners]
    owner_geometry = unary_union(owner_geometries)
    if not owner_geometry.covers(point):
        return None
    containing_owners = [
        owner for owner, geometry in zip(owners, owner_geometries)
        if geometry.covers(point)
    ]
    return min(
        containing_owners,
        key=lambda owner: owner['properties'].get('entityPart', 0),
    )


def _index_label_owners(owner_features):
    """Copy owner properties and index owners by exact canonical identity."""
    features = []
    owners_by_id = {}
    for owner in owner_features:
        feature = {**owner, 'properties': dict(owner['properties'])}
        features.append(feature)
        entity_id = feature['properties']['entityId']
        owners_by_id.setdefault(entity_id, []).append(feature)
    return features, owners_by_id


def _index_label_placements(placements):
    """Group reviewed line seeds by owner ID without resolving duplicates."""
    placements_by_id = {}
    for placement in placements:
        if not isinstance(placement, dict):
            raise ValueError('Green-area label-line placement must be an object')
        entity_id = placement.get('entityId')
        if not isinstance(entity_id, str) or not entity_id.strip():
            raise ValueError('Green-area label-line placement has no entityId')
        placements_by_id.setdefault(entity_id, []).append(placement)
    return placements_by_id


def _attach_label_placements(owners_by_id, placements_by_id):
    """Attach unique supported placements and report unresolved identities."""
    report = {
        'attachedEntityIds': [],
        'unmatchedSeedEntityIds': [],
        'ambiguousSeedEntityIds': [],
        'contractBlockedPlacements': [],
    }
    for entity_id, owner_placements in sorted(placements_by_id.items()):
        owners = owners_by_id.get(entity_id, [])
        if len(owner_placements) != 1 or len(owners) > 1:
            report['ambiguousSeedEntityIds'].append(entity_id)
            continue
        if not owners:
            report['unmatchedSeedEntityIds'].append(entity_id)
            continue
        owner = owners[0]
        owner_kind = owner['properties'].get('kind')
        if owner_kind not in LABEL_LINE_OWNER_KINDS:
            report['contractBlockedPlacements'].append({
                'entityId': entity_id,
                'kind': owner_kind,
                'reason': 'green-area contract does not allow labelLine for this kind',
            })
            continue
        label_line = owner_placements[0].get('labelLine')
        _validated_geometry(
            {'type': 'LineString', 'coordinates': label_line},
            f'{entity_id} labelLine',
            {'LineString'},
        )
        owner['properties']['labelLine'] = label_line
        report['attachedEntityIds'].append(entity_id)
    return report


def _named_owners_without_seed(features, placements_by_id):
    """List named label owners that have no placement record at all."""
    return sorted({
        feature['properties']['entityId']
        for feature in features
        if (
            feature['properties'].get('kind') in LABEL_LINE_OWNER_KINDS
            and isinstance(feature['properties'].get('name'), str)
            and feature['properties']['name'].strip()
            and feature['properties']['entityId'] not in placements_by_id
        )
    })


def derive_green_area_shades(owner_features, slope_features):
    """Clip shaded slope pieces to green owners and merge one shade per owner."""
    if not isinstance(slope_features, list):
        raise ValueError('Reviewed slope features must be a list')
    green_areas = _green_shade_areas(owner_features)
    groups_by_owner, slope_counts, unconverted = (
        _collect_green_slope_contributions(green_areas, slope_features)
    )
    shade_features, shade_output = _build_green_area_shades(
        green_areas, groups_by_owner
    )
    report = _green_area_shade_report(
        green_areas,
        slope_features,
        slope_counts,
        shade_features,
        shade_output,
        unconverted,
    )
    return shade_features, report


def _green_area_features(sources, extent):
    """Return supported green-area features without intersecting other groups."""
    features = []
    for source in sources:
        tags, identity = _source_metadata(source, 'green area')
        geometry = _clip_area_geometry(
            source.get('geometry'), extent, identity['entityId']
        )
        if geometry is None:
            continue
        kind, osm_tag = _green_area_rule(tags)
        features.append(
            _source_feature(
                geometry, tags, identity, kind, {'osmTag': osm_tag}
            )
        )
    return features


def _protected_area_features(sources, extent):
    """Return named protected-area source features."""
    features = []
    for source in sources:
        tags, identity = _source_metadata(source, 'protected area')
        geometry = _clip_area_geometry(
            source.get('geometry'), extent, identity['entityId']
        )
        if geometry is None:
            continue
        osm_tag = _protected_area_rule(tags, identity['entityId'])
        features.append(
            _source_feature(
                geometry,
                tags,
                identity,
                'protected-area',
                {'osmTag': osm_tag},
            )
        )
    return features


def _green_shade_areas(owner_features):
    """Prepare supported green owners for shaded-slope clipping."""
    areas = []
    seen_owner_ids = set()
    for feature in owner_features:
        properties = feature['properties']
        kind = properties.get('kind')
        if kind not in GREEN_KINDS:
            continue
        entity_id = properties.get('entityId')
        if not isinstance(entity_id, str) or not entity_id.strip():
            raise ValueError('Green-area shade owner has no entityId')
        if entity_id in seen_owner_ids:
            raise ValueError(f'{entity_id}: duplicate green-area shade owner')
        seen_owner_ids.add(entity_id)
        geometry = _validated_geometry(
            feature.get('geometry'), entity_id, {'Polygon', 'MultiPolygon'}
        )
        areas.append({
            'entityId': entity_id,
            'kind': kind,
            'geometry': geometry,
            'prepared': prep(geometry),
        })
    return sorted(areas, key=lambda area: area['entityId'])


def _add_slope_to_owners(
    slope_geometry,
    source_id,
    source_version,
    green_areas,
    groups_by_owner,
):
    """Collect each positive-area slope intersection and its source version."""
    has_contribution = False
    for area in green_areas:
        if not area['prepared'].intersects(slope_geometry):
            continue
        clipped = _polygonal_geometry(
            slope_geometry.intersection(area['geometry'])
        )
        if clipped is None:
            continue
        group = groups_by_owner[area['entityId']]
        group['pieces'].append(clipped)
        previous_version = group['sourceVersions'].get(source_id)
        if previous_version is not None and previous_version != source_version:
            raise ValueError(f'{source_id}: conflicting shaded-slope versions')
        group['sourceVersions'][source_id] = source_version
        has_contribution = True
    return has_contribution


def _collect_green_slope_contributions(green_areas, slope_features):
    """Clip shaded slopes into owner groups and report every non-contribution."""
    groups_by_owner = {
        area['entityId']: {'pieces': [], 'sourceVersions': {}}
        for area in green_areas
    }
    slope_counts = {
        'shaded': 0,
        'nonShaded': 0,
        'nonSlope': 0,
        'byAspect': Counter(),
    }
    unconverted = []
    seen_slope_ids = set()

    for slope in slope_features:
        properties = _slope_properties(slope)
        source_id = properties['entityId']
        kind = properties.get('kind')
        aspect = properties.get('aspect')
        slope_counts['byAspect'][aspect] += 1
        if kind != 'slope':
            slope_counts['nonSlope'] += 1
            unconverted.append(_unconverted_record(
                source_id, kind, UNCONVERTED_NOT_SLOPE
            ))
            continue
        if aspect != 'shaded':
            slope_counts['nonShaded'] += 1
            unconverted.append(_unconverted_record(
                source_id, kind, UNCONVERTED_SUNLIT
            ))
            continue

        source_version = properties.get('entityVersion')
        if not _is_valid_surface_version(source_version):
            raise ValueError(f'{source_id}: shaded slope has invalid version')
        if source_id in seen_slope_ids:
            raise ValueError(f'{source_id}: duplicate shaded slope identity')
        seen_slope_ids.add(source_id)
        slope_counts['shaded'] += 1
        slope_geometry = _validated_geometry(
            slope.get('geometry'), source_id, {'Polygon', 'MultiPolygon'}
        )
        has_contribution = _add_slope_to_owners(
            slope_geometry,
            source_id,
            source_version,
            green_areas,
            groups_by_owner,
        )
        if not has_contribution:
            unconverted.append(_unconverted_record(
                source_id, kind, UNCONVERTED_OUTSIDE
            ))
    return groups_by_owner, slope_counts, unconverted


def _slope_properties(slope):
    """Require source identity properties needed for slope counts and lineage."""
    if not isinstance(slope, dict):
        raise ValueError('Reviewed slope feature must be an object')
    properties = slope.get('properties')
    if not isinstance(properties, dict):
        raise ValueError('Reviewed slope feature has no properties')
    entity_id = properties.get('entityId')
    if not isinstance(entity_id, str) or not entity_id.strip():
        raise ValueError('Reviewed slope feature has no entityId')
    return properties


def _unconverted_record(entity_id, kind, reason):
    """Build a stable report record for an input not used by a shade."""
    return {
        'entityId': entity_id,
        'kind': kind if isinstance(kind, str) else '',
        'reason': reason,
    }


def _build_green_area_shades(green_areas, groups_by_owner):
    """Build one derived shade and lineage report for every contributing owner."""
    shade_features = []
    source_slopes_by_shade = {}
    geometry_measurements = {}
    shades_by_kind = Counter()
    green_areas_without_shades = []
    seen_shade_ids = {}
    unconverted = []

    for area in green_areas:
        group = groups_by_owner[area['entityId']]
        if not group['pieces']:
            green_areas_without_shades.append(area['entityId'])
            unconverted.append(_unconverted_record(
                area['entityId'], area['kind'], UNCONVERTED_UNUSED_AREA
            ))
            continue
        entity_id = f"derived:shade-{entity_slug(area['entityId'])}"
        _ensure_unique_shade_id(entity_id, area['entityId'], seen_shade_ids)
        geometry, measurements = _published_shade_geometry(group['pieces'], area)
        source_slopes = _source_slopes(group['sourceVersions'])
        memberships = _slope_source_memberships(source_slopes)
        shade_feature = _shade_feature(
            entity_id, area['entityId'], geometry, memberships
        )
        shade_features.append(shade_feature)
        source_slopes_by_shade[entity_id] = source_slopes
        geometry_measurements[entity_id] = measurements
        shades_by_kind[area['kind']] += 1

    shade_features.sort(key=lambda feature: feature['properties']['entityId'])
    return shade_features, {
        'sourceSlopesByShade': source_slopes_by_shade,
        'geometryMeasurements': geometry_measurements,
        'shadesByKind': shades_by_kind,
        'greenAreasWithoutShade': green_areas_without_shades,
        'unconverted': unconverted,
    }


def _ensure_unique_shade_id(entity_id, owner_id, seen_shade_ids):
    """Reject owner slug collisions instead of producing duplicate shade IDs."""
    previous_owner_id = seen_shade_ids.get(entity_id)
    if previous_owner_id is not None:
        raise ValueError(
            f'{entity_id}: derived shade identity collides for '
            f'{previous_owner_id} and {owner_id}'
        )
    seen_shade_ids[entity_id] = owner_id


def _source_slopes(source_versions):
    """Return sorted slope identities in the report's established field names."""
    return [
        {'entityId': source_id, 'entityVersion': source_version}
        for source_id, source_version in sorted(source_versions.items())
    ]


def _slope_source_memberships(source_slopes):
    """Translate report identities to the canonical source-membership contract."""
    return [
        {
            'sourceEntityId': slope['entityId'],
            'sourceEntityVersion': slope['entityVersion'],
        }
        for slope in source_slopes
    ]


def _green_area_shade_report(
    green_areas,
    slope_features,
    slope_counts,
    shade_features,
    shade_output,
    unconverted,
):
    """Summarize input slopes, derived shades, lineage and geometry precision."""
    unconverted.extend(shade_output['unconverted'])
    unconverted.sort(
        key=lambda item: (item['kind'], item['entityId'], item['reason'])
    )
    unconverted_counts = Counter({
        UNCONVERTED_SUNLIT: 0,
        UNCONVERTED_OUTSIDE: 0,
        UNCONVERTED_UNUSED_AREA: 0,
        UNCONVERTED_NOT_SLOPE: 0,
    })
    unconverted_counts.update(item['reason'] for item in unconverted)
    green_counts = Counter(area['kind'] for area in green_areas)
    return {
        'inputs': {
            'greenAreas': len(green_areas),
            'greenAreasByKind': dict(sorted(green_counts.items())),
            'greenKinds': sorted(GREEN_KINDS),
            'slopes': len(slope_features),
            'slopesByAspect': dict(sorted(
                slope_counts['byAspect'].items(),
                key=lambda item: str(item[0]),
            )),
            'shadedSlopes': slope_counts['shaded'],
        },
        'outputs': {
            'shades': len(shade_features),
            'shadesByKind': dict(sorted(shade_output['shadesByKind'].items())),
            'geometry': 'one six-decimal MultiPolygon shade per green area with shaded slope area',
            'coordinateDecimals': COORDINATE_DECIMALS,
            'containment': 'published shade must be covered by its green area',
        },
        'greenAreaOwnersWithoutShade': len(
            shade_output['greenAreasWithoutShade']
        ),
        'greenAreasWithoutShade': shade_output['greenAreasWithoutShade'],
        'nonShadedSlopes': slope_counts['nonShaded'],
        'nonSlopeFeatures': slope_counts['nonSlope'],
        'sourceSlopesByShade': {
            entity_id: shade_output['sourceSlopesByShade'][entity_id]
            for entity_id in sorted(shade_output['sourceSlopesByShade'])
        },
        'geometryPrecision': _shade_geometry_precision_report(
            shade_output['geometryMeasurements']
        ),
        'unconverted': unconverted,
        'unconvertedByReason': dict(sorted(unconverted_counts.items())),
    }


def _shade_geometry_precision_report(geometry_measurements):
    """Summarize published shade rounding against exact clipped intersections."""
    by_shade = {
        entity_id: {
            'areaDifferenceSquareMetres': round(
                measurements['areaDifferenceSquareMetres'], 6
            ),
            'greenOutlineBoundaryShare': round(
                measurements['sharedBoundaryLength']
                / measurements['boundaryLength'],
                12,
            ),
        }
        for entity_id, measurements in sorted(geometry_measurements.items())
    }
    total_shared = sum(
        measurements['sharedBoundaryLength']
        for measurements in geometry_measurements.values()
    )
    total_boundary = sum(
        measurements['boundaryLength']
        for measurements in geometry_measurements.values()
    )
    shared_boundary_share = total_shared / total_boundary if total_boundary else 0
    return {
        'reference': 'exact clipped union and reviewed green area outline',
        'byShade': by_shade,
        'total': {
            'areaDifferenceSquareMetres': round(sum(
                measurements['areaDifferenceSquareMetres']
                for measurements in geometry_measurements.values()
            ), 6),
            'greenOutlineBoundaryShare': round(shared_boundary_share, 12),
        },
    }


def _is_valid_surface_version(version):
    """Recognize OSM revisions and content hashes used by reviewed slopes."""
    if isinstance(version, int) and not isinstance(version, bool):
        return version > 0
    return (
        isinstance(version, str)
        and len(version) == 71
        and version.startswith('sha256:')
        and all(character in '0123456789abcdef' for character in version[7:])
    )


def _shade_feature(entity_id, owner_id, geometry, memberships):
    """Build one derived shade with slope lineage and an explicit owner link."""
    feature = {
        'type': 'Feature',
        'geometry': geometry,
        'properties': {
            'kind': 'shade',
            'entityId': entity_id,
            'sourceMemberships': memberships,
            'greenAreaEntityId': owner_id,
        },
    }
    feature['properties']['entityVersion'] = feature_content_version(feature)
    return feature


def _published_shade_geometry(pieces, area):
    """Round clipped shade pieces to six decimals without losing containment."""
    exact_union = unary_union(pieces)
    rounded_union = set_precision(
        exact_union, SHADE_GRID_SIZE_DEGREES, mode='valid_output'
    )
    contained_union = _snap_escaping_vertices(rounded_union, area)
    polygon_parts = _polygon_components(contained_union)
    if not polygon_parts:
        raise ValueError(
            f"{area['entityId']}: shade collapses at "
            f'{COORDINATE_DECIMALS} decimals'
        )
    multipolygon = _oriented_polygonal(MultiPolygon(polygon_parts))
    geometry = rounded_geometry(mapping(multipolygon))
    published_geometry = shape(geometry)
    if not area['geometry'].covers(published_geometry):
        raise ValueError(
            f"derived:shade-{entity_slug(area['entityId'])}: shade is not "
            f"inside {area['entityId']}"
        )
    boundary = published_geometry.boundary
    shared_boundary_length = boundary.intersection(
        area['geometry'].boundary
    ).length
    return geometry, {
        'areaDifferenceSquareMetres': (
            published_geometry.symmetric_difference(exact_union).area
            * SQUARE_DEGREES_TO_SQUARE_METRES
        ),
        'sharedBoundaryLength': shared_boundary_length,
        'boundaryLength': boundary.length,
    }


def _snap_escaping_vertices(geometry, area):
    """Snap rounded boundary vertices back onto the covered owner grid."""
    polygons = _polygon_components(geometry)
    snapped_polygons = []
    for polygon in polygons:
        exterior = _snap_ring_to_owner(polygon.exterior, area)
        interiors = [
            _snap_ring_to_owner(interior, area)
            for interior in polygon.interiors
        ]
        snapped_polygons.append(Polygon(exterior, interiors))
    if not snapped_polygons:
        return MultiPolygon()
    snapped_geometry = (
        snapped_polygons[0]
        if len(snapped_polygons) == 1
        else MultiPolygon(snapped_polygons)
    )
    if not snapped_geometry.is_valid:
        raise ValueError(f"{area['entityId']}: snapping produced an invalid shade")
    return snapped_geometry


def _snap_ring_to_owner(ring, area):
    """Return a closed ring whose vertices stay covered by the green owner."""
    coordinates = [
        _nearest_owner_grid_point(coordinate, area)
        for coordinate in ring.coords
    ]
    coordinates[-1] = coordinates[0]
    return coordinates


def _nearest_owner_grid_point(coordinate, area):
    """Return the nearest covered grid point for one rounded vertex."""
    longitude, latitude = coordinate[:2]
    point = Point(longitude, latitude)
    if area['prepared'].covers(point):
        return longitude, latitude
    covered_neighbours = []
    for longitude_step in (-1, 0, 1):
        for latitude_step in (-1, 0, 1):
            candidate = (
                round(
                    longitude + longitude_step * SHADE_GRID_SIZE_DEGREES,
                    COORDINATE_DECIMALS,
                ),
                round(
                    latitude + latitude_step * SHADE_GRID_SIZE_DEGREES,
                    COORDINATE_DECIMALS,
                ),
            )
            if area['prepared'].covers(Point(*candidate)):
                distance = abs(longitude_step) + abs(latitude_step)
                covered_neighbours.append((distance, candidate))
    if not covered_neighbours:
        raise ValueError(
            f"{area['entityId']}: no reviewed grid point covers "
            f'{(longitude, latitude)}'
        )
    return min(covered_neighbours)[1]


def _shade_features(sources, extent, owner_ids):
    """Return explicit shades only when their source owner is present."""
    features = []
    for source in sources:
        tags, identity = _source_metadata(source, 'shade')
        owner_id = source.get('owner_id')
        if not isinstance(owner_id, str) or not owner_id.strip():
            raise ValueError(
                f"{identity['entityId']}: shade is missing owner ID"
            )
        if owner_id not in owner_ids:
            raise ValueError(
                f"{identity['entityId']}: shade owner {owner_id} "
                'is not a green or protected area source'
            )
        geometry = _clip_area_geometry(
            source.get('geometry'), extent, identity['entityId']
        )
        if geometry is None:
            continue
        kind, osm_tag = _shade_rule(tags)
        if geometry.geom_type == 'Polygon':
            geometry = MultiPolygon([geometry])
        features.append(
            _source_feature(
                geometry,
                tags,
                identity,
                kind,
                {'ownerId': owner_id, 'osmTag': osm_tag},
            )
        )
    return features


def _source_list(sources, label):
    """Materialize one caller-provided source collection with a clear error."""
    if sources is None or isinstance(sources, (str, bytes, dict)):
        raise ValueError(
            f'{label} sources must be an iterable of source records'
        )
    try:
        return list(sources)
    except TypeError as error:
        raise ValueError(
            f'{label} sources must be an iterable of source records'
        ) from error


def _source_metadata(source, label):
    """Validate and copy the tags and identity of one raw source record."""
    if not isinstance(source, dict):
        raise ValueError(f'{label} source must be a mapping')
    tags = source.get('tags')
    if not isinstance(tags, dict):
        raise ValueError(f'{label} source is missing raw tags')
    identity = _validated_identity(source.get('identity'), label)
    return dict(tags), identity


def _validated_identity(identity, label):
    """Require explicit identity and revision metadata without inventing it."""
    if not isinstance(identity, dict):
        raise ValueError(f'{label} source is missing identity metadata')
    entity_id = identity.get('entityId')
    if not isinstance(entity_id, str) or not entity_id.strip():
        raise ValueError(f'{label} source is missing entityId')
    version = identity.get('entityVersion')
    is_positive_integer = (
        isinstance(version, int) and not isinstance(version, bool) and version > 0
    )
    is_revision_token = isinstance(version, str) and bool(version.strip())
    if not is_positive_integer and not is_revision_token:
        raise ValueError(f'{label} source is missing a valid entityVersion')
    return dict(identity)


def _validated_extent(coverage_extent):
    """Return a valid polygonal coverage boundary or explain why it is invalid."""
    return _validated_geometry(
        coverage_extent, 'coverage extent', {'Polygon', 'MultiPolygon'}
    )


def _validated_geometry(geometry_value, label, expected_types):
    """Parse a geometry and reject empty, invalid, or unexpected shapes."""
    try:
        geometry = shape(geometry_value)
    except (AttributeError, KeyError, TypeError, ValueError) as error:
        raise ValueError(f'{label} has invalid geometry: {error}') from error
    if geometry.is_empty or not geometry.is_valid:
        raise ValueError(f'{label} geometry must be nonempty and valid')
    if geometry.geom_type not in expected_types:
        expected = ', '.join(sorted(expected_types))
        raise ValueError(
            f'{label} geometry must be one of {expected}; '
            f'got {geometry.geom_type}'
        )
    has_no_area = (
        geometry.geom_type in ('Polygon', 'MultiPolygon')
        and geometry.area <= 0
    )
    if has_no_area:
        raise ValueError(f'{label} geometry has no area')
    has_no_length = (
        geometry.geom_type in ('LineString', 'MultiLineString')
        and geometry.length <= 0
    )
    if has_no_length:
        raise ValueError(f'{label} geometry has no length')
    minimum_longitude, minimum_latitude, maximum_longitude, maximum_latitude = (
        geometry.bounds
    )
    is_outside_wgs84 = (
        minimum_longitude < -180
        or maximum_longitude > 180
        or minimum_latitude < -90
        or maximum_latitude > 90
    )
    if is_outside_wgs84:
        raise ValueError(
            f'{label} geometry must use WGS84 longitude/latitude coordinates'
        )
    return geometry


def _clip_area_geometry(geometry_value, extent, label):
    """Clip a valid source polygon and keep only polygonal results."""
    geometry = _validated_geometry(
        geometry_value, label, {'Polygon', 'MultiPolygon'}
    )
    clipped = geometry.intersection(extent)
    polygonal = _polygonal_geometry(clipped)
    if polygonal is None:
        return None
    if not polygonal.is_valid:
        raise ValueError(f'{label} produced invalid geometry after clipping')
    return _oriented_polygonal(polygonal)


def _polygonal_geometry(geometry):
    """Extract and union polygon parts without treating lines as areas."""
    polygons = _polygon_components(geometry)
    if not polygons:
        return None
    polygonal = unary_union(polygons)
    if polygonal.is_empty or polygonal.area <= 0:
        return None
    if polygonal.geom_type not in ('Polygon', 'MultiPolygon'):
        raise ValueError('Clipped source did not produce polygonal geometry')
    return polygonal


def _polygon_components(geometry):
    """Return polygon members from polygonal or collection geometry."""
    if geometry.geom_type == 'Polygon':
        return [geometry] if geometry.area > 0 else []
    if geometry.geom_type in ('MultiPolygon', 'GeometryCollection'):
        polygons = []
        for component in geometry.geoms:
            polygons.extend(_polygon_components(component))
        return polygons
    return []


def _oriented_polygonal(geometry):
    """Apply RFC 7946 exterior/interior ring winding to polygon output."""
    if geometry.geom_type == 'Polygon':
        return orient(geometry, sign=1.0)
    return MultiPolygon([orient(part, sign=1.0) for part in geometry.geoms])


def _clip_line_geometry(geometry_value, extent, label):
    """Clip valid linework and discard point-only boundary intersections."""
    geometry = _validated_geometry(
        geometry_value, label, {'LineString', 'MultiLineString'}
    )
    clipped = geometry.intersection(extent)
    line_parts = _line_components(clipped)
    if not line_parts:
        return None
    if len(line_parts) == 1:
        return line_parts[0]
    return MultiLineString(line_parts)


def _line_components(geometry):
    """Return nonempty line members from lineal or collection geometry."""
    if geometry.geom_type == 'LineString':
        return [geometry] if geometry.length > 0 else []
    if geometry.geom_type in ('MultiLineString', 'GeometryCollection'):
        lines = []
        for component in geometry.geoms:
            lines.extend(_line_components(component))
        return lines
    return []


def _green_area_rule(tags):
    """Return the published kind and source tag for a green land-cover area."""
    rules = (
        (('leisure', 'park'), 'park'),
        (('leisure', 'garden'), 'garden'),
        (('natural', 'wood'), 'woods'),
        (('landuse', 'forest'), 'woods'),
        (('landuse', 'meadow'), 'meadow'),
        (('natural', 'grassland'), 'meadow'),
        (('landuse', 'grass'), 'grass'),
        (('leisure', 'common'), 'grass'),
        (('natural', 'scrub'), 'scrub'),
        (('leisure', 'pitch'), 'sports'),
        (('leisure', 'sports_centre'), 'sports'),
        (('leisure', 'stadium'), 'sports'),
        (('landuse', 'recreation_ground'), 'sports'),
        (('leisure', 'track'), 'sports'),
        (('landuse', 'cemetery'), 'cemetery'),
        (('amenity', 'grave_yard'), 'cemetery'),
        (('leisure', 'playground'), 'playground'),
    )
    for (tag_key, tag_value), kind in rules:
        if tags.get(tag_key) == tag_value:
            return kind, f'{tag_key}={tag_value}'
    raise ValueError('Green area source has no supported land-cover tags')


def _protected_area_rule(tags, entity_id):
    """Return the source tag for a named protected area or reject the source."""
    name = tags.get('name')
    if not isinstance(name, str) or not name.strip():
        raise ValueError(f'{entity_id}: protected area source is missing name')
    rules = (
        (('leisure', 'nature_reserve'), 'leisure=nature_reserve'),
        (('boundary', 'protected_area'), 'boundary=protected_area'),
        (('boundary', 'national_park'), 'boundary=national_park'),
    )
    for (tag_key, tag_value), osm_tag in rules:
        if tags.get(tag_key) == tag_value:
            return osm_tag
    raise ValueError(f'{entity_id}: protected area source has no supported tag')


def _shade_rule(tags):
    """Return a shade kind and its source tag, or reject unsupported tags."""
    rules = (
        (('natural', 'wood'), 'woods'),
        (('landuse', 'forest'), 'woods'),
        (('landuse', 'meadow'), 'meadow'),
        (('natural', 'grassland'), 'meadow'),
        (('landuse', 'grass'), 'grass'),
        (('leisure', 'common'), 'grass'),
        (('natural', 'scrub'), 'scrub'),
    )
    for (tag_key, tag_value), kind in rules:
        if tags.get(tag_key) == tag_value:
            return kind, f'{tag_key}={tag_value}'
    raise ValueError('Shade source has no supported land-cover tags')


def _source_feature(
    geometry, tags, identity, kind, additional_properties=None
):
    """Build one clipped source feature without overwriting conflicting facts."""
    properties = {}
    osm_tag = (
        additional_properties.get('osmTag')
        if additional_properties else None
    )
    normalized_tag = None
    if isinstance(osm_tag, str):
        tag_name, separator, tag_value = osm_tag.partition('=')
        if separator:
            normalized_tag = (tag_name, tag_value)
    for tag_name, tag_value in tags.items():
        if (tag_name, tag_value) == normalized_tag:
            continue
        if tag_name in ('name', 'name:en'):
            if not isinstance(tag_value, str) or not tag_value.strip():
                continue
        properties[tag_name] = tag_value
    if additional_properties:
        for property_name, property_value in additional_properties.items():
            if (
                property_name in tags
                and tags[property_name] != property_value
            ):
                raise ValueError(
                    f'Source tag {property_name} conflicts with its '
                    'normalized property'
                )
        properties.update(additional_properties)
    if 'kind' in tags and tags['kind'] != kind:
        raise ValueError('Source tag kind conflicts with its normalized kind')
    for property_name, property_value in identity.items():
        if (
            property_name in tags
            and tags[property_name] != property_value
        ):
            raise ValueError(
                f'Source tag {property_name} conflicts with its identity'
            )
    properties['kind'] = kind
    for property_name, property_value in identity.items():
        if (
            property_name in properties
            and properties[property_name] != property_value
        ):
            raise ValueError(
                f'Identity {property_name} conflicts with a normalized property'
            )
    properties.update(identity)
    return {
        'type': 'Feature',
        'geometry': mapping(geometry),
        'properties': properties,
    }


def _derived_identity(derived_identities, kind):
    """Require the caller to assign identity to a generated physical surface."""
    identity = derived_identities.get(kind)
    if identity is None:
        raise ValueError(f'Derived {kind} geometry requires explicit identity')
    return _validated_identity(identity, f'derived {kind}')


def _derived_feature(geometry, kind, identity):
    """Build one joined surface feature with its caller-assigned identity."""
    polygonal = _polygonal_geometry(geometry)
    if polygonal is None:
        raise ValueError(f'Derived {kind} geometry is empty')
    if 'kind' in identity and identity['kind'] != kind:
        raise ValueError('Derived identity kind conflicts with its surface kind')
    properties = {
        'kind': kind,
        **identity,
    }
    return {
        'type': 'Feature',
        'geometry': mapping(_oriented_polygonal(polygonal)),
        'properties': properties,
    }


def _sorted_features(features):
    """Return a stable feature order regardless of source traversal order."""
    return sorted(
        features,
        key=lambda feature: (
            feature['properties'].get('entityId', ''),
            feature['properties'].get('kind', ''),
            str(feature['properties'].get('entityPart', '')),
            json.dumps(
                feature['properties'], sort_keys=True, separators=(',', ':')
            ),
            json.dumps(
                feature['geometry'], sort_keys=True, separators=(',', ':')
            ),
        ),
    )
