// The shaded side of a hill belongs to its green area and lies inside it. It follows the outline of the area, and an edit
// that would leave it outside is refused here by name.
import {polygonsOf, ringsOf} from '../../geometry/area-magnet.js';
import {isOnGround} from '../../geometry/area-rings.js';
import {translateGeometry} from '../../geometry/geometry-editing.js';
import {nearestPointOnLine} from '../../geometry/geometry-measures.js';
import {isAreaWithin, pulledInside} from '../../geometry/inside-area.js';
import {outlineChanges} from '../../geometry/outline-changes.js';
import {areasWithChanges} from '../../geometry/shared-shapes.js';
import {isSameShape, wholeOffset} from '../buildings/moved-shapes.js';

export const greenAreasFile = 'green-areas.geojson';

// Where a shade ends on the outline of its area, it does so up to rounding.
const endsOnOutlineMetres = 0.5;
const cannotFollowMessage = 'The shade of this area would lie outside it. Change or delete the shade first.';

export const shadesOf = ({feature}, context) =>
  context.entriesOfType('shade').filter(entry => entry.feature.properties.greenAreaEntityId === feature.properties.entityId);

export const ownerOf = ({properties}, context) =>
  context.entriesOf(greenAreasFile).find(({feature}) => feature.properties.entityId === properties.greenAreaEntityId);

function nearestPlace(point, sides) {
  const places = sides.map(side => nearestPointOnLine(point, side));
  return places.reduce((first, second) => (second.distanceMetres < first.distanceMetres ? second : first));
}

const withPoints = (geometry, change) => ({
  ...geometry,
  coordinates: geometry.coordinates.map(polygon => polygon.map(ring => ring.map(change)))
});

// The points of a shade that end on a side of the outline go to what that side has become.
function withEndsOnOutline(geometry, rings, owner) {
  const oldSides = rings.flatMap(ring => ring.oldSides);
  const newSides = rings.flatMap(ring => ring.newSides);
  if (oldSides.length === 0 || newSides.length === 0) return geometry;
  return withPoints(geometry, point => {
    const isOnOldSide = nearestPlace(point, oldSides).distanceMetres <= endsOnOutlineMetres;
    const isOnNewSide = nearestPlace(point, newSides).distanceMetres === 0;
    return isOnOldSide && !isOnNewSide ? pulledInside(nearestPlace(point, newSides).coordinate, owner) : point;
  });
}

// A hole cut into the area is cut into the shade that lies all around it.
function withHoles(geometry, holes) {
  const holesIn = rings => holes.filter(hole => hole.every(point => isOnGround(point, {type: 'Polygon', coordinates: rings})));
  return {...geometry, coordinates: polygonsOf(geometry).map(rings => [...rings, ...holesIn(rings)])};
}

function followingShade(shade, before, after) {
  const offset = wholeOffset(before, after);
  if (offset && ringsOf(before).flat().length === ringsOf(after).flat().length) return translateGeometry(shade, ...offset);
  const changes = outlineChanges(before, after);
  const entry = {feature: {geometry: shade}};
  const [followed] = areasWithChanges([entry], changes);
  if (followed?.conflict) return null;
  const [owner] = areasWithChanges([{feature: {geometry: before}}], changes);
  const geometry = withEndsOnOutline(followed?.geometry ?? shade, owner?.rings ?? [], after);
  return withHoles(geometry, changes.addedHoles);
}

// What the shades of an area become with its new outline: {edits}, or {problem} when one cannot follow.
export function shadeFollowers({key, feature, before}, context) {
  if (!before || isSameShape(before.geometry, feature.geometry)) return {edits: []};
  const edits = shadesOf({key, feature}, context).map(shade => {
    const geometry = followingShade(shade.feature.geometry, before.geometry, feature.geometry);
    return {filename: greenAreasFile, key: shade.key, after: geometry && {...shade.feature, geometry}};
  });
  const isLeftOutside = edits.some(({after}) => !after || !isAreaWithin(after.geometry, feature.geometry));
  if (isLeftOutside) return {problem: cannotFollowMessage};
  return {edits: edits.filter(({key: shadeKey, after}) => {
    const shade = context.session.workingFeature(greenAreasFile, shadeKey);
    return !isSameShape(shade.geometry, after.geometry);
  })};
}

// A dragged point of a shade that the magnet brings to the outline ends just inside it.
export function shadeInsideOwner(feature, context) {
  const owner = ownerOf(feature, context);
  if (!owner) return feature;
  const area = owner.feature.geometry;
  return {...feature, geometry: withPoints(feature.geometry, point => pulledInside(point, area))};
}

export function shadeProblem({feature, before}, context) {
  if (before && isSameShape(before.geometry, feature.geometry)) return null;
  const owner = ownerOf(feature, context);
  if (!owner || isAreaWithin(feature.geometry, owner.feature.geometry)) return null;
  return 'The shade must stay inside its green area.';
}
