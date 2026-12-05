"""Normalize reviewed remaining-domain sources without adopting them."""

import base64
import copy
import hashlib
import json
import math
import re
import shutil
import tempfile
from pathlib import Path

from .canonical_road_identity import deterministic_local_entity_id
from .identity import content_version


SOURCE_PATH_KEYS = (
    'contours', 'summits', 'canyonRims', 'bridges', 'railways',
    'transportStops', 'transitRoutes', 'transitNetwork',
)
OUTPUT_FILENAMES = {
    'relief.geojson': 'relief.geojson',
    'canyon-rims.geojson': 'canyon-rims.geojson',
    'bridges.geojson': 'bridges.geojson',
    'railways.geojson': 'railways.geojson',
    'transport-stops.geojson': 'transport-stops.geojson',
    'transit-routes.json': 'transit-routes.json',
}
OSM_ID = re.compile(r'^(node|way|relation)/([1-9][0-9]*)$')
RELIEF_CACHES = (
    'demElevation', 'heightCheck', 'mismatch', 'mismatchReasons',
    'enclosingContourElevation', 'surroundingDemElevation', 'index',
)
PINNED_OSM_SHA256 = '70de54274bad52be8452852995f34280b5cbf37f2bbb207dcf56cb90410a3a5b'
PINNED_OSM_TIMESTAMP = '2026-11-20T21:21:21Z'


def load_source_documents(source_paths):
    """Read caller-selected input files and inventory their exact bytes."""
    if set(source_paths) != set(SOURCE_PATH_KEYS):
        missing = sorted(set(SOURCE_PATH_KEYS) - set(source_paths))
        extra = sorted(set(source_paths) - set(SOURCE_PATH_KEYS))
        raise ValueError(f'explicit source paths required; missing={missing}, extra={extra}')

    sources = {}
    inventory = {}
    for source_name in SOURCE_PATH_KEYS:
        source_path = Path(source_paths[source_name])
        source_bytes = source_path.read_bytes()
        try:
            sources[source_name] = json.loads(source_bytes)
        except json.JSONDecodeError as error:
            raise ValueError(f'{source_path}: invalid JSON: {error}') from error
        inventory[source_name] = {
            'path': str(source_path),
            'bytes': len(source_bytes),
            'sha256': hashlib.sha256(source_bytes).hexdigest(),
        }
    return sources, inventory


def load_provenance_documents(provenance_paths):
    """Read caller-selected provenance sidecars without changing them."""
    provenance = {}
    for name, path_value in sorted(provenance_paths.items()):
        path = Path(path_value)
        try:
            provenance[name] = json.loads(path.read_bytes())
        except json.JSONDecodeError as error:
            raise ValueError(f'{path}: invalid provenance JSON: {error}') from error
    return provenance


def _validate_identity(properties, source_name):
    entity_id = properties.get('entityId')
    entity_version = properties.get('entityVersion')
    has_identity = isinstance(entity_id, str) and entity_id.strip()
    has_version = isinstance(entity_version, (str, int)) and not isinstance(entity_version, bool)
    if not has_identity or not has_version:
        raise ValueError(f'{source_name} needs entityId and entityVersion fields')


def _validate_collection(collection, source_name):
    if not isinstance(collection, dict) or collection.get('type') != 'FeatureCollection':
        raise ValueError(f'{source_name} must be a GeoJSON FeatureCollection')
    features = collection.get('features')
    if not isinstance(features, list):
        raise ValueError(f'{source_name}.features must be a list')
    for index, feature in enumerate(features):
        if not isinstance(feature, dict) or feature.get('type') != 'Feature':
            raise ValueError(f'{source_name}.features[{index}] is not a Feature')
        if not isinstance(feature.get('geometry'), dict):
            raise ValueError(f'{source_name}.features[{index}] has no geometry')
        properties = feature.get('properties')
        if not isinstance(properties, dict):
            raise ValueError(f'{source_name}.features[{index}] has no properties')
        _validate_identity(properties, source_name)
    return features


def _validate_transit_documents(route_document, feed_document):
    if not isinstance(route_document, dict) or not isinstance(route_document.get('routes'), list):
        raise ValueError('transitRoutes must contain a routes list')
    if not isinstance(feed_document, dict):
        raise ValueError('transitNetwork must be an object')
    if not isinstance(feed_document.get('patterns'), list):
        raise ValueError('transitNetwork.patterns must be a list')
    if not isinstance(feed_document.get('stops'), dict):
        raise ValueError('transitNetwork.stops must be an object')
    for name, document in (
        ('transitRoutes', route_document),
        ('transitNetwork', feed_document),
    ):
        if not isinstance(document.get('retrievedAt'), str) or not document['retrievedAt']:
            raise ValueError(f'{name}.retrievedAt is required')
        if not isinstance(document.get('source'), str) or not document['source']:
            raise ValueError(f'{name}.source is required')


def _validate_sources(sources):
    if not isinstance(sources, dict) or set(sources) != set(SOURCE_PATH_KEYS):
        keys = set(sources) if isinstance(sources, dict) else set()
        missing = sorted(set(SOURCE_PATH_KEYS) - keys)
        extra = sorted(keys - set(SOURCE_PATH_KEYS))
        raise ValueError(f'explicit source documents required; missing={missing}, extra={extra}')
    for source_name in SOURCE_PATH_KEYS[:6]:
        _validate_collection(sources[source_name], source_name)
    _validate_transit_documents(sources['transitRoutes'], sources['transitNetwork'])
    _feed_patterns(sources['transitNetwork'])


def _membership(entity_id, entity_version):
    return {
        'sourceEntityId': entity_id,
        'sourceEntityVersion': entity_version,
    }


def _merge_memberships(*groups):
    memberships = {}
    for group in groups:
        for item in group:
            if not isinstance(item, dict):
                raise ValueError('source memberships must be objects')
            source_id = item.get('sourceEntityId')
            source_version = item.get('sourceEntityVersion')
            if not isinstance(source_id, str) or not source_id.strip():
                raise ValueError('source membership needs a sourceEntityId')
            if not isinstance(source_version, (str, int)) or isinstance(source_version, bool):
                raise ValueError(f'source membership for {source_id} needs a sourceEntityVersion')
            previous = memberships.get(source_id)
            if previous is not None and previous['sourceEntityVersion'] != source_version:
                raise ValueError(f'conflicting source membership versions for {source_id}')
            memberships[source_id] = _membership(source_id, source_version)
    return [memberships[source_id] for source_id in sorted(memberships)]


def _feature_identity(source_properties):
    entity_id = source_properties['entityId']
    entity_version = source_properties['entityVersion']
    memberships = source_properties.get('sourceMemberships')
    if memberships is None:
        if OSM_ID.fullmatch(entity_id) or entity_id.startswith('epodgorica:'):
            memberships = [_membership(entity_id, entity_version)]
        else:
            memberships = []
    if not isinstance(memberships, list):
        raise ValueError(f'sourceMemberships for {entity_id} must be a list')
    identity = {
        'entityId': entity_id,
        'entityVersion': entity_version,
        'sourceMemberships': _merge_memberships(memberships),
    }
    if 'entityPart' in source_properties:
        identity['entityPart'] = source_properties['entityPart']
    return identity


def _copy_feature(source_feature, properties):
    return {
        'type': 'Feature',
        'geometry': copy.deepcopy(source_feature['geometry']),
        'properties': properties,
    }


def _copy_facts(destination, source, fields):
    for field in fields:
        value = source.get(field)
        if value is None or (isinstance(value, str) and not value.strip()):
            continue
        destination[field] = copy.deepcopy(value)


