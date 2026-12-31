// The layers whose lines join each other, and how their joints are found, shown and opened.
import {junctionEntry} from '../roads/layer-junctions.js';
import {entriesWithin, isRoad, jointsIn, levelsOf, levelsOfNodes, roadLevel} from '../roads/road-graph.js';
import {waterJointsIn} from '../water/water-joins.js';

const roadsFile = 'roads.geojson';
const waterFile = 'surface.geojson';

// What tells the level of a road's end in this state of the roads file. The other functions here take it, because a road
// alone does not say how high it ends.
export const levelsOfRoadEnds = ({entriesOf}) => levelsOfNodes(entriesOf(roadsFile));
const onTheGround = () => 0;

function levelsInView(view, context) {
  const levelOfNode = levelsOfRoadEnds(context);
  const entries = entriesWithin(context.entriesOf(roadsFile), view);
  return [...new Set(entries.flatMap(({feature}) => levelsOf(feature, levelOfNode)))];
}

// By layer: joints(view, context) gives [{coordinate, status}], entry(joint) what a tap opens if anything, levels(view,
// context) the levels there that can be shown alone.
export const layerJoints = {
  roads: {
    joints: (view, {entriesOf}) => jointsIn(view, entriesOf(roadsFile)),
    entry: ({coordinate}) => junctionEntry(coordinate),
    levels: levelsInView
  },
  water: {joints: (view, {entriesOf}) => waterJointsIn(view, entriesOf(waterFile))}
};

const levelsOfEntry = ({filename, feature}, levelOfNode) => (filename === roadsFile ? levelsOf(feature, levelOfNode) : null);

// One shown level filters picking and joining. Files without levels are on every level.
export const entryOnShownLevel = (entry, shownLevel, levelOfNode = onTheGround) =>
  shownLevel === null || (levelsOfEntry(entry, levelOfNode)?.includes(shownLevel) ?? true);

// A joint belongs to the shown level when one of its roads does, or where no road is, by the level of what stands there.
export function jointOnShownLevel({members = [], groups, level}, shownLevel, levelOfNode = onTheGround) {
  if (shownLevel === null) return true;
  if (members.length > 0) return members.some(({entry}) => entryOnShownLevel(entry, shownLevel, levelOfNode));
  return (level ?? groups[0].level) === shownLevel;
}

// What the map needs to know of them. A text is the only list that a style can search.
export function levelFacts(entry, levelOfNode = onTheGround) {
  const levels = levelsOfEntry(entry, levelOfNode);
  if (!levels) return {};
  const ownLevel = isRoad(entry) ? roadLevel(entry.feature.properties) : levels[0];
  return {levelKeys: `,${levels.join(',')},`, ownLevel};
}
