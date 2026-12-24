import {hitTest, listingsAtHits} from '@ivanov-gv/map-core';
import {entityKey} from '../source-data/object-identity.js';

// Data names each canonical document's archive source layer after the document: green-areas.geojson → green_areas.
const sourceLayerOf = filename => filename.replace(/\.geojson$/, '').replaceAll('-', '_');

// map-core's style layers that draw these files, read from the installed style so a renamed layer is never missed.
function basemapLayerIds(map, files) {
  const sourceLayers = new Set(files.map(sourceLayerOf));
  return map
    .getStyle()
    .layers.filter(layer => sourceLayers.has(layer['source-layer']))
    .map(layer => layer.id);
}

const isPlaceMarker = hit => hit.properties.activeIds !== undefined;

// Entries are looked up on every tap, and one list of them stays the same until an edit.
const entriesByEntity = new WeakMap();

function entryByEntityKey(entries) {
  if (!entriesByEntity.has(entries)) {
    entriesByEntity.set(entries, new Map(entries.map(entry => [entityKey(entry.feature.properties), entry])));
  }
  return entriesByEntity.get(entries);
}

// What core draws at a point, as objects that can be edited. A road is picked as the piece of road under the tap and not
// as its street, because a piece is what an edit changes; a place marker stands for every place that core drew it for.
// Objects are matched by their stable identity, never by a position in a file, and only among the given entries, so
// nothing outside the picked layer can be selected.
export function createCanonicalSelection({map, resolver, placeLayerIds = []}) {
  const drawnLayerIds = files => [...basemapLayerIds(map, files), ...placeLayerIds];

  function entityKeysOf(hit) {
    if (!isPlaceMarker(hit)) return [entityKey(hit.properties)];
    return listingsAtHits([hit], resolver).map(entityKey);
  }

  function entriesOfHits(hits, entries) {
    const entryByKey = entryByEntityKey(entries);
    const found = hits.flatMap(entityKeysOf).map(key => entryByKey.get(key));
    return [...new Set(found)].filter(Boolean);
  }

  // files are those that the picked layer is stored in.
  return {
    drawnLayerIds,
    // The entries under a point, the topmost first.
    entriesAt: (files, point, entries) => entriesOfHits(hitTest(map, point, drawnLayerIds(files)), entries),
    // The entries anywhere on the screen.
    entriesInView(files, entries) {
      const layers = drawnLayerIds(files);
      return entriesOfHits(layers.length > 0 ? map.queryRenderedFeatures({layers}) : [], entries);
    }
  };
}