def _collection(features):
    ordered_features = sorted(
        features,
        key=lambda feature: (
            feature['properties']['entityId'],
            feature['properties'].get('entityPart', -1),
        ),
    )
    return {
        'type': 'FeatureCollection',
        'entitySchemaVersion': 2,
        'features': ordered_features,
    }


def _apply_owner_transfers(summits, transfers, report):
    transfers = {} if transfers is None else transfers
    if not isinstance(transfers, dict):
        raise ValueError('owner_fact_transfers must be keyed by exact entityId')
    owners = {item['properties']['entityId']: item for item in summits}
    unresolved = []
    reserved = {
        'entityId', 'entityVersion', 'entityPart', 'sourceMemberships', 'kind',
    }
    for entity_id, transfer in sorted(transfers.items()):
        owner = owners.get(entity_id)
        if owner is None:
            unresolved.append(entity_id)
            continue
        if not isinstance(transfer, dict) or not isinstance(transfer.get('facts', {}), dict):
            raise ValueError(f'owner fact transfer for {entity_id} must contain scalar facts')
        facts = transfer.get('facts', {})
        for field, value in facts.items():
            if not isinstance(field, str) or not field or field in reserved:
                raise ValueError(f'owner fact field is not transferable: {field!r}')
            if not isinstance(value, (str, int, float, bool)):
                raise ValueError(f'owner fact {field} for {entity_id} must be scalar')
            existing = owner['properties'].get(field)
            if existing is not None and existing != value:
                raise ValueError(f'owner fact conflict for {entity_id}.{field}')
            owner['properties'][field] = copy.deepcopy(value)
        owner['properties']['sourceMemberships'] = _merge_memberships(
            owner['properties']['sourceMemberships'],
            transfer.get('sourceMemberships', []),
        )
    report['unresolved']['ownerFactTransfers'] = unresolved


def _normalize_relief(sources, transfers, report):
    contours = _validate_collection(sources['contours'], 'contours')
    summits = _validate_collection(sources['summits'], 'summits')
    normalized = []
    cache_counts = {field: 0 for field in RELIEF_CACHES}
    retired_peak_count = 0
    for source_features, kind in ((contours, 'contour'), (summits, 'summit')):
        for source_feature in source_features:
            source = source_feature['properties']
            entity_id = source['entityId']
            if source.get('kind') != kind:
                raise ValueError(f'{entity_id} is not a {kind}')
            properties = _feature_identity(source)
            properties['kind'] = kind
            if kind == 'contour':
                if 'elevation' not in source:
                    raise ValueError(f'contour {entity_id} has no elevation')
                properties['elevation'] = source['elevation']
            else:
                _copy_facts(
                    properties,
                    source,
                    ('ele', 'natural', 'name', 'name:en', 'name:sr-Latn'),
                )
                if properties.get('natural') == 'peak':
                    properties.pop('natural')
                    retired_peak_count += 1
            for cache_field in RELIEF_CACHES:
                cache_counts[cache_field] += cache_field in source
            normalized.append(_copy_feature(source_feature, properties))

    summit_features = [
        feature for feature in normalized
        if feature['properties']['kind'] == 'summit'
    ]
    _apply_owner_transfers(summit_features, transfers, report)
    report['retired']['reliefCaches'] = cache_counts
    report['retired']['naturalPeakDuplicates'] = retired_peak_count
    return _collection(normalized)


def _normalize_rims(source_collection, river_associations, report):
    source_features = _validate_collection(source_collection, 'canyonRims')
    associations = {} if river_associations is None else river_associations
    if not isinstance(associations, dict):
        raise ValueError('river_associations must be keyed by exact rim entityId')
    output = []
    source_ids = set()
    removed_names = 0
    removed_lengths = 0
    retired_river_names = []
    unresolved_associations = []
    facts = ('method', 'height', 'width', 'bank', 'name', 'name:en')
    for source_feature in source_features:
        source = source_feature['properties']
        entity_id = source['entityId']
        source_ids.add(entity_id)
        if source.get('kind') != 'canyon-rim':
            raise ValueError(f'{entity_id} is not a canyon rim')
        if source.get('method') not in {'dem-canyon-bank', 'osm-cliff', 'editor-drawn'}:
            raise ValueError(f'{entity_id} has an unsupported rim method')
        properties = _feature_identity(source)
        properties['kind'] = 'canyon-rim'
        _copy_facts(properties, source, facts)
        if 'river' in source:
            removed_names += 1
            retired_name = {
                'rimEntityId': entity_id,
                'legacyRiverName': copy.deepcopy(source['river']),
            }
            if 'entityPart' in source:
                retired_name['entityPart'] = source['entityPart']
            retired_river_names.append(retired_name)
        removed_lengths += 'lengthMetres' in source
        river_id = associations.get(entity_id)
        if river_id is not None:
            if not isinstance(river_id, str) or not river_id.strip():
                raise ValueError(f'invalid explicit river association for {entity_id}')
            properties['riverEntityId'] = river_id
        output.append(_copy_feature(source_feature, properties))
    unresolved_associations.extend(
        {
            'rimEntityId': entity_id,
            'reason': 'association key does not identify a source rim',
        }
        for entity_id in sorted(set(associations) - source_ids)
    )
    report['unresolved']['riverAssociations'] = unresolved_associations
    report['retired']['rimRiverNames'] = removed_names
    report['retired']['rimRiverNameValues'] = retired_river_names
    report['retired']['rimLengthValues'] = removed_lengths
    return _collection(output)


def _normalize_bridges(source_collection, report):
    source_features = _validate_collection(source_collection, 'bridges')
    output = []
    retired = []
    bridge_facts = ('method', 'name', 'name:en', 'osmTag', 'sourceRoadIds')
    for source_feature in source_features:
        source = source_feature['properties']
        entity_id = source['entityId']
        if source.get('kind') != 'bridge':
            raise ValueError(f'{entity_id} is not a bridge')
        if source.get('method') == 'traced':
            retired.append({
                'entityId': entity_id,
                'entityVersion': source['entityVersion'],
                'sourceRoadIds': copy.deepcopy(source.get('sourceRoadIds', [])),
            })
            continue
        if source.get('method') != 'osm':
            raise ValueError(f'{entity_id} has an unsupported bridge method')
        properties = _feature_identity(source)
        properties['kind'] = 'bridge'
        _copy_facts(properties, source, bridge_facts)
        output.append(_copy_feature(source_feature, properties))
    report['retired']['tracedBridgeCount'] = len(retired)
    report['retired']['tracedBridges'] = retired
    return _collection(output)


def _normalize_railways(source_collection, report):
    source_features = _validate_collection(source_collection, 'railways')
    output = []
    retired_source_tags = []
    facts = ('kind', 'name', 'gauge', 'ref', 'bridge', 'tunnel', 'layer')
    for source_feature in source_features:
        source = source_feature['properties']
        properties = _feature_identity(source)
        for field in facts:
            if field in source:
                properties[field] = copy.deepcopy(source[field])
        if source.get('osmTag') is not None:
            retired_source_tags.append({
                'entityId': source['entityId'],
                'tag': source['osmTag'],
            })
        output.append(_copy_feature(source_feature, properties))
    report['retired']['railwaySourceTags'] = sorted(
        retired_source_tags,
        key=lambda item: item['entityId'],
    )
    return _collection(output)


def _validate_osm_source(osm_source):
    if osm_source is None:
        return {'nodes': {}, 'relations': {}, 'routeMasters': {}}
    if not isinstance(osm_source, dict):
        raise ValueError('osm_source must contain explicitly recovered records')
    for name in ('nodes', 'relations', 'routeMasters'):
        if not isinstance(osm_source.get(name, {}), dict):
            raise ValueError(f'osm_source.{name} must be an object')
    return osm_source


