// Search work that the public app owns: candidates from the loaded directory, row ranking, and the set of results that
// deserves a green mark. Matching, distance and formatting stay in shared/core.js; this module holds the app's policy.
import {collectSearchResults, rankSearchResults} from '../shared/core.js';
import {hasActiveSearchFilter} from './search-state.js';

// Query the current tile view once per settled camera change. Segment identity and name dedupe repeated tile copies.
export function visibleRoadFeatures(map, layers) {
  const seen = new Set();
  const features = [];
  for (const feature of map.queryRenderedFeatures({layers})) {
    const name = feature.properties?.name;
    if (typeof name !== 'string' || !name.trim()) continue;
    if (!['LineString', 'MultiLineString'].includes(feature.geometry?.type)) continue;
    const firstCoordinate = JSON.stringify(feature.geometry.coordinates[0] ?? null);
    const identity = `${name}\u0000${feature.id ?? ''}\u0000${firstCoordinate}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    features.push(feature);
  }
  return features;
}

// Street candidates depend on the current view; rebuilding them keeps a moved map's green roads and row order in step.
export function visibleRoadsFor({map, layers, hasExplicitFilter}) {
  return hasExplicitFilter ? visibleRoadFeatures(map, layers) : [];
}

export function roadNamesOf(features) {
  return new Set(features.map(feature => feature.properties.name));
}

// Collect every candidate once: the app keeps this set so a camera move never matches the same listings twice.
export function searchCandidatesFor({places, labels, roads, query, category, markerKeys, referencePoint}) {
  return collectSearchResults({
    places,
    buildingLabels: labels,
    roads,
    query,
    category,
    markerKeys,
    referencePoint
  });
}

// The centre still orders rows without a usable fix, but no distance text is shown. A fix supplies both.
export function rankedResults(candidates, centre, origin) {
  if (!centre) return [];
  return rankSearchResults(candidates, centre, {origin});
}

// Every in-view match is marked, including those past the 40-row list limit. A card or closed list never decides which
// marks the map shows; a selected place or its footprint turns green only through the selection layer instead.
export function highlightResults({
  candidates,
  roadNames,
  selectedId,
  selectedFootprintIndex,
  bounds,
  hasQuery,
  hasCategory
}) {
  if (!hasActiveSearchFilter({hasQuery, hasCategory})) return [];
  return candidates.filter(result => {
    if (String(result.id) === selectedId) return false;
    if (selectedFootprintIndex !== null && result.footprintIndex === selectedFootprintIndex) return false;
    if (result.kind === 'street') return roadNames.has(result.streetName);
    return bounds.contains(result.coordinates);
  });
}
