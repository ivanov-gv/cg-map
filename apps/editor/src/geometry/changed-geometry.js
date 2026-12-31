// Whether an edit made a shape unusable. The land has 76,000 corners and a thousand holes, and every frame of a drag
// beside it asks this, so only the sides and rings that the edit changed are judged. The source state stands.
import {isArea, polygonsOf, ringsOf} from './area-magnet.js';
import {geometryProblem, pointInsidePolygon, ringStructureProblem, segmentsIntersect} from './geometry-validation.js';
import {sidesWithin} from './outline-checks.js';
import {
  boundsOfPoints,
  boundsOfRing,
  cornerName,
  cornersOfRing,
  doBoundsMeet,
  isRepeatedCorner,
  isWithinBounds
} from './ring-facts.js';
import {SideColumns} from './side-columns.js';
import {isSameJSON} from '../shared/json.js';

// The rings of one shape that another does not have. An edit keeps the rings it left alone, so few have to be compared.
function ringsMissingIn(rings, otherRings) {
  const others = new Set(otherRings);
  const missing = rings.filter(ring => !others.has(ring));
  if (missing.length === 0) return [];
  const known = new Set(rings);
  const texts = new Set(otherRings.filter(ring => !known.has(ring)).map(ring => JSON.stringify(ring)));
  return missing.filter(ring => !texts.has(JSON.stringify(ring)));
}

const hasSide = (ring, start, end) => {
  const {names, positions} = cornersOfRing(ring);
  const index = positions.get(start);
  if (index === undefined) return false;
  return names[index + 1] === end || names[index === 0 ? names.length - 2 : index - 1] === end;
};

// The sides of the changed rings that none of the rings before had, as [start, end].
function newSidesOf(changedRings, goneRings) {
  return changedRings.flatMap(ring => {
    const {names} = cornersOfRing(ring);
    const isKnown = index => goneRings.some(gone => hasSide(gone, names[index], names[index + 1]));
    return ring.slice(1).flatMap((end, index) => (isKnown(index) ? [] : [[ring[index], end]]));
  });
}

function hasCrossing(newSides, geometry) {
  if (newSides.length === 0) return false;
  const columns = new SideColumns(sidesWithin([{geometry}], boundsOfPoints(newSides.flat())), newSides.length);
  return newSides.some(([start, end]) => {
    const names = [cornerName(start), cornerName(end)];
    const isNeighbour = other => names.includes(cornerName(other.start)) || names.includes(cornerName(other.end));
    return columns.near(start, end).some(other => segmentsIntersect(start, end, other.start, other.end) && !isNeighbour(other));
  });
}

// Nothing crosses here, so one corner of a hole inside the outline tells that all of it is. Only a hole that changed, or
// one beside the changed part of the outline, can have come outside.
function hasHoleOutside([outerRing, ...holes], changedRings, changedBounds) {
  const isOuterChanged = changedRings.includes(outerRing);
  const isInDoubt = hole => changedRings.includes(hole) || (isOuterChanged && doBoundsMeet(boundsOfRing(hole), changedBounds));
  const isOutside = hole =>
    !isWithinBounds(boundsOfRing(hole), boundsOfRing(outerRing)) || !hole.some(corner => pointInsidePolygon(corner, [outerRing]));
  return holes.filter(isInDoubt).some(isOutside);
}

// Why a changed ring is unusable, or null. The importer takes a source outline that writes a corner twice in a row, as
// those of four municipalities do, so an edit elsewhere on it is not refused for that. A new repeat still is.
function changedRingProblem(ring, goneRings) {
  const known = new Set(goneRings.flatMap(gone => gone.filter(isRepeatedCorner)).map(cornerName));
  const isKnownRepeat = (corner, index) => isRepeatedCorner(corner, index, ring) && known.has(cornerName(corner));
  return ringStructureProblem(known.size > 0 ? ring.filter((corner, index) => !isKnownRepeat(corner, index)) : ring);
}

function changedAreaProblem(before, after) {
  const polygons = polygonsOf(after);
  if (polygons.length === 0) return 'shape has no polygons';
  if (polygons.some(rings => rings.length === 0)) return 'polygon has no rings';
  const changedRings = ringsMissingIn(ringsOf(after), ringsOf(before));
  const goneRings = ringsMissingIn(ringsOf(before), ringsOf(after));
  const invalidRing = changedRings.map(ring => changedRingProblem(ring, goneRings)).find(Boolean);
  if (invalidRing) return invalidRing;
  const newSides = newSidesOf(changedRings, goneRings);
  if (hasCrossing(newSides, after)) return 'ring edges cross or touch';
  const goneSides = newSidesOf(goneRings, changedRings);
  const changedBounds = boundsOfPoints([...newSides, ...goneSides].flat());
  const isOutside = polygons.some(rings => hasHoleOutside(rings, changedRings, changedBounds));
  return isOutside ? 'hole is outside its polygon' : null;
}

// Returns why an edited geometry cannot be recorded, or null. A shape that the edit left alone is not judged again.
export function changedGeometryProblem(before, after, allowedTypes) {
  if (before === after) return null;
  if (before && after && isArea(before) && isArea(after) && allowedTypes.includes(after.type)) {
    return changedAreaProblem(before, after);
  }
  return isSameJSON(before, after) ? null : geometryProblem(after, allowedTypes);
}
