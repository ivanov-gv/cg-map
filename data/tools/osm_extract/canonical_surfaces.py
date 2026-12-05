"""Testable raw-source acquisition helpers for independent canonical surface groups.

This module provides pure functions that transform already-collected raw upstream
geometries, tags, and identities into normalized candidate features for three
independent canonical documents: administrative, physical surface, green-areas.
It does not collect from PBF, integrate the OSM CLI, validate the complete
canonical document set, or write snapshots.

Source metadata/identity is passed explicitly. No invented zero coordinates,
missing names, geometry, fake sea, placeholder IDs, or forced municipality
coverage. ID allocation and source memberships for joined surfaces are explicit
caller input. Raw coastline geometry partitions land/sea but is not emitted as
a second feature; source water features retain their identities and unmapped tags.
"""

import json

from shapely import set_precision
from shapely.geometry import LineString
from shapely.geometry import MultiLineString
from shapely.geometry import MultiPolygon
from shapely.geometry import Polygon
from shapely.geometry import mapping
from shapely.geometry import shape
from shapely.geometry.polygon import orient
from shapely.ops import polygonize, unary_union
from shapely.strtree import STRtree

SURFACE_PRECISION_DEGREES = 0.0000001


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
    coastline_sources,
    water_area_sources,
    water_line_sources,
    coverage_extent,
    derived_identities,
    country_sources=None,
    context_sources=None,
):
    """Return land/sea and water candidates from raw physical sources.

    Each source record is a mapping with ``geometry``, ``identity`` and
    ``tags``. Identity mappings require a nonblank ``entityId`` and an
    ``entityVersion`` that is a positive integer or nonblank string. Geometry
    must be valid, nonempty WGS84 GeoJSON; coastline and water-line geometry is
    LineString or MultiLineString, and water-area geometry is Polygon or
    MultiPolygon.

    ``coastline_sources`` require ``natural=coastline``. Directed coastline
    geometry marks land on the left and partitions ``coverage_extent``, a
    valid Polygon or MultiPolygon, but is input only and is never emitted.
    When context sources are supplied, the reviewed country and neighbour
    outlines instead bound the land and sea, including open coastlines.
    ``water_area_sources`` require ``waterway=riverbank``, ``water`` in
    lake/reservoir/pond/basin/river/canal, ``natural=water``, or
    ``landuse=reservoir``. ``water_line_sources`` require a nonblank
    ``waterway`` tag. Clipped source water features retain their identity and
    unmapped tags; the classification tag is represented by ``kind`` and
    ``osmTag`` instead of being copied again.

    ``derived_identities`` is a mapping keyed by ``land`` and ``ocean``; the
    latter is emitted with canonical kind ``sea`` while its identity is kept.
    Each nonempty derived polygon needs a value with required identity fields.
    All supplied identity fields, including ``sourceMemberships``, are passed
    through unchanged. Coastline memberships must be supplied by the caller;
    they are never inferred or fabricated.

    Returns only land/sea polygons and clipped source water-area/water-line
    features. Administrative and green-area sources are not included.
    """
    extent = _validated_extent(coverage_extent)
    if context_sources:
        return _acquire_reviewed_land_surface(
            country_sources, context_sources, water_area_sources,
            water_line_sources, extent, derived_identities,
        )
    coastline_sources = _source_list(coastline_sources, 'coastline')
    water_area_sources = _source_list(water_area_sources, 'water area')
    water_line_sources = _source_list(water_line_sources, 'water line')
    if not isinstance(derived_identities, dict):
        raise ValueError('Derived identities must be a mapping')
    coastline_geometries, coastline_segments = _collect_coastline_geometry(
        coastline_sources, extent
    )
    if not coastline_geometries:
        raise ValueError(
            'Raw coastline geometry cannot define physical coverage extent'
        )
    land_cells, ocean_cells = _partition_surface(
        extent, coastline_geometries, coastline_segments
    )
    water_area_geometries, water_area_features = (
        _collect_water_area_features(water_area_sources, extent)
    )
    surface_features = _physical_surface_features(
        land_cells,
        ocean_cells,
        water_area_geometries,
        derived_identities,
    )
    features = [*surface_features, *water_area_features]
    features.extend(_water_line_features(water_line_sources, extent))
    return _sorted_features(features)


def _acquire_reviewed_land_surface(
    country_sources, context_sources, water_area_sources,
    water_line_sources, extent, derived_identities,
):
    """Partition the frame using the reviewed country and neighbour outlines."""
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
    for source in sorted(context_sources, key=lambda item: item['identity']['entityId']):
        tags, identity = _source_metadata(source, 'context')
        geometry = _clip_area_geometry(source['geometry'], extent, identity['entityId'])
        if geometry is None:
            continue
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


