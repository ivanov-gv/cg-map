import {hitTest, listingsAtHits} from '@ivanov-gv/map-core';

// The canonical owners each picked Editor layer may select. The layer ids match the Editor's layer picker; an owner
// that another layer edits, such as a bridge deck under Roads, belongs to the layer that draws it.
export const editorLayerOwners = Object.freeze({
  buildings: Object.freeze(['buildings.geojson']),
  addresses: Object.freeze(['buildings.geojson']),
  places: Object.freeze(['places.geojson']),
  roads: Object.freeze(['roads.geojson', 'bridges.geojson']),
  green: Object.freeze(['green-areas.geojson']),
  water: Object.freeze(['surface.geojson']),
  relief: Object.freeze(['relief.geojson', 'canyon-rims.geojson']),
  settlements: Object.freeze(['settlements.geojson', 'administrative.geojson']),
  stops: Object.freeze(['transport-stops.geojson']),
  // A route is a stop sequence without map geometry, so its layer is listed and never picked from the map.
  routes: Object.freeze([]),
  railways: Object.freeze(['railways.geojson'])
});

// Data names each canonical document's archive source layer after the document: green-areas.geojson → green_areas.
function sourceLayerOf(owner) {
  return owner.slice(0, -'.geojson'.length).replaceAll('-', '_');
}

// Finds map-core's style layers that draw the owners, from the installed style so a renamed layer is never missed.
function basemapLayerIds(map, owners) {
  const sourceLayers = new Set(owners.map(sourceLayerOf));
  return map
    .getStyle()
    .layers.filter(layer => sourceLayers.has(layer['source-layer']))
    .map(layer => layer.id);
}

// What the inspector shows for a canonical listing: the catalog's own identity, kind, facts and links.
export function selectionDetails(listing) {
  return {
    entityId: listing.entityId,
    kind: listing.kind,
    title: listing.facts?.name ?? listing.entityId,
    facts: listing.facts ?? {},
    links: listing.links ?? {}
  };
}

// A retained edit action still expects the working source entry. It is found by the stable owner and entity id, never by
// an array position, so a changed source order cannot select another object. A derived entity has no such entry.
export function entryForListing(listing, entries) {
  return entries.find(entry => {
    const entityId = entry.feature.id ?? entry.feature.properties?.entityId;
    return entry.filename === listing.owner && entityId === listing.entityId;
  }) ?? null;
}

// Selection for one map: everything core draws inside the picked layer, and nothing from another layer.
// The resolver must be synchronous because one tap resolves its whole hit list. A layer core does not draw has no
// map layer ids, which tells the caller to list that layer instead of picking from the map.
export function createCanonicalSelection({map, resolver, placeLayerIds = [], highlight}) {
  function drawnLayerIds(layerId) {
    const owners = editorLayerOwners[layerId] ?? [];
    const placeLayers = owners.includes('places.geojson') ? placeLayerIds : [];
    return [...basemapLayerIds(map, owners), ...placeLayers];
  }

  // Core resolves parts, linked streets, rivers and bridges; the owner check then drops objects of other layers.
  function listingsAtPoint(layerId, point) {
    const owners = new Set(editorLayerOwners[layerId] ?? []);
    const layerIds = drawnLayerIds(layerId);
    if (layerIds.length === 0) return [];
    const listings = listingsAtHits(hitTest(map, point, layerIds), resolver);
    return listings.filter(listing => owners.has(listing.owner));
  }

  // The first listing in rendered order is the picked one; a caller may offer the rest as a chooser.
  function selectAt(layerId, point) {
    const listings = listingsAtPoint(layerId, point);
    if (listings.length === 0) {
      highlight.clear();
      return listings;
    }
    highlight.show(listings[0].entityId);
    return listings;
  }

  return {drawnLayerIds, listingsAtPoint, selectAt, clear: () => highlight.clear()};
}
