// Search work that the public app owns: candidates from the loaded directory, row ranking, and the set of results that
// deserves a green mark. Matching, distance and formatting stay in shared/core.js; this module holds the app's policy.
import {collectSearchResults, rankSearchResults} from '../shared/core.js';
import {focusFor, locate} from '../data-client/map-data.js';
import {hasActiveSearchFilter} from './search-state.js';

// Query the current tile view once per settled camera change. Segment identity and name dedupe repeated tile copies.
export function visibleStreetSegments(map, layers) {
  const seen = new Set();
  const features = [];
  for (const feature of map.queryRenderedFeatures({layers})) {
    const streetEntityId = feature.properties?.streetEntityId;
    if (typeof streetEntityId !== 'string' || !streetEntityId.trim()) continue;
    if (!['LineString', 'MultiLineString'].includes(feature.geometry?.type)) continue;
    const firstCoordinate = JSON.stringify(feature.geometry.coordinates[0] ?? null);
    const identity = `${streetEntityId}\u0000${feature.id ?? ''}\u0000${firstCoordinate}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    features.push(feature);
  }
  return features;
}

// Visible street segments depend on the current view and keep green road highlights in step with the map.
export function visibleStreetSegmentsFor({map, layers, hasExplicitFilter}) {
  return hasExplicitFilter ? visibleStreetSegments(map, layers) : [];
}

export function streetEntityIdsOf(features) {
  return new Set(features.map(feature => feature.properties.streetEntityId));
}

// Collect every candidate once: the app keeps this set so a camera move never matches the same listings twice.
export function searchCandidatesFor({
  places,
  streets,
  addressedEntities = [],
  query,
  category,
  markerKeys
}) {
  return collectSearchResults({
    places,
    streets,
    addressedEntities,
    query,
    category,
    markerKeys,
    locateEntity: locate,
    focusEntity: focusFor
  });
}

// The centre still orders rows without a usable fix, but no distance text is shown. A fix supplies both.
export function rankedResults(candidates, centre, origin) {
  if (!centre) return [];
  return rankSearchResults(candidates, centre, {origin});
}

// Every in-view match is marked, including those past the 40-row list limit. A card or closed list never decides which
// marks the map shows; selected entities turn green through the core selection layer instead.
export function highlightResults({
  candidates,
  visibleStreetEntityIds,
  selectedId,
  bounds,
  hasQuery,
  hasCategory
}) {
  if (!hasActiveSearchFilter({hasQuery, hasCategory})) return [];
  return candidates.filter(result => {
    if (String(result.id) === selectedId) return false;
    if (result.kind === 'street') return visibleStreetEntityIds.has(result.entityId);
    return bounds.contains(result.coordinates);
  });
}