def _collect_coastline_geometry(sources, extent):
    """Clip directed coastlines for partitioning without publishing them."""
    coastline_geometries = []
    coastline_segments = []
    for source in sources:
        tags, identity = _source_metadata(source, 'coastline')
        if tags.get('natural') != 'coastline':
            raise ValueError(
                f"{identity['entityId']}: coastline source is missing "
                'natural=coastline'
            )
        geometry = _clip_line_geometry(
            source.get('geometry'), extent, identity['entityId']
        )
        if geometry is None:
            continue
        line_parts = _line_components(geometry)
        coastline_geometries.extend(line_parts)
        coastline_segments.extend(_line_segments(line_parts))
    return coastline_geometries, coastline_segments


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


def _physical_surface_features(
    land_cells, ocean_cells, water_area_geometries, derived_identities
):
    """Subtract source water areas and build caller-identified land/sea."""
    land_geometry = unary_union(land_cells) if land_cells else Polygon()
    ocean_geometry = unary_union(ocean_cells) if ocean_cells else Polygon()
    if water_area_geometries:
        water_union = unary_union(water_area_geometries)
        land_geometry = land_geometry.difference(water_union)
        ocean_geometry = ocean_geometry.difference(water_union)

    features = []
    for kind, identity_kind, geometry in (
        ('land', 'land', land_geometry),
        ('sea', 'ocean', ocean_geometry),
    ):
        if geometry.is_empty or geometry.area <= 0:
            continue
        identity = _derived_identity(derived_identities, identity_kind)
        features.append(_derived_feature(geometry, kind, identity))
    return features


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
    water or administrative boundaries, and shades are never derived.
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


def _line_segments(line_geometries):
    """Keep the directed source segments needed to classify coastline cells."""
    segments = []
    for line in line_geometries:
        coordinates = list(line.coords)
        for start, end in zip(coordinates, coordinates[1:]):
            segment = LineString([start, end])
            segments.append((start, end, segment, segment.bounds))
    return segments


def _partition_surface(extent, coastline_geometries, coastline_segments):
    """Polygonize coverage and classify each cell from directed coastline edges."""
    interior_segments = _interior_coastline_segments(
        extent, coastline_segments
    )
    linework = [extent.boundary, *coastline_geometries]
    network = unary_union(linework)
    cells = list(polygonize(network))
    if not cells:
        raise ValueError('Raw coastline geometry cannot partition coverage extent')

    polygonized_coverage = unary_union(cells)
    uncovered = extent.difference(polygonized_coverage)
    outside = polygonized_coverage.difference(extent)
    if uncovered.area > 0 or outside.area > 0:
        raise ValueError(
            'Raw coastline geometry does not define complete physical coverage'
        )

    land_cells = []
    ocean_cells = []
    for cell in cells:
        land_side = _cell_is_land(cell, interior_segments)
        if land_side:
            land_cells.append(cell)
        else:
            ocean_cells.append(cell)
    return land_cells, ocean_cells


def _interior_coastline_segments(extent, coastline_segments):
    """Exclude border-only coastlines that cannot classify the coverage interior."""
    extent_boundary = extent.boundary
    interior_segments = []
    for start, end, line_geometry, bounds in coastline_segments:
        if line_geometry.difference(extent_boundary).length > 0:
            interior_segments.append((start, end, line_geometry, bounds))
    if not interior_segments:
        raise ValueError(
            'Raw coastline geometry does not define land/ocean inside coverage'
        )
    return interior_segments


def _cell_is_land(cell, coastline_segments):
    """Use oriented cell rings and coastline direction to identify its side."""
    oriented_cell = orient(cell, sign=1.0)
    side_flags = set()
    rings = [oriented_cell.exterior, *oriented_cell.interiors]
    for ring in rings:
        coordinates = list(ring.coords)
        for start, end in zip(coordinates, coordinates[1:]):
            edge = LineString([start, end])
            edge_dx = end[0] - start[0]
            edge_dy = end[1] - start[1]
            edge_sides = _coastline_sides_for_edge(
                edge, edge_dx, edge_dy, coastline_segments
            )
            side_flags.update(edge_sides)

    if not side_flags:
        raise ValueError(
            'A coverage cell has no directed coastline boundary; '
            'physical land/ocean cannot be inferred'
        )
    if len(side_flags) > 1:
        raise ValueError(
            'Coastline directions disagree around a physical coverage cell'
        )
    return True in side_flags


def _coastline_sides_for_edge(edge, edge_dx, edge_dy, coastline_segments):
    """Return land-side flags for directed source segments on one cell edge."""
    edge_bounds = edge.bounds
    side_flags = set()
    for source_start, source_end, segment, bounds in coastline_segments:
        if (
            edge_bounds[2] < bounds[0]
            or bounds[2] < edge_bounds[0]
            or edge_bounds[3] < bounds[1]
            or bounds[3] < edge_bounds[1]
        ):
            continue
        if edge.intersection(segment).length <= 0:
            continue
        source_dx = source_end[0] - source_start[0]
        source_dy = source_end[1] - source_start[1]
        direction = edge_dx * source_dx + edge_dy * source_dy
        if direction == 0:
            raise ValueError('Coastline direction is ambiguous')
        side_flags.add(direction > 0)
    return side_flags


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
