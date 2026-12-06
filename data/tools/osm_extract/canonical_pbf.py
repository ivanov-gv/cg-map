"""Collect raw administrative, physical, and green source records from OSM."""

import json
from pathlib import Path

import osmium
from shapely.geometry import box, mapping

from .canonical_surfaces import (
    _green_area_rule,
    _protected_area_rule,
    _water_area_rule,
)
from .geometry import area_geometry, area_source, way_coordinates
from .identity import osm_identity

WATER_LINE_KINDS = frozenset({
    'river', 'canal', 'stream', 'ditch', 'drain',
})
WATER_AREA_KINDS = frozenset({
    'lake', 'reservoir', 'pond', 'basin', 'river', 'canal', 'water',
})
SOURCE_COLLECTIONS = (
    'country_sources',
    'municipality_sources',
    'coastline_sources',
    'water_area_sources',
    'water_line_sources',
    'green_area_sources',
    'protected_area_sources',
)


def collect_pbf_sources(pbf_path):
    """Collect classified OSM records without reading reviewed map layers."""
    handler = CanonicalPbfHandler()
    processor = osmium.FileProcessor(str(Path(pbf_path)))
    processor = processor.with_locations().with_areas()
    for entity in processor:
        if entity.is_way():
            handler.way(entity)
        elif entity.is_area():
            handler.area(entity)
        elif entity.is_relation():
            handler.relation(entity)
    return handler.sources()


def pbf_coverage_extent(pbf_path):
    """Return the pinned PBF header bounds as an explicit source extent."""
    reader = osmium.io.Reader(str(Path(pbf_path)))
    try:
        bounds = reader.header().box()
        if not bounds.valid:
            raise ValueError('Pinned PBF header has no valid coverage bounds')
        bottom_left = bounds.bottom_left
        top_right = bounds.top_right
        extent = box(
            bottom_left.lon, bottom_left.lat, top_right.lon, top_right.lat
        )
    finally:
        reader.close()
    if extent.is_empty or not extent.is_valid:
        raise ValueError('Pinned PBF header bounds are not a valid rectangle')
    return mapping(extent)


class CanonicalPbfHandler(osmium.SimpleHandler):
    """Build raw source collections from one pyosmium pass."""

    def __init__(self):
        super().__init__()
        self.records = {name: [] for name in SOURCE_COLLECTIONS}
        self.geometry_problems = []
        self.classification_problems = []

    def way(self, way):
        tags = {tag.k: tag.v for tag in way.tags}
        entity_id = f'way/{way.id}'
        identity = _source_identity('way', way.id, way.version)

        if tags.get('natural') == 'coastline':
            self._add_way_source(
                'coastline_sources', way, tags, identity, entity_id
            )

        waterway = tags.get('waterway')
        if waterway in WATER_LINE_KINDS:
            self._add_way_source(
                'water_line_sources', way, tags, identity, entity_id
            )

    def area(self, area):
        tags = {tag.k: tag.v for tag in area.tags}
        try:
            roles = _area_roles(tags, area.id)
        except ValueError as error:
            source_kind, source_id = area_source(area)
            self.classification_problems.append({
                'entityId': f'{source_kind}/{source_id}',
                'message': str(error),
                'tags': tags,
            })
            return
        if not roles:
            return

        source_kind, source_id = area_source(area)
        entity_id = f'{source_kind}/{source_id}'
        identity = _source_identity(source_kind, source_id, area.version)
        try:
            geometry = area_geometry(area)
        except RuntimeError as error:
            self.geometry_problems.append({
                'entityId': entity_id,
                'message': str(error),
                'roles': roles,
            })
            return

        for role in roles:
            self.records[role].append({
                'geometry': geometry,
                'identity': identity,
                'tags': tags,
            })

    def relation(self, relation):
        """Keep waterway relation membership for canonical line ownership."""
        tags = {tag.k: tag.v for tag in relation.tags}
        if tags.get('type') != 'waterway':
            return
        self.records.setdefault('waterway_relations', []).append({
            'identity': _source_identity('relation', relation.id, relation.version),
            'tags': tags,
            'wayIds': sorted(member.ref for member in relation.members if member.type == 'w'),
        })

    def sources(self):
        """Return sorted sources and explicit source-geometry problems."""
        result = {
            name: sorted(
                self.records[name],
                key=lambda source: source['identity']['entityId'],
            )
            for name in SOURCE_COLLECTIONS
        }
        result['geometry_problems'] = sorted(
            self.geometry_problems,
            key=lambda problem: problem['entityId'],
        )
        result['classification_problems'] = sorted(
            self.classification_problems,
            key=lambda problem: problem['entityId'],
        )
        result['waterway_relations'] = sorted(
            self.records.get('waterway_relations', []),
            key=lambda source: source['identity']['entityId'],
        )
        return result

    def _add_way_source(self, collection_name, way, tags, identity, entity_id):
        """Keep a way's source geometry and reject missing node locations."""
        coordinates = way_coordinates(way)
        if len(coordinates) < 2:
            self.geometry_problems.append({
                'entityId': entity_id,
                'message': 'line has fewer than two valid node locations',
                'roles': [collection_name],
            })
            return
        geometry = {'type': 'LineString', 'coordinates': coordinates}
        self.records[collection_name].append({
            'geometry': geometry,
            'identity': identity,
            'tags': tags,
        })


