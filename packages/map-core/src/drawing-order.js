// The basemap's drawing order, bottom to top, from the wiki page UI 3.Core. A bridge deck lies above the canyon, water,
// ground and roads at or below ground level, but below roads whose own tags put them on a bridge. Every basemap layer
// belongs to exactly one group, and the style lists the groups in this order.
// One corner-case override, which the wiki allows: stored shades come before canyon walls, water and buildings, so
// the parks on the riverbanks do not cover canyon walls.
// Railways on bridges (bridge=yes or positive layer, not tunnel, not negative layer) draw in bridge-railways,
// above bridge decks and ground roads, alongside raised roads.
// water-highlight: selected river line highlight drawn below water fill so it shows only where there is no water polygon.
export const drawingGroups = [
  'land',
  'shades',
  'canyon-walls',
  'canyon-rims',
  'water-highlight',
  'water',
  'buildings',
  'meadows',
  'contour-lines',
  'railways',
  // Ground and lower roads come before decks so a road passing under a bridge cannot cover its deck.
  'streets',
  'trails',
  'main-routes',
  'stairways',
  'bridges',
  'bridge-railways',
  'bridge-streets',
  'bridge-trails',
  'bridge-main-routes',
  'bridge-stairways',
  'entity-highlight',
  'labels',
  'points-of-interest',
  'selected-markers'
];

// Layer metadata is free-form in the MapLibre style specification; this key keeps the group visible to tests and to
// applications that insert their own layers relative to a group.
export const drawingGroupKey = 'map-core:drawing-group';

// Returns the layer with its drawing group recorded. Throws for an unknown group, so a typo cannot silently put a
// layer outside the order.
export function inDrawingGroup(group, layer) {
  if (!drawingGroups.includes(group)) throw new Error(`Unknown drawing group: ${group}`);
  return {...layer, metadata: {...layer.metadata, [drawingGroupKey]: group}};
}
