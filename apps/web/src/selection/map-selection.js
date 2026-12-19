// Resolve map taps using explicit current directory state and selection callbacks.
import {hitTest, listingsAtHits as coreListingsAtHits, selectableLayerIds} from '@ivanov-gv/map-core';

const addressKinds = new Set(['address', 'entrance']);
const searchListingLayerIds = ['search-place', 'search-result-places'];
const tapHitboxSizePixels = 40;
const tapHitboxRadiusPixels = tapHitboxSizePixels / 2;
const namedAreaKinds = new Set([
  'park', 'cemetery', 'playground', 'sports', 'woods', 'meadow', 'grass', 'scrub',
  'lake', 'pond', 'reservoir', 'river', 'canal', 'basin', 'water', 'sea', 'stream', 'ditch', 'land'
]);
const namedPathKinds = new Set(['footway', 'cycleway', 'path', 'steps', 'track', 'service']);
const directlySelectableKinds = new Set(['building', 'place', 'bridge']);

// Returns each bridge's distinct linked street names, joined for its card title.
export function createBridgeTitlesByEntityId(entities) {
  const entitiesById = new Map(entities.map(entity => [entity.entityId, entity]));
  const streetNamesByBridgeId = new Map();
  for (const entity of entities) {
    const bridgeEntityId = entity.links?.bridgeEntityId;
    const streetEntityId = entity.links?.streetEntityId;
    const streetName = entitiesById.get(streetEntityId)?.facts?.name;
    if (!bridgeEntityId || typeof streetName !== 'string' || !streetName.trim()) continue;
    const streetNames = streetNamesByBridgeId.get(bridgeEntityId) ?? new Set();
    streetNames.add(streetName);
    streetNamesByBridgeId.set(bridgeEntityId, streetNames);
  }
  return new Map([...streetNamesByBridgeId].map(([bridgeEntityId, streetNames]) => [
    bridgeEntityId,
    [...streetNames].join(' / ')
  ]));
}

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

