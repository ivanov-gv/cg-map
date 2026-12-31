import {hitTest, listingsAtHits} from '@ivanov-gv/map-core';
import {entityKey} from '../source-data/object-identity.js';
import {sourceLayerOf} from './tile-features.js';

// The source layer that a style layer draws. Those of the working map read no tiles and state it in their metadata.
const drawnSourceLayer = layer => layer['source-layer'] ?? layer.metadata?.sourceLayer;

// The style layers that draw these files or the symbols of places, read from the installed style so that a renamed layer
// is never missed.
function drawnLayerIds(map, files) {
  const sourceLayers = new Set(files.map(sourceLayerOf));
  return map
    .getStyle()
    .layers.filter(layer => sourceLayers.has(drawnSourceLayer(layer)) || layer.source === 'places')
    .map(layer => layer.id);
}

const isPlaceMarker = hit => hit.properties.activeIds !== undefined;
// map-core looks up the places of a marker in a directory. Their identity is all that is needed here, and the released
// directory has no place that was added in this session.
const identityDirectory = {resolve: (entityId, entityPart) => ({entityId, entityPart})};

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
export function createCanonicalSelection({map}) {
  function entityKeysOf(hit) {
    if (!isPlaceMarker(hit)) return [entityKey(hit.properties)];
    return listingsAtHits([hit], identityDirectory).map(entityKey);
  }

  function entriesOfHits(hits, entries) {
    const entryByKey = entryByEntityKey(entries);
    const found = hits.flatMap(entityKeysOf).map(key => entryByKey.get(key));
    return [...new Set(found)].filter(Boolean);
  }

  // files are those that the picked layer is stored in.
  return {
    // The entries under a point, the topmost first.
    entriesAt: (files, point, entries) => entriesOfHits(hitTest(map, point, drawnLayerIds(map, files)), entries),
    // The entries anywhere on the screen.
    entriesInView(files, entries) {
      const layers = drawnLayerIds(map, files);
      return entriesOfHits(layers.length > 0 ? map.queryRenderedFeatures({layers}) : [], entries);
    }
  };
}
