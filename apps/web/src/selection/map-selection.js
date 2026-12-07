// Resolve map taps using explicit current directory state and selection callbacks.
import {hitTest, selectableLayerIds} from '@ivanov-gv/map-core';

const addressKinds = new Set(['address', 'entrance']);
const namedAreaKinds = new Set([
  'park', 'cemetery', 'playground', 'sports', 'woods', 'meadow', 'grass', 'scrub',
  'lake', 'pond', 'reservoir', 'river', 'canal', 'basin', 'water', 'sea', 'stream', 'ditch', 'land'
]);
const namedPathKinds = new Set(['footway', 'cycleway', 'path', 'steps', 'track', 'service']);
const directlySelectableKinds = new Set(['building', 'place', 'bridge']);

function hasName(facts) {
  return typeof facts.name === 'string' && Boolean(facts.name.trim());
}

function hasAddressFacts(facts) {
  return Object.entries(facts).some(([key, value]) => key.startsWith('addr:') && typeof value === 'string' && value.trim());
}

/*
 * After map-core identifies a hit, Web leaves incidental features unselectable. Buildings and places are direct owners;
 * bridges are meaningful map objects; paths, tracks, service roads, green/water areas and streets need names; protected
 * areas stay meaningful without names; address points and entrances need recorded address facts.
 */
export function isSelectableCanonicalEntity(entity) {
  if (!entity || typeof entity.kind !== 'string') return false;
  if (directlySelectableKinds.has(entity.kind)) return true;
  if (entity.kind === 'street') return hasName(entity.facts ?? {});
  if (addressKinds.has(entity.kind)) return hasAddressFacts(entity.facts ?? {});
  if (entity.kind === 'protected-area') return true;
  if (namedAreaKinds.has(entity.kind) || namedPathKinds.has(entity.kind)) return hasName(entity.facts ?? {});
  return false;
}

function activeIdsFromHit(hit) {
  const activeIds = hit.properties.activeIds;
  if (Array.isArray(activeIds)) return activeIds;
  try {
    const parsedIds = JSON.parse(activeIds ?? '[]');
    if (Array.isArray(parsedIds)) return parsedIds;
    return typeof parsedIds === 'string' ? [parsedIds] : [];
  } catch {
    return typeof activeIds === 'string' ? [activeIds] : [];
  }
}

function resolveCanonicalEntity(resolver, entityId, entityPart) {
  try {
    return resolver.resolve(entityId, entityPart);
  } catch (error) {
    if (error instanceof Error && error.message === `Missing canonical entity ${entityId}`) return null;
    throw error;
  }
}

// The first rendered hit and its first active identity win; co-located places stay reachable through search and buildings.
function selectTappedListing(map, event, context) {
  const hits = map.queryRenderedFeatures(event.point, {layers: ['search-place', 'search-result-places']});
  for (const hit of hits) {
    for (const id of activeIdsFromHit(hit)) {
      const feature = context.placesByEntityId.get(id);
      if (!feature) continue;
      context.showPlace(feature.properties.entityId);
      return true;
    }
  }
  return false;
}

function selectTappedRoutePoint(map, event, showPoint) {
  const routePoints = map.queryRenderedFeatures(event.point, {
    layers: ['route-point-circles']
  });
  if (routePoints.length) {
    const feature = routePoints[0];
    showPoint({
      name: feature.properties.name,
      coordinates: [...feature.geometry.coordinates],
      kind: feature.properties.role === 'from' ? 'From point' : 'To point'
    });
    return true;
  }
  return false;
}

function selectTappedStop(map, event, showPoint) {
  const stops = map.queryRenderedFeatures(event.point, {
    layers: ['transport-stops']
  });
  if (stops.length) {
    const stop = stops[0];
    showPoint({
      id: stop.properties.entityId,
      name: stop.properties.name ?? stop.properties.entityId,
      kind: 'Bus stop',
      coordinates: [...stop.geometry.coordinates],
      entityId: stop.properties.entityId,
      facts: stop.properties,
      source: 'ePodgorica'
    });
    return true;
  }
  return false;
}

function canonicalEntitiesAtHit(map, event, canonicalPlaces) {
  const layerIds = selectableLayerIds(canonicalPlaces.layerIds);
  const hits = hitTest(map, event.point, layerIds);
  const entities = [];
  for (const hit of hits) {
    const activeEntityIds = activeIdsFromHit(hit);
    const entityIds = activeEntityIds.length
      ? activeEntityIds
      : [hit.properties.streetEntityId ?? hit.properties.entityId].filter(entityId => typeof entityId === 'string');
    for (const entityId of entityIds) {
      const entityPart = Number.isInteger(hit.properties.entityPart) ? hit.properties.entityPart : undefined;
      const entity = resolveCanonicalEntity(canonicalPlaces.resolver, entityId, entityPart);
      if (entity) entities.push(entity);
    }
  }
  return entities;
}

function selectCanonicalEntity(listing, canonicalPlaces, event, showPoint) {
  const streetEntityId = listing.links?.['addr:streetEntityId'];
  const linkedStreet = streetEntityId ? canonicalPlaces.resolver.resolve(streetEntityId) : null;
  const addressName = linkedStreet?.facts.name
    ? [linkedStreet.facts.name, listing.facts['addr:housenumber']].filter(Boolean).join(' ')
    : '';
  const fallbackName = listing.kind === 'building' ? 'Building' : listing.entityId;
  const name = listing.facts.name ?? (addressName || fallbackName);
  showPoint({
    id: listing.entityId,
    entityId: listing.entityId,
    name,
    coordinates: listing.iconPoint ?? event.lngLat.toArray(),
    kind: listing.kind,
    facts: listing.facts,
    links: listing.links,
    relatedStreetName: linkedStreet?.facts.name
  });
}

// Route points, stops and canonical addresses take priority; map-core supplies other entity hits.
export function selectTappedFeature(map, event, context) {
  if (!context.isMapReady) return;
  if (selectTappedRoutePoint(map, event, context.showPoint)) return;
  if (selectTappedStop(map, event, context.showPoint)) return;
  const canonicalPlaces = context.canonicalPlaces?.();
  const entities = canonicalPlaces ? canonicalEntitiesAtHit(map, event, canonicalPlaces) : [];
  const address = entities.find(entity => addressKinds.has(entity.kind) && isSelectableCanonicalEntity(entity));
  if (address) return selectCanonicalEntity(address, canonicalPlaces, event, context.showPoint);
  if (selectTappedListing(map, event, context)) return;
  const entity = entities.find(isSelectableCanonicalEntity);
  if (entity?.kind === 'place') return context.showPlace(entity.entityId);
  if (entity) return selectCanonicalEntity(entity, canonicalPlaces, event, context.showPoint);
  if (context.onEmptyTap?.()) return;
  context.showPoint({
    name: 'Map point',
    coordinates: event.lngLat.toArray(),
    kind: 'Map point'
  });
}