// Core resolves identities; tolerate stale IDs and malformed optional marker properties without hiding other hits.
function hitHasValidListingProperties(hit, resolver) {
  try {
    coreListingsAtHits([hit], resolver);
    return true;
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

function listingsFromHits(hits, resolver) {
  const tolerantResolver = {
    resolve(entityId, entityPart) {
      try {
        return resolver.resolve(entityId, entityPart);
      } catch (error) {
        if (error instanceof Error && error.message === `Missing canonical entity ${entityId}`) return null;
        throw error;
      }
    }
  };

  try {
    return coreListingsAtHits(hits, tolerantResolver).filter(Boolean);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }

  const validHits = hits.filter(hit => hitHasValidListingProperties(hit, tolerantResolver));
  return coreListingsAtHits(validHits, tolerantResolver).filter(Boolean);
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

function nearestFeatureAtPoint(map, features, point) {
  let nearestFeature = features[0];
  let nearestDistanceSquared = Infinity;
  for (const feature of features) {
    const projectedPosition = map.project(feature.geometry.coordinates);
    const deltaX = projectedPosition.x - point.x;
    const deltaY = projectedPosition.y - point.y;
    const distanceSquared = deltaX * deltaX + deltaY * deltaY;
    if (distanceSquared >= nearestDistanceSquared) continue;
    nearestFeature = feature;
    nearestDistanceSquared = distanceSquared;
  }
  return nearestFeature;
}

function selectTappedVehicle(map, tapBox, tapPoint, showVehicle) {
  const vehicles = map.queryRenderedFeatures(tapBox, {
    layers: ['transport-buses']
  });
  if (!vehicles.length) return false;
  showVehicle(nearestFeatureAtPoint(map, vehicles, tapPoint));
  return true;
}

function selectTappedStop(map, query, tapPoint, showStop) {
  const stops = map.queryRenderedFeatures(query, {
    layers: ['transport-stops']
  });
  if (stops.length) {
    const stop = nearestFeatureAtPoint(map, stops, tapPoint);
    showStop(stop);
    return true;
  }
  return false;
}

function selectTappedCarPark(map, tapPointCoordinates, tapPoint, context) {
  const carParkBadges = map.queryRenderedFeatures(tapPointCoordinates, {
    layers: ['transport-car-parks']
  });
  if (!carParkBadges.length) return false;
  const carParkBadge = nearestFeatureAtPoint(map, carParkBadges, tapPoint);
  const entityId = carParkBadge.properties?.entityId;
  if (typeof entityId !== 'string' || !context.placesByEntityId.has(entityId)) return false;
  context.showPlace(entityId);
  return true;
}

function selectCanonicalEntity(listing, canonicalPlaces, event, context) {
  const streetEntityId = listing.links?.['addr:streetEntityId'];
  const linkedStreet = streetEntityId ? canonicalPlaces.resolver.resolve(streetEntityId) : null;
  const addressName = linkedStreet?.facts.name
    ? [linkedStreet.facts.name, listing.facts['addr:housenumber']].filter(Boolean).join(' ')
    : '';
  const bridgeTitle = listing.kind === 'bridge'
    ? context.bridgeTitlesByEntityId?.get(listing.entityId) ?? 'Bridge'
    : null;
  const fallbackName = listing.kind === 'building' ? 'Building' : listing.entityId;
  const name = bridgeTitle ?? listing.facts.name ?? (addressName || fallbackName);
  context.showPoint({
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

// Route points and transport targets take priority; map-core supplies other map feature hits.
export function selectTappedFeature(map, event, context) {
  if (!context.isMapReady) return;
  if (selectTappedRoutePoint(map, event, context.showPoint)) return;
  const tapBox = [
    [event.point.x - tapHitboxRadiusPixels, event.point.y - tapHitboxRadiusPixels],
    [event.point.x + tapHitboxRadiusPixels, event.point.y + tapHitboxRadiusPixels]
  ];
  const tapPointCoordinates = [event.point.x, event.point.y];
  if (selectTappedVehicle(map, tapBox, event.point, context.showVehicle)) return;
  if (selectTappedStop(map, tapPointCoordinates, event.point, context.showStop)) return;
  if (selectTappedCarPark(map, tapPointCoordinates, event.point, context)) return;
  if (selectTappedStop(map, tapBox, event.point, context.showStop)) return;
  const canonicalPlaces = context.canonicalPlaces?.();
  const hits = canonicalPlaces
    ? hitTest(
      map,
      event.point,
      selectableLayerIds([...canonicalPlaces.layerIds, ...searchListingLayerIds])
    )
    : [];
  const searchListingHits = hits.filter(hit => searchListingLayerIds.includes(hit.layer.id));
  const canonicalEntityHits = hits.filter(hit => !searchListingLayerIds.includes(hit.layer.id));
  const entities = canonicalPlaces ? listingsFromHits(canonicalEntityHits, canonicalPlaces.resolver) : [];
  const address = entities.find(entity => addressKinds.has(entity.kind) && isSelectableCanonicalEntity(entity));
  if (address) return selectCanonicalEntity(address, canonicalPlaces, event, context);
  const searchListing = canonicalPlaces && listingsFromHits(searchListingHits, canonicalPlaces.resolver).find(
    entity => context.placesByEntityId.has(entity.entityId)
  );
  if (searchListing) return context.showPlace(searchListing.entityId);
  const entity = entities.find(isSelectableCanonicalEntity);
  if (entity?.kind === 'place') return context.showPlace(entity.entityId);
  if (entity) return selectCanonicalEntity(entity, canonicalPlaces, event, context);
  if (context.onEmptyTap?.()) return;
  context.showPoint({
    name: 'Map point',
    coordinates: event.lngLat.toArray(),
    kind: 'Map point'
  });
}
