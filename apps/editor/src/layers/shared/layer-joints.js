// The layers whose lines join each other, and how their joints are found, shown and opened.
import {junctionEntry} from '../roads/layer-junctions.js';
import {canNameJunctions, entriesWithin, jointsIn, levelsOf, roadLevel} from '../roads/road-graph.js';
import {waterJointsIn} from '../water/water-joins.js';

const roadsFile = 'roads.geojson';
const nodesFile = 'road-nodes.geojson';
const waterFile = 'water.geojson';

// By layer: joints(view, context) gives [{coordinate, status}], entry(joint) what a tap opens if anything, levels(view, context) the
// levels there that can be shown alone.
export const layerJoints = {
  roads: {
    joints: (view, {entriesOf}) => jointsIn(view, entriesOf(roadsFile)),
    // Older rules cannot name junctions, so there is nothing to open.
    entry: ({coordinate}, context) => (canNameJunctions(context.rules) ? junctionEntry(coordinate) : null),
    levels: (view, {entriesOf}) => {
      const entries = entriesOf(roadsFile);
      return [...new Set(entriesWithin(entries, view).flatMap(({feature}) => levelsOf(feature, entries)))];
    }
  },
  water: {joints: (view, {entriesOf}) => waterJointsIn(view, entriesOf(waterFile))}
};

// The levels an object is on, by file. Files without levels are on all of them. Lights and crossings have no level of
// their own; nearly all of them are on the ground, and the junction shows those that are not.
export const levelsByFile = {[roadsFile]: levelsOf, [nodesFile]: () => [0]};

// One shown level filters picking and joining. Files without levels are on every level. Road ends follow their junctions,
// so the file's entries are needed to know which level a road is on.
export const entryOnShownLevel = ({filename, feature}, shownLevel, entries = []) =>
  shownLevel === null || (levelsByFile[filename]?.(feature, entries).includes(shownLevel) ?? true);

// A joint belongs to the shown level when one of its roads does, or by the joint's own level when no members are kept.
// Version 5 road ends have no stored level, so their linked junctions need the file's entries to answer.
export const jointOnShownLevel = ({members, level}, shownLevel, entries = []) =>
  shownLevel === null ||
  (members ? members.some(({entry}) => entryOnShownLevel(entry, shownLevel, entries)) : level === shownLevel);

// What the map needs to know of them. A text is the only list that a style can search.
export function levelFacts({filename, feature}, entries = []) {
  const levels = levelsByFile[filename]?.(feature, entries);
  if (!levels) return {};
  return {levelKeys: `,${levels.join(',')},`, ownLevel: filename === roadsFile ? roadLevel(feature.properties) : 0};
}