def _requested_ids(ids, kind):
    if not isinstance(ids, (set, list, tuple)):
        raise ValueError(f'needed_{kind}_ids must be a set or list')
    requested = set()
    for entity_id in ids:
        match = OSM_ID.fullmatch(entity_id) if isinstance(entity_id, str) else None
        if match is None or match.group(1) != kind:
            raise ValueError(f'invalid requested OSM {kind} ID: {entity_id!r}')
        requested.add(entity_id)
    return requested


def _needed_osm_ids(route_document):
    node_ids = set()
    relation_ids = set()
    for route in route_document['routes']:
        if not isinstance(route, dict) or not isinstance(route.get('directions'), list):
            raise ValueError('each transit route needs a directions list')
        for direction in route['directions']:
            relation_id = direction.get('entityId')
            if relation_id is not None:
                match = OSM_ID.fullmatch(relation_id) if isinstance(relation_id, str) else None
                if match is None or match.group(1) != 'relation':
                    raise ValueError(f'invalid OSM route relation ID: {relation_id!r}')
                relation_ids.add(relation_id)
            sequences = [direction.get('stops', [])]
            sequences.extend(
                variant.get('stops', [])
                for variant in direction.get('variants', [])
                if isinstance(variant, dict)
            )
            for sequence in sequences:
                if not isinstance(sequence, list):
                    raise ValueError(f'route stops for {relation_id} must be a list')
                for occurrence in sequence:
                    if not isinstance(occurrence, dict):
                        continue
                    stop_id = occurrence.get('id')
                    match = OSM_ID.fullmatch(stop_id) if isinstance(stop_id, str) else None
                    if match is not None and match.group(1) == 'node':
                        node_ids.add(stop_id)
    return node_ids, relation_ids


def recover_pinned_osm_source(
    pbf_path,
    *,
    expected_sha256,
    expected_replication_timestamp,
    needed_node_ids,
    needed_route_ids,
):
    """Read only requested entities from a PBF matching the caller's pin."""
    pbf_path = Path(pbf_path)
    if not pbf_path.is_file():
        raise ValueError(f'pinned PBF does not exist: {pbf_path}')
    digest = _sha256_file(pbf_path)
    _validate_pbf_digest(digest, expected_sha256)
    nodes_wanted = _requested_ids(needed_node_ids, 'node')
    routes_wanted = _requested_ids(needed_route_ids, 'relation')
    osmium, timestamp = _read_pinned_pbf_metadata(
        pbf_path,
        expected_replication_timestamp,
    )
    handler = _create_pinned_pbf_handler(osmium, nodes_wanted, routes_wanted)()
    handler.apply_file(str(pbf_path))
    _attach_route_master_ids(handler)
    return {
        'path': str(pbf_path),
        'sha256': digest,
        'replicationTimestamp': timestamp,
        'nodes': handler.nodes,
        'relations': handler.relations,
        'routeMasters': handler.route_masters,
    }


def _validate_pbf_digest(digest, expected_digest):
    if not isinstance(expected_digest, str) or not re.fullmatch(r'[a-f0-9]{64}', expected_digest):
        raise ValueError('expected_sha256 must be a lowercase digest')
    if digest != expected_digest:
        raise ValueError(
            f'pinned PBF SHA-256 mismatch: expected {expected_digest}, got {digest}'
        )


def _read_pinned_pbf_metadata(pbf_path, expected_timestamp):
    try:
        import osmium
    except ImportError as error:
        raise ValueError('pyosmium is required to read the explicitly pinned PBF') from error
    reader = osmium.io.Reader(str(pbf_path))
    header = reader.header()
    reader.close()
    header_timestamp = header.get('osmosis_replication_timestamp')
    if header_timestamp is None:
        raise ValueError('pinned PBF has no replication timestamp')
    timestamp = (
        header_timestamp.isoformat()
        if hasattr(header_timestamp, 'isoformat')
        else str(header_timestamp)
    )
    if timestamp != expected_timestamp:
        raise ValueError(
            f'pinned PBF replication timestamp mismatch: expected '
            f'{expected_timestamp}, got {timestamp}'
        )
    return osmium, timestamp


def _create_pinned_pbf_handler(osmium, nodes_wanted, routes_wanted):
    class PinnedPbfHandler(osmium.SimpleHandler):
        """Collect stop nodes, route relations, and their route_master owners."""

        def __init__(self):
            super().__init__()
            self.nodes = {}
            self.relations = {}
            self.route_masters = {}

        def node(self, source_node):
            node_id = f'node/{source_node.id}'
            if node_id not in nodes_wanted or not source_node.location.valid():
                return
            self.nodes[node_id] = {
                'version': source_node.version,
                'coordinates': [
                    round(source_node.location.lon, 6),
                    round(source_node.location.lat, 6),
                ],
                'tags': {tag.k: tag.v for tag in source_node.tags},
            }

        def relation(self, source_relation):
            relation_id = f'relation/{source_relation.id}'
            tags = {tag.k: tag.v for tag in source_relation.tags}
            if relation_id in routes_wanted:
                self.relations[relation_id] = {
                    'version': source_relation.version,
                    'tags': tags,
                    'routeMasterIds': [],
                }
            if tags.get('type') == 'route_master':
                member_ids = [
                    f'relation/{member.ref}'
                    for member in source_relation.members
                    if member.type == 'r'
                    and f'relation/{member.ref}' in routes_wanted
                ]
                if not member_ids:
                    return
                self.route_masters[relation_id] = {
                    'version': source_relation.version,
                    'tags': tags,
                    'memberRelationIds': member_ids,
                }

    return PinnedPbfHandler


def _attach_route_master_ids(handler):
    for master_id, master in handler.route_masters.items():
        for relation_id in master['memberRelationIds']:
            relation = handler.relations.get(relation_id)
            if relation is not None:
                relation['routeMasterIds'].append(master_id)


