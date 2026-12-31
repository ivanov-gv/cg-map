import {entryOnShownLevel, jointOnShownLevel, layerJoints, levelsOfRoadEnds} from '../shared/layer-joints.js';
import {jointMinZoom} from '../shared/joint-layer.js';
import {sourceEntriesForHits} from '../../source-data/source-overlay.js';

// The editor host's roads rules. app.js and the component harness call these instead of each keeping a copy: a broken
// level filter then fails the same browser test whichever host mounts the layer.

// The junctions to draw at this zoom, keeping only those on the one shown level.
export function roadsJointsToShow({layer, bounds, context, shownLevel, zoom}) {
  const jointsOfLayer = layerJoints[layer?.id];
  if (!jointsOfLayer || zoom < jointMinZoom) return [];
  const levelOfNode = levelsOfRoadEnds(context);
  return jointsOfLayer.joints(bounds, context).filter(joint => jointOnShownLevel(joint, shownLevel, levelOfNode));
}

// The rendered entries a click may select, leaving out objects on another shown level. levelOfNode tells the levels of the
// roads' ends; see levelsOfRoadEnds.
export function roadsPickableEntries({hits, entries, shownLevel, levelOfNode}) {
  return sourceEntriesForHits(hits, entries).filter(entry => entryOnShownLevel(entry, shownLevel, levelOfNode));
}
