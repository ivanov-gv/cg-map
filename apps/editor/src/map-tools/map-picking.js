// What a tap can select: what map core draws of the active layer, and what has one of the Editor's guides there. app.js and
// the browser harness both pick through this, so a harness test proves the rule that the app follows.
import {hitTest} from '@ivanov-gv/map-core';
import {isArea} from '../geometry/area-magnet.js';
import {entryOnShownLevel} from '../layers/shared/layer-joints.js';
import {objectTypeOf} from '../layers/shared/object-types.js';
import {roadsPickableEntries} from '../layers/roads/roads-host.js';

const isAreaEntry = ({feature}) => isArea(feature.geometry);

// A view says what can be tapped now:
//   layer            the active layer
//   files            the source files that it is stored in
//   guideLayerIds    the style layers with its points and outlines, or none while the guides are hidden
//   interiorLayerId  the style layer that covers the inside of its areas, or null
//   entries          what can be selected
//   shownEntries     those, and what is only shown as context, in the order the overlay drew them
//   shownLevel       the one level of the road graph that is shown, or null for all
//   levelOfNode      tells the level of a road's end, see levelsOfRoadEnds
//   hasGuidesOnly    whether only guides count, as with a filter that shows other objects than its layer
export function createMapPicking({map, canonicalSelection}) {
  // The entries whose guides were hit. What is shown only as context cannot be selected.
  function guidedEntries(hits, {entries, shownEntries, shownLevel, levelOfNode}) {
    const selectable = new Set(entries);
    const guided = roadsPickableEntries({hits, entries: shownEntries, shownLevel, levelOfNode});
    return guided.filter(entry => selectable.has(entry));
  }

  // The areas around a place, without those that are known by their line alone.
  const surroundingAreas = (entries, {layer}) =>
    entries.filter(({filename, feature}) => !layer.outlineTypes?.includes(objectTypeOf(filename, feature)));

  // What of the drawn entries counts now. drawn is a function, because a filter spares asking the map at all.
  function shownDrawnEntries(drawn, view) {
    if (view.hasGuidesOnly) return [];
    return drawn().filter(entry => entryOnShownLevel(entry, view.shownLevel, view.levelOfNode));
  }

  const interiorLayerIds = ({interiorLayerId}) => (interiorLayerId ? [interiorLayerId] : []);

  return {
    // What is right under the point comes before the areas around it: a tap on an entrance means the entrance, although it
    // is on a building too.
    entriesAt(point, view) {
      const drawn = shownDrawnEntries(() => canonicalSelection.entriesAt(view.files, point, view.entries), view);
      const guided = guidedEntries(hitTest(map, point, view.guideLayerIds), view);
      const direct = new Set([...drawn.filter(entry => !isAreaEntry(entry)), ...guided]);
      if (direct.size > 0) return [...direct];
      const inside = guidedEntries(hitTest(map, point, interiorLayerIds(view)), view);
      return [...new Set(surroundingAreas([...drawn, ...inside], view))];
    },
    // Everything on the screen that a tap could select, so that the list serves those who cannot tap.
    entriesInView(view) {
      const entriesOn = layers => (layers.length > 0 ? guidedEntries(map.queryRenderedFeatures({layers}), view) : []);
      const drawn = shownDrawnEntries(() => canonicalSelection.entriesInView(view.files, view.entries), view);
      const direct = drawn.filter(entry => !isAreaEntry(entry));
      const surrounding = surroundingAreas([...drawn.filter(isAreaEntry), ...entriesOn(interiorLayerIds(view))], view);
      return [...new Set([...entriesOn(view.guideLayerIds), ...direct, ...surrounding])];
    }
  };
}