def _sha256_file(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as file:
        while True:
            chunk = file.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def _feed_patterns(feed_document):
    by_route = {}
    seen_trip_ids = set()
    for pattern in feed_document['patterns']:
        if not isinstance(pattern, dict):
            raise ValueError('each feed pattern must be an object')
        trip_id = pattern.get('sampleTrip')
        if not isinstance(trip_id, str) or not trip_id or trip_id in seen_trip_ids:
            raise ValueError(f'invalid or duplicate feed sampleTrip: {trip_id!r}')
        seen_trip_ids.add(trip_id)
        if '_AB_' in trip_id:
            direction = 'AB'
        elif '_BA_' in trip_id:
            direction = 'BA'
        else:
            raise ValueError(f'feed sampleTrip has no explicit AB/BA token: {trip_id}')
        route_number = pattern.get('route')
        headsign = pattern.get('headsign')
        stops = pattern.get('stops')
        offsets = pattern.get('offsets')
        if not isinstance(route_number, str) or not route_number:
            raise ValueError(f'feed sample {trip_id} has no line number')
        if not isinstance(headsign, str):
            raise ValueError(f'feed sample {trip_id} has no source headsign')
        if not isinstance(stops, list) or not isinstance(offsets, list):
            raise ValueError(f'feed sample {trip_id} needs stops and offsets')
        if len(stops) != len(offsets) or len(offsets) < 2 or offsets[0] != 0:
            raise ValueError(f'offset count for {trip_id} must match occurrences and start at zero')
        has_numeric_offsets = all(
            isinstance(value, (int, float)) and not isinstance(value, bool)
            for value in offsets
        )
        if not has_numeric_offsets:
            raise ValueError(f'offsets for {trip_id} must be numeric')
        offsets_are_valid = all(
            math.isfinite(value) and 0 <= value <= 172800
            for value in offsets
        )
        if not offsets_are_valid:
            raise ValueError(f'offsets for {trip_id} must be finite and within 48 hours')
        if any(later < earlier for earlier, later in zip(offsets, offsets[1:])):
            raise ValueError(f'offsets for {trip_id} must be nondecreasing')
        if any(not isinstance(stop_id, str) or not stop_id for stop_id in stops):
            raise ValueError(f'stop occurrences for {trip_id} need source IDs')
        record = {
            'source': pattern,
            'sourceKey': trip_id,
            'sourceEntityId': _trip_source_entity_id(trip_id),
            'route': route_number,
            'direction': direction,
            'headsign': headsign,
            'stops': list(stops),
        }
        by_route.setdefault(route_number, []).append(record)
    return by_route


def _trip_source_entity_id(trip_id):
    """Encode each exact provider key into a distinct, reversible source namespace."""
    encoded_trip_id = base64.urlsafe_b64encode(
        trip_id.encode('utf-8')
    ).decode('ascii').rstrip('=')
    return f'epodgorica:trip-{encoded_trip_id}'


def _allocation_key(record_type, source_ids):
    source_ids = sorted(set(source_ids))
    if not source_ids:
        raise ValueError(f'{record_type} allocation needs a source identity')
    return f'{record_type}|' + '|'.join(source_ids)


def _source_memberships(patterns):
    memberships = []
    for record in patterns:
        source_entity_id = record['sourceEntityId']
        if source_entity_id is not None:
            memberships.append(_membership(
                source_entity_id,
                content_version(record['source']),
            ))
    return _merge_memberships(memberships)


def _feed_plan(patterns_by_route):
    plans = {
        'lines': {},
        'directions': {},
        'variants': {},
        'timingProfiles': {},
    }
    for patterns in patterns_by_route.values():
        line_source_keys = [record['sourceKey'] for record in patterns]
        line_key = _allocation_key('line', line_source_keys)
        plans['lines'][line_key] = {
            'sourceKeys': sorted(set(line_source_keys)),
            'sourceEntityIds': sorted({
                record['sourceEntityId']
                for record in patterns
                if record['sourceEntityId'] is not None
            }),
        }
        directions = {}
        for record in patterns:
            directions.setdefault((record['direction'], record['headsign']), []).append(record)
        for direction_patterns in directions.values():
            direction_source_keys = [record['sourceKey'] for record in direction_patterns]
            direction_key = _allocation_key('direction', direction_source_keys)
            plans['directions'][direction_key] = {
                'sourceKeys': sorted(set(direction_source_keys)),
                'sourceEntityIds': sorted({
                    record['sourceEntityId']
                    for record in direction_patterns
                    if record['sourceEntityId'] is not None
                }),
            }
            variants = {}
            for record in direction_patterns:
                variants.setdefault(tuple(record['stops']), []).append(record)
            for variant_patterns in variants.values():
                variant_source_keys = [record['sourceKey'] for record in variant_patterns]
                variant_key = _allocation_key('variant', variant_source_keys)
                plans['variants'][variant_key] = {
                    'sourceKeys': sorted(set(variant_source_keys)),
                    'sourceEntityIds': sorted({
                        record['sourceEntityId']
                        for record in variant_patterns
                        if record['sourceEntityId'] is not None
                    }),
                }
        for record in patterns:
            if record['sourceEntityId'] is None:
                profile_key = _allocation_key('timingProfile', [record['sourceKey']])
                plans['timingProfiles'][profile_key] = {
                    'sourceKeys': [record['sourceKey']],
                }
    return plans


def _osm_route_groups(route_document):
    groups = []
    for route in route_document['routes']:
        directions = route['directions']
        has_relation_identity = any(direction.get('entityId') for direction in directions)
        if not has_relation_identity:
            continue
        if any(not direction.get('entityId') for direction in directions):
            raise ValueError('an OSM route group mixes identified and unidentified directions')
        groups.append(route)
    return groups


def _route_master_identity(route, osm_source):
    route_relations = [direction['entityId'] for direction in route['directions']]
    route_master_ids = set()
    for direction in route['directions']:
        relation_id = direction['entityId']
        source_relation = osm_source['relations'].get(relation_id)
        if source_relation is None:
            return None, f'pinned route relation not recovered: {relation_id}'
        if source_relation.get('version') != direction.get('entityVersion'):
            return None, f'pinned route version differs for {relation_id}'
        route_master_ids.update(source_relation.get('routeMasterIds', []))
    if len(route_master_ids) > 1:
        return None, f'multiple route_master sources for {sorted(route_relations)}'
    if not route_master_ids:
        return None, None
    master_id = next(iter(route_master_ids))
    master = osm_source['routeMasters'].get(master_id)
    if master is None:
        return None, f'pinned route_master not recovered: {master_id}'
    if not set(route_relations).issubset(set(master.get('memberRelationIds', []))):
        return None, f'route_master membership incomplete: {master_id}'
    return (master_id, master), None


def _planned_allocations(sources, osm_source):
    feed_plans = _feed_plan(_feed_patterns(sources['transitNetwork']))
    unresolved = []
    for route in _osm_route_groups(sources['transitRoutes']):
        relation_ids = [direction['entityId'] for direction in route['directions']]
        master, source_error = _route_master_identity(route, osm_source)
        if source_error:
            unresolved.append({'sourceEntityIds': relation_ids, 'reason': source_error})
            continue
        if master is None:
            key = _allocation_key('line', relation_ids)
            feed_plans['lines'][key] = {
                'sourceEntityIds': sorted(set(relation_ids)),
            }
        for direction in route['directions']:
            if direction.get('variants'):
                unresolved.append({
                    'sourceEntityIds': [direction['entityId']],
                    'reason': 'multiple OSM sequences have no distinct source identities',
                })
                continue
            key = _allocation_key('variant', [direction['entityId']])
            feed_plans['variants'][key] = {
                'sourceEntityIds': [direction['entityId']],
            }
    plans = {
        name: [
            {'key': key, **identity_sources}
            for key, identity_sources in sorted(records.items())
        ]
        for name, records in feed_plans.items()
    }
    return plans, unresolved


def plan_remaining_identity_allocations(sources, osm_source=None):
    """List local identity allocations needed for source-less logical records."""
    _validate_sources(sources)
    osm_source = _validate_osm_source(osm_source)
    plans, unresolved = _planned_allocations(sources, osm_source)
    if unresolved:
        raise ValueError(f'cannot plan unresolved OSM routes: {unresolved}')
    return plans


def _validate_allocations(allocations, plans):
    allocations = {} if allocations is None else allocations
    if not isinstance(allocations, dict) or set(allocations) - set(plans):
        raise ValueError('identity allocation types must be lines, directions, or variants')
    checked = {}
    seen_ids = set()
    for record_type, entries in plans.items():
        supplied = allocations.get(record_type, {})
        if not isinstance(supplied, dict):
            raise ValueError(f'{record_type} identity allocations must be an object')
        expected_keys = {entry['key'] for entry in entries}
        extra_keys = set(supplied) - expected_keys
        if extra_keys:
            raise ValueError(f'identity allocation has unknown {record_type} keys: {sorted(extra_keys)}')
        checked[record_type] = {}
        for key, entity_id in supplied.items():
            if not _is_local_identity(entity_id):
                raise ValueError(f'identity allocation for {key} needs an explicit local ID')
            if entity_id in seen_ids:
                raise ValueError(f'duplicate identity allocation: {entity_id}')
            seen_ids.add(entity_id)
            checked[record_type][key] = entity_id
    return checked


def _is_local_identity(entity_id):
    """Return whether an identity uses one of the explicit local namespaces."""
    return (
        isinstance(entity_id, str)
        and entity_id.startswith(('local:', 'cg-map-id:'))
        and bool(entity_id.partition(':')[2])
    )


def _source_membership_key(source_entity_ids):
    return tuple(sorted(set(source_entity_ids)))


def _prior_transit_allocations(prior_transit_document):
    """Index prior local transit IDs by record type and exact memberships."""
    if prior_transit_document is None:
        return {}
    if (
        not isinstance(prior_transit_document, dict)
        or prior_transit_document.get('version') != 2
    ):
        raise ValueError('prior canonical transit document must be version 2')

    allocations = {}
    seen_entity_ids = set()
    for record_type in ('lines', 'directions', 'variants'):
        records = prior_transit_document.get(record_type)
        if not isinstance(records, list):
            raise ValueError(
                f'prior canonical transit {record_type} must be a list'
            )
        for record in records:
            if not isinstance(record, dict):
                raise ValueError(
                    f'prior canonical transit {record_type} contain an invalid record'
                )
            entity_id = record.get('entityId')
            if not _is_local_identity(entity_id):
                continue
            memberships = record.get('sourceMemberships')
            if not isinstance(memberships, list) or not memberships:
                raise ValueError(
                    f'prior local transit identity {entity_id} needs source memberships'
                )
            try:
                normalized_memberships = _merge_memberships(memberships)
            except ValueError as error:
                raise ValueError(
                    f'prior transit identity {entity_id} has invalid memberships: {error}'
                ) from error
            source_entity_ids = [
                membership['sourceEntityId']
                for membership in normalized_memberships
            ]
            if not source_entity_ids:
                raise ValueError(
                    f'prior local transit identity {entity_id} needs source memberships'
                )
            membership_key = _source_membership_key(source_entity_ids)
            allocation_key = (record_type, membership_key)
            if allocation_key in allocations:
                raise ValueError(
                    f'duplicate prior {record_type} source memberships: '
                    f'{list(membership_key)}'
                )
            if entity_id in seen_entity_ids:
                raise ValueError(f'duplicate prior transit identity: {entity_id}')
            allocations[allocation_key] = entity_id
            seen_entity_ids.add(entity_id)
    return allocations


def _deterministic_identity_allocations(plans, prior_allocations):
    """Assign prior or deterministic local IDs to source-backed records."""
    allocations = {record_type: {} for record_type in plans}
    for record_type in ('lines', 'directions', 'variants'):
        for entry in plans[record_type]:
            source_entity_ids = entry.get('sourceEntityIds', [])
            if not source_entity_ids:
                continue
            membership_key = _source_membership_key(source_entity_ids)
            entity_id = prior_allocations.get(
                (record_type, membership_key)
            )
            if entity_id is None:
                entity_id = deterministic_local_entity_id(
                    source_entity_ids,
                    record_type[:-1],
                )
            allocations[record_type][entry['key']] = entity_id
    return allocations


def _reuse_prior_allocations(allocations, plans, prior_allocations):
    """Reuse matching prior IDs and report conflicts with explicit IDs."""
    if not isinstance(allocations, dict):
        return allocations, []
    reused_allocations = copy.deepcopy(allocations)
    conflicts = []
    for record_type in ('lines', 'directions', 'variants'):
        for entry in plans[record_type]:
            source_entity_ids = entry.get('sourceEntityIds', [])
            membership_key = _source_membership_key(source_entity_ids)
            prior_entity_id = prior_allocations.get(
                (record_type, membership_key)
            )
            if prior_entity_id is None:
                continue
            supplied = reused_allocations.setdefault(record_type, {})
            explicit_entity_id = supplied.get(entry['key'])
            if explicit_entity_id is None:
                supplied[entry['key']] = prior_entity_id
            elif explicit_entity_id != prior_entity_id:
                conflicts.append({
                    'recordType': record_type[:-1],
                    'key': entry['key'],
                    'entityId': explicit_entity_id,
                    'priorEntityId': prior_entity_id,
                    'sourceEntityIds': list(membership_key),
                    'reason': (
                        'explicit identity allocation conflicts with prior '
                        'membership identity'
                    ),
                })
    return reused_allocations, conflicts


def _identity_membership_changes(plans, allocations, prior_allocations):
    """Describe source-membership identities added to or removed from transit."""
    current_memberships = set()
    added_memberships = []
    for record_type in ('lines', 'directions', 'variants'):
        for entry in plans[record_type]:
            source_entity_ids = entry.get('sourceEntityIds', [])
            if not source_entity_ids:
                continue
            membership_key = _source_membership_key(source_entity_ids)
            allocation_key = (record_type, membership_key)
            current_memberships.add(allocation_key)
            if allocation_key in prior_allocations:
                continue
            added_memberships.append({
                'recordType': record_type[:-1],
                'entityId': allocations.get(record_type, {}).get(entry['key']),
                'sourceEntityIds': list(membership_key),
            })

    removed_memberships = [
        {
            'recordType': record_type[:-1],
            'entityId': entity_id,
            'sourceEntityIds': list(membership_key),
        }
        for (record_type, membership_key), entity_id in prior_allocations.items()
        if (record_type, membership_key) not in current_memberships
    ]
    return {
        'added': sorted(
            added_memberships,
            key=lambda item: (item['recordType'], item['sourceEntityIds']),
        ),
        'removed': sorted(
            removed_memberships,
            key=lambda item: (item['recordType'], item['sourceEntityIds']),
        ),
    }


def _local_identity(entity_id, memberships, record):
    normalized_memberships = _merge_memberships(memberships)
    version_input = {
        key: copy.deepcopy(value)
        for key, value in record.items()
        if key not in {'entityId', 'entityVersion', 'entityPart'}
    }
    version_input['sourceMemberships'] = normalized_memberships
    return {
        'entityId': entity_id,
        'entityVersion': content_version(version_input),
        'sourceMemberships': normalized_memberships,
    }


def _feed_record_facts(patterns_by_route):
    line_facts = {}
    direction_facts = {}
    variant_facts = {}
    for route_number, patterns in patterns_by_route.items():
        line_key = _allocation_key('line', [record['sourceKey'] for record in patterns])
        line_facts[line_key] = {'route': route_number, 'patterns': patterns}
        by_direction = {}
        for record in patterns:
            by_direction.setdefault((record['direction'], record['headsign']), []).append(record)
        for direction_patterns in by_direction.values():
            direction_key = _allocation_key(
                'direction',
                [record['sourceKey'] for record in direction_patterns],
            )
            direction_facts[direction_key] = {
                'lineKey': line_key,
                'patterns': direction_patterns,
            }
            by_sequence = {}
            for record in direction_patterns:
                by_sequence.setdefault(tuple(record['stops']), []).append(record)
            for sequence_patterns in by_sequence.values():
                variant_key = _allocation_key(
                    'variant',
                    [record['sourceKey'] for record in sequence_patterns],
                )
                variant_facts[variant_key] = {
                    'directionKey': direction_key,
                    'patterns': sequence_patterns,
                }
    return line_facts, direction_facts, variant_facts


def _build_feed_lines(line_facts, allocations):
    lines = []
    line_ids = {}
    for key, line in sorted(line_facts.items()):
        entity_id = allocations['lines'].get(key)
        if entity_id is None:
            continue
        source_patterns = line['patterns']
        names = {record['source'].get('name') for record in source_patterns}
        colours = {
            record['source'].get('colour')
            for record in source_patterns
            if record['source'].get('colour') is not None
        }
        if len(names) != 1 or len(colours) > 1:
            raise ValueError(f'conflicting source line facts for {key}')
        properties = {'number': line['route'], 'network': 'bus'}
        name = next(iter(names))
        if isinstance(name, str) and name.strip():
            properties['name'] = name
        if colours:
            properties['colour'] = next(iter(colours))
        identity = _local_identity(entity_id, _source_memberships(source_patterns), properties)
        lines.append({**identity, **properties})
        line_ids[key] = entity_id
    return lines, line_ids


def _build_feed_directions(direction_facts, line_ids, allocations):
    directions = []
    direction_ids = {}
    for key, direction in sorted(direction_facts.items()):
        line_id = line_ids.get(direction['lineKey'])
        entity_id = allocations['directions'].get(key)
        if line_id is None or entity_id is None:
            continue
        source_patterns = direction['patterns']
        properties = {
            'lineEntityId': line_id,
            'headsign': source_patterns[0]['headsign'],
        }
        identity = _local_identity(entity_id, _source_memberships(source_patterns), properties)
        directions.append({**identity, **properties})
        direction_ids[key] = entity_id
    return directions, direction_ids


def _feed_stop_sequence(pattern, available_stops):
    sequence = []
    for stop_id in pattern['stops']:
        if stop_id not in available_stops:
            raise ValueError(f'feed sample references missing stop {stop_id}')
        sequence.append(f'epodgorica:{stop_id}')
    return sequence


def _build_feed_variants(variant_facts, direction_ids, allocations, feed_document):
    variants = []
    profiles = []
    available_stops = set(feed_document['stops'])
    for key, variant in sorted(variant_facts.items()):
        direction_id = direction_ids.get(variant['directionKey'])
        entity_id = allocations['variants'].get(key)
        if direction_id is None or entity_id is None:
            continue
        patterns = variant['patterns']
        stop_sequence = _feed_stop_sequence(patterns[0], available_stops)
        properties = {'directionEntityId': direction_id, 'stops': stop_sequence}
        identity = _local_identity(entity_id, _source_memberships(patterns), properties)
        variants.append({**identity, **properties})
        for pattern_record in patterns:
            source_pattern = pattern_record['source']
            profile_properties = {
                'variantEntityId': entity_id,
                'offsets': copy.deepcopy(source_pattern['offsets']),
                'provenance': {
                    'source': feed_document['source'],
                    'sampleTrip': source_pattern['sampleTrip'],
                    'retrievedAt': feed_document['retrievedAt'],
                },
            }
            profile_id = pattern_record['sourceEntityId']
            if profile_id is None:
                profile_key = _allocation_key(
                    'timingProfile',
                    [pattern_record['sourceKey']],
                )
                profile_id = allocations['timingProfiles'][profile_key]
                profile_identity = _local_identity(
                    profile_id,
                    _source_memberships([pattern_record]),
                    profile_properties,
                )
            else:
                profile_version = content_version(source_pattern)
                profile_identity = {
                    'entityId': profile_id,
                    'entityVersion': profile_version,
                    'sourceMemberships': [_membership(profile_id, profile_version)],
                }
            profiles.append({**profile_identity, **profile_properties})
    return variants, profiles


def _build_feed_records(feed_document, allocations):
    patterns_by_route = _feed_patterns(feed_document)
    line_facts, direction_facts, variant_facts = _feed_record_facts(patterns_by_route)
    lines, line_ids = _build_feed_lines(line_facts, allocations)
    directions, direction_ids = _build_feed_directions(
        direction_facts,
        line_ids,
        allocations,
    )
    variants, profiles = _build_feed_variants(
        variant_facts,
        direction_ids,
        allocations,
        feed_document,
    )
    return lines, directions, variants, profiles


def _normalize_sequence(sequence, source_id):
    if not isinstance(sequence, list):
        raise ValueError(f'route sequence for {source_id} must be a list')
    result = []
    for occurrence in sequence:
        if isinstance(occurrence, str) and occurrence.strip():
            result.append(occurrence)
            continue
        if not isinstance(occurrence, dict):
            raise ValueError(f'invalid route occurrence in {source_id}')
        if isinstance(occurrence.get('turn'), list):
            result.append({'turn': copy.deepcopy(occurrence['turn'])})
            continue
        stop_id = occurrence.get('id')
        if not isinstance(stop_id, str) or not stop_id.strip():
            raise ValueError(f'invalid stop ID in route {source_id}: {stop_id!r}')
        result.append(stop_id)
    return result


def _route_properties(route):
    network = route.get('network')
    if network not in {'bus', 'intercity'}:
        raise ValueError(f'unsupported OSM route network: {network!r}')
    properties = {'network': network}
    _copy_facts(properties, route, ('number', 'name', 'colour'))
    return properties


def _osm_line_record(route, osm_source, allocations, report):
    relation_ids = [direction['entityId'] for direction in route['directions']]
    master_result, source_error = _route_master_identity(route, osm_source)
    if source_error:
        report['unresolved']['sourceMappings'].append({
            'sourceEntityIds': relation_ids,
            'reason': source_error,
        })
        return None, None

    properties = _route_properties(route)
    if master_result is not None:
        master_id, master = master_result
        memberships = [
            _membership(master_id, master['version']),
            *[
                _membership(direction['entityId'], direction['entityVersion'])
                for direction in route['directions']
            ],
        ]
        identity = {
            'entityId': master_id,
            'entityVersion': master['version'],
            'sourceMemberships': _merge_memberships(memberships),
        }
        return {**identity, **properties}, master_id

    line_key = _allocation_key('line', relation_ids)
    line_id = allocations['lines'].get(line_key)
    if line_id is None:
        report['unresolved']['identityAllocations'].append({
            'recordType': 'line',
            'key': line_key,
            'sourceEntityIds': sorted(set(relation_ids)),
        })
        return None, None
    memberships = [
        _membership(direction['entityId'], direction['entityVersion'])
        for direction in route['directions']
    ]
    identity = _local_identity(line_id, memberships, properties)
    return {**identity, **properties}, line_id


def _osm_direction_records(route, line_id, allocations, report):
    directions = []
    variants = []
    for direction in route['directions']:
        relation_id = direction['entityId']
        if direction.get('variants'):
            report['unresolved']['sourceMappings'].append({
                'sourceEntityIds': [relation_id],
                'reason': 'OSM sequences have no distinct source identities',
            })
            continue
        variant_key = _allocation_key('variant', [relation_id])
        variant_id = allocations['variants'].get(variant_key)
        if variant_id is None:
            report['unresolved']['identityAllocations'].append({
                'recordType': 'variant',
                'key': variant_key,
                'sourceEntityIds': [relation_id],
            })
            continue
        headsign = direction.get('headsign')
        if not isinstance(headsign, str):
            report['unresolved']['sourceMappings'].append({
                'sourceEntityIds': [relation_id],
                'reason': 'route headsign is absent',
            })
            continue
        relation_version = direction['entityVersion']
        direction_identity = {
            'entityId': relation_id,
            'entityVersion': relation_version,
            'sourceMemberships': [_membership(relation_id, relation_version)],
        }
        directions.append({
            **direction_identity,
            'lineEntityId': line_id,
            'headsign': headsign,
        })
        properties = {
            'directionEntityId': relation_id,
            'stops': _normalize_sequence(direction.get('stops'), relation_id),
        }
        identity = _local_identity(
            variant_id,
            [_membership(relation_id, relation_version)],
            properties,
        )
        variants.append({**identity, **properties})
    return directions, variants


def _build_osm_records(route_document, osm_source, allocations, report):
    lines = []
    directions = []
    variants = []
    for route in _osm_route_groups(route_document):
        line, line_id = _osm_line_record(route, osm_source, allocations, report)
        if line is None:
            continue
        lines.append(line)
        route_directions, route_variants = _osm_direction_records(
            route,
            line_id,
            allocations,
            report,
        )
        directions.extend(route_directions)
        variants.extend(route_variants)
    return lines, directions, variants


def _normalize_stops(source_collection, route_document, osm_source, report):
    source_features = _validate_collection(source_collection, 'transportStops')
    output = []
    stop_ids = set()
    retired_counts = {'lines': 0, 'side': 0, 'stopId': 0}
    for source_feature in source_features:
        source = source_feature['properties']
        entity_id = source['entityId']
        if source_feature['geometry'].get('type') != 'Point':
            raise ValueError(f'transport stop {entity_id} must retain point geometry')
        if entity_id.startswith('epodgorica:'):
            raw_id = entity_id.split(':', 1)[1]
            if source.get('stopId') != raw_id:
                raise ValueError(f'stopId alias does not match canonical ID {entity_id}')
        properties = _feature_identity(source)
        _copy_facts(properties, source, ('name', 'name:en'))
        output.append(_copy_feature(source_feature, properties))
        stop_ids.add(entity_id)
        for field in retired_counts:
            retired_counts[field] += field in source

    needed_nodes, _ = _needed_osm_ids(route_document)
    unresolved_nodes = []
    for node_id in sorted(needed_nodes):
        node = osm_source['nodes'].get(node_id)
        if node is None:
            unresolved_nodes.append(node_id)
            continue
        version = node.get('version')
        coordinates = node.get('coordinates')
        if not isinstance(version, int) or version < 1:
            raise ValueError(f'pinned OSM stop {node_id} has no positive version')
        if not isinstance(coordinates, list) or len(coordinates) != 2:
            raise ValueError(f'pinned OSM stop {node_id} has no source position')
        properties = {
            'entityId': node_id,
            'entityVersion': version,
            'sourceMemberships': [_membership(node_id, version)],
        }
        _copy_facts(properties, node.get('tags', {}), ('name', 'name:en'))
        if node_id in stop_ids:
            raise ValueError(f'duplicate canonical stop identity: {node_id}')
        output.append({
            'type': 'Feature',
            'geometry': {'type': 'Point', 'coordinates': copy.deepcopy(coordinates)},
            'properties': properties,
        })
        stop_ids.add(node_id)

    report['retired']['stopAliasesAndReverseFacts'] = retired_counts
    report['sourceCounts']['feedStops'] = len(source_features)
    report['sourceCounts']['recoveredOsmStops'] = len(needed_nodes) - len(unresolved_nodes)
    report['unresolved']['sourceMappings'].extend(
        {'sourceEntityId': node_id, 'reason': 'pinned OSM stop not recovered'}
        for node_id in unresolved_nodes
    )
    return _collection(output), stop_ids, unresolved_nodes


def _route_stop_references(route_document, feed_document):
    references = set()
    for route in _osm_route_groups(route_document):
        for direction in route['directions']:
            sequences = [direction.get('stops', [])]
            sequences.extend(
                variant.get('stops', [])
                for variant in direction.get('variants', [])
                if isinstance(variant, dict)
            )
            for sequence in sequences:
                references.update(
                    occurrence
                    for occurrence in _normalize_sequence(
                        sequence,
                        direction.get('entityId', 'unidentified route'),
                    )
                    if isinstance(occurrence, str)
                )
    for pattern in feed_document['patterns']:
        references.update(f'epodgorica:{stop_id}' for stop_id in pattern.get('stops', []))
    return references


def _record_identity_plan(plans, checked_allocations, report):
    report['identityAllocationPlan'] = {
        record_type: [
            {
                **entry,
                'entityId': checked_allocations[record_type].get(entry['key']),
            }
            for entry in entries
        ]
        for record_type, entries in plans.items()
    }
    report['identityAllocationCounts'] = {
        record_type: len(allocations)
        for record_type, allocations in checked_allocations.items()
    }


def _missing_allocation_entries(plans, checked_allocations):
    missing = []
    for record_type, entries in plans.items():
        supplied = checked_allocations[record_type]
        for entry in entries:
            if entry['key'] not in supplied:
                missing.append({'recordType': record_type[:-1], **entry})
    return missing


def _missing_route_stops(route_sources, feed_source, available_stop_ids):
    references = _route_stop_references(route_sources, feed_source)
    return sorted(references - available_stop_ids)


def _make_transit_document(sources, feed_records, osm_records, report):
    lines = feed_records[0] + osm_records[0]
    directions = feed_records[1] + osm_records[1]
    variants = feed_records[2] + osm_records[2]
    profiles = feed_records[3]
    report['sourceCounts'].update({
        'legacyRouteGroups': len(sources['transitRoutes']['routes']),
        'osmRouteGroups': len(_osm_route_groups(sources['transitRoutes'])),
        'feedPatterns': len(sources['transitNetwork']['patterns']),
        'feedLines': len(feed_records[0]),
        'directions': len(directions),
        'variants': len(variants),
        'timingProfiles': len(profiles),
    })
    return {
        'version': 2,
        'retrievedAt': sources['transitNetwork']['retrievedAt'],
        'source': sources['transitRoutes']['source'],
        'lines': sorted(lines, key=lambda record: record['entityId']),
        'directions': sorted(directions, key=lambda record: record['entityId']),
        'variants': sorted(variants, key=lambda record: record['entityId']),
        'timingProfiles': sorted(profiles, key=lambda record: record['entityId']),
    }


def _normalize_transit(
    sources,
    osm_source,
    stop_ids,
    allocations,
    report,
    prior_transit_document=None,
):
    plans, plan_errors = _planned_allocations(sources, osm_source)
    prior_allocations = _prior_transit_allocations(prior_transit_document)
    allocation_conflicts = []
    if plan_errors:
        report['identityAllocationPlan'] = plans
        report['unresolved']['sourceMappings'].extend(plan_errors)
        return None
    if allocations is None:
        resolved_allocations = _deterministic_identity_allocations(
            plans,
            prior_allocations,
        )
    else:
        resolved_allocations, allocation_conflicts = _reuse_prior_allocations(
            allocations,
            plans,
            prior_allocations,
        )
    checked_allocations = _validate_allocations(resolved_allocations, plans)
    if prior_transit_document is not None:
        report['identityMembershipChanges'] = _identity_membership_changes(
            plans,
            checked_allocations,
            prior_allocations,
        )
    _record_identity_plan(plans, checked_allocations, report)
    if allocation_conflicts:
        report['unresolved']['identityAllocations'].extend(
            allocation_conflicts
        )
        return None
    missing_allocations = _missing_allocation_entries(plans, checked_allocations)
    if missing_allocations:
        report['unresolved']['identityAllocations'].extend(missing_allocations)
        return None

    feed_records = _build_feed_records(sources['transitNetwork'], checked_allocations)
    osm_records = _build_osm_records(
        sources['transitRoutes'],
        osm_source,
        checked_allocations,
        report,
    )
    if report['unresolved']['sourceMappings'] or report['unresolved']['identityAllocations']:
        return None
    missing_stop_ids = _missing_route_stops(
        sources['transitRoutes'],
        sources['transitNetwork'],
        stop_ids,
    )
    if missing_stop_ids:
        report['unresolved']['sourceMappings'].extend(
            {
                'sourceEntityId': stop_id,
                'reason': 'route occurrence has no canonical stop owner',
            }
            for stop_id in missing_stop_ids
        )
        return None
    return _make_transit_document(sources, feed_records, osm_records, report)


def _validate_output_identities(documents):
    for name, document in documents.items():
        if name == 'transit-routes.json':
            records = [
                record
                for group in ('lines', 'directions', 'variants', 'timingProfiles')
                for record in document[group]
            ]
            identity_keys = [
                (record['entityId'], record.get('entityPart'))
                for record in records
            ]
        else:
            identity_keys = [
                (
                    feature['properties']['entityId'],
                    feature['properties'].get('entityPart'),
                )
                for feature in document['features']
            ]
        if len(identity_keys) != len(set(identity_keys)):
            raise ValueError(f'duplicate canonical identities in {name}')


def _new_inventory_report(sources, osm_source, input_inventory, source_provenance):
    report = {
        'complete': False,
        'sourceCounts': {
            'contours': len(sources['contours']['features']),
            'summits': len(sources['summits']['features']),
            'canyonRims': len(sources['canyonRims']['features']),
            'canyonRimMethods': _property_counts(sources['canyonRims'], 'method'),
            'bridges': len(sources['bridges']['features']),
            'bridgeMethods': _property_counts(sources['bridges'], 'method'),
            'railways': len(sources['railways']['features']),
            'legacyRouteGroups': len(sources['transitRoutes']['routes']),
            'osmRouteGroups': len(_osm_route_groups(sources['transitRoutes'])),
            'feedPatterns': len(sources['transitNetwork']['patterns']),
        },
        'retired': {},
        'unresolved': {
            'sourceMappings': [],
            'identityAllocations': [],
            'ownerFactTransfers': [],
            'riverAssociations': [],
        },
        'inputInventory': copy.deepcopy(input_inventory or {}),
        'sourceProvenance': copy.deepcopy(source_provenance or {}),
        'sourceMembershipLimitations': [],
    }
    if osm_source.get('sha256') or osm_source.get('replicationTimestamp'):
        report['pinnedRawSource'] = {
            'path': osm_source.get('path'),
            'sha256': osm_source.get('sha256'),
            'replicationTimestamp': osm_source.get('replicationTimestamp'),
        }
    return report


def _property_counts(collection, property_name):
    counts = {}
    for feature in collection['features']:
        value = feature['properties'].get(property_name, '<missing>')
        counts[value] = counts.get(value, 0) + 1
    return dict(sorted(counts.items()))


def _normalize_owner_documents(sources, report, transfers, river_associations):
    documents = {
        'relief.geojson': _normalize_relief(sources, transfers, report),
        'canyon-rims.geojson': _normalize_rims(
            sources['canyonRims'],
            river_associations,
            report,
        ),
        'bridges.geojson': _normalize_bridges(sources['bridges'], report),
        'railways.geojson': _normalize_railways(sources['railways'], report),
    }
    return documents


def _complete_inventory_report(report, documents):
    report['normalizedDocuments'] = sorted(documents)
    report['missingDocuments'] = sorted(set(OUTPUT_FILENAMES) - set(documents))
    report['outputCounts'] = {
        name: _document_count(name, document)
        for name, document in documents.items()
    }
    has_unresolved_items = any(report['unresolved'].values())
    has_lineage_limits = bool(report['sourceMembershipLimitations'])
    report['complete'] = (
        not report['missingDocuments']
        and not has_unresolved_items
        and not has_lineage_limits
    )


def _document_count(name, document):
    if name != 'transit-routes.json':
        return len(document['features'])
    return {
        record_type: len(document[record_type])
        for record_type in ('lines', 'directions', 'variants', 'timingProfiles')
    }


def normalize_remaining_domains(
    sources,
    *,
    identity_allocations=None,
    osm_source=None,
    river_associations=None,
    owner_fact_transfers=None,
    prior_transit_document=None,
    input_inventory=None,
    source_provenance=None,
):
    """Normalize explicit source objects, returning complete docs and gaps."""
    _validate_sources(sources)
    osm_source = _validate_osm_source(osm_source)
    report = _new_inventory_report(
        sources,
        osm_source,
        input_inventory,
        source_provenance,
    )
    documents = _normalize_owner_documents(
        sources,
        report,
        owner_fact_transfers,
        river_associations,
    )
    stops, stop_ids, unresolved_nodes = _normalize_stops(
        sources['transportStops'],
        sources['transitRoutes'],
        osm_source,
        report,
    )
    documents['transport-stops.geojson'] = stops
    if unresolved_nodes:
        report['unresolved']['sourceMappings'].append({
            'sourceEntityIds': unresolved_nodes,
            'reason': 'some requested route stops were absent from the pinned PBF',
        })
    routes = _normalize_transit(
        sources,
        osm_source,
        stop_ids,
        identity_allocations,
        report,
        prior_transit_document=prior_transit_document,
    )
    if routes is not None:
        documents['transit-routes.json'] = routes

    _validate_output_identities(documents)
    _complete_inventory_report(report, documents)
    return {'documents': documents, 'report': report}


def write_normalized_result(result, output_directory):
    """Atomically write an inventory to a new caller-selected directory."""
    output_directory = Path(output_directory)
    if output_directory.exists():
        raise FileExistsError(f'output directory already exists: {output_directory}')
    if not output_directory.parent.is_dir():
        raise FileNotFoundError(f'output parent does not exist: {output_directory.parent}')
    documents = result.get('documents')
    report = result.get('report')
    if not isinstance(documents, dict) or not isinstance(report, dict):
        raise ValueError('normalization result must contain documents and report')
    unknown_documents = set(documents) - set(OUTPUT_FILENAMES)
    if unknown_documents:
        raise ValueError(f'unknown normalized documents: {sorted(unknown_documents)}')
    for document in documents.values():
        json.dumps(document, ensure_ascii=False, sort_keys=True)

    stage_directory = Path(tempfile.mkdtemp(
        prefix=f'.{output_directory.name}.stage-',
        dir=output_directory.parent,
    ))
    try:
        for name, document in sorted(documents.items()):
            (stage_directory / OUTPUT_FILENAMES[name]).write_text(
                json.dumps(document, ensure_ascii=False, indent=2, sort_keys=True) + '\n',
                encoding='utf-8',
            )
        (stage_directory / 'inventory-report.json').write_text(
            json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True) + '\n',
            encoding='utf-8',
        )
        stage_directory.rename(output_directory)
    except Exception:
        shutil.rmtree(stage_directory, ignore_errors=True)
        raise