def _area_roles(tags, osm_area_id):
    """Return canonical source groups supported by one assembled OSM area."""
    roles = []
    if (
        tags.get('boundary') == 'administrative'
        and tags.get('admin_level') == '2'
        and tags.get('ISO3166-1') == 'ME'
    ):
        roles.append('country_sources')
    if (
        tags.get('boundary') == 'administrative'
        and tags.get('admin_level') == '6'
        and tags.get('ISO3166-2', '').startswith('ME-')
    ):
        roles.append('municipality_sources')

    if _has_water_area_role(tags):
        kind, _ = _water_area_rule(tags)
        if kind not in WATER_AREA_KINDS:
            raise ValueError(
                f'area/{osm_area_id}: unsupported water classification {kind}'
            )
        roles.append('water_area_sources')

    if _has_green_area_role(tags):
        _green_area_rule(tags)
        roles.append('green_area_sources')

    if _has_protected_area_role(tags):
        if not isinstance(tags.get('name'), str) or not tags['name'].strip():
            return roles
        _protected_area_rule(tags, f'area/{osm_area_id}')
        roles.append('protected_area_sources')
    return roles


def _has_water_area_role(tags):
    """Recognize source keys before validating their mapped classification."""
    return (
        tags.get('waterway') == 'riverbank'
        or tags.get('natural') == 'water'
        or 'water' in tags
        or tags.get('landuse') == 'reservoir'
    )


def _has_green_area_role(tags):
    """Check whether a supported green-area source tag is present."""
    try:
        _green_area_rule(tags)
    except ValueError:
        return False
    return True


def _has_protected_area_role(tags):
    """Check mapped protected-area keys without treating place labels as land."""
    return (
        tags.get('leisure') == 'nature_reserve'
        or tags.get('boundary') in ('protected_area', 'national_park')
    )


def _source_identity(kind, osm_id, version):
    """Attach the exact OSM source membership to its candidate identity."""
    identity = osm_identity(kind, osm_id, version)
    identity['sourceMemberships'] = [{
        'sourceEntityId': identity['entityId'],
        'sourceEntityVersion': identity['entityVersion'],
    }]
    return identity


def read_context_sources(path):
    """Load preserved Natural Earth geometry as explicit upstream inputs."""
    collection = json.loads(Path(path).read_text(encoding='utf-8'))
    if collection.get('type') != 'FeatureCollection':
        raise ValueError('Natural Earth context input is not a feature collection')
    records = []
    for feature in collection.get('features', []):
        properties = feature.get('properties')
        if not isinstance(properties, dict):
            raise ValueError('Natural Earth context feature has no properties')
        identity = {
            field: properties.get(field)
            for field in ('entityId', 'entityVersion', 'sourceMemberships')
            if field in properties
        }
        _ensure_context_membership(identity)
        _validate_context_identity(identity)
        tags = {
            name: value for name, value in properties.items()
            if name not in (
                'entityId', 'entityVersion', 'sourceMemberships'
            )
        }
        records.append({
            'geometry': feature.get('geometry'),
            'identity': identity,
            'tags': tags,
        })
    return records


def _ensure_context_membership(identity):
    """Represent an identified Natural Earth input as its own source member."""
    if identity.get('sourceMemberships'):
        return
    entity_id = identity.get('entityId')
    version = identity.get('entityVersion')
    identity['sourceMemberships'] = [{
        'sourceEntityId': entity_id,
        'sourceEntityVersion': version,
    }]


def _validate_context_identity(identity):
    """Require Natural Earth source metadata rather than synthesizing IDs."""
    entity_id = identity.get('entityId')
    version = identity.get('entityVersion')
    if not isinstance(entity_id, str) or not entity_id.startswith('ne:'):
        raise ValueError('Natural Earth context is missing its source entityId')
    if not isinstance(version, str) or not version.startswith('sha256:'):
        raise ValueError(
            f'{entity_id}: Natural Earth context has no content version'
        )
    memberships = identity.get('sourceMemberships')
    if not isinstance(memberships, list) or not memberships:
        raise ValueError(f'{entity_id}: Natural Earth context has no lineage')