def normalize_and_write(sources, output_directory, **normalization_options):
    """Validate and normalize before creating an output directory."""
    result = normalize_remaining_domains(sources, **normalization_options)
    write_normalized_result(result, output_directory)
    return result


def load_sources_and_normalize(
    source_paths,
    output_directory,
    *,
    identity_allocations=None,
    pbf_path=None,
    expected_pbf_sha256=None,
    expected_pbf_replication_timestamp=None,
    provenance_paths=None,
    river_associations=None,
    owner_fact_transfers=None,
    prior_transit_document=None,
):
    """Read explicit files, optionally recover a verified PBF, and write output."""
    sources, inventory = load_source_documents(source_paths)
    provenance = load_provenance_documents(provenance_paths or {})
    osm_source = None
    if pbf_path is not None:
        if expected_pbf_sha256 is None or expected_pbf_replication_timestamp is None:
            raise ValueError('PBF recovery requires its expected hash and replication timestamp')
        node_ids, route_ids = _needed_osm_ids(sources['transitRoutes'])
        osm_source = recover_pinned_osm_source(
            pbf_path,
            expected_sha256=expected_pbf_sha256,
            expected_replication_timestamp=expected_pbf_replication_timestamp,
            needed_node_ids=node_ids,
            needed_route_ids=route_ids,
        )
    result = normalize_remaining_domains(
        sources,
        identity_allocations=identity_allocations,
        osm_source=osm_source,
        river_associations=river_associations,
        owner_fact_transfers=owner_fact_transfers,
        prior_transit_document=prior_transit_document,
        input_inventory=inventory,
        source_provenance=provenance,
    )
    write_normalized_result(result, output_directory)
    return result