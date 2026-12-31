// Facts about outlines that every frame of a drag asks for. The land has 76,000 corners, so they are kept: a ring is
// replaced by an edit and never changed in place.
const boundsByRing = new WeakMap();
const cornersByRing = new WeakMap();
const plainRings = new WeakMap();

export const cornerName = String;

function measuredBounds(points) {
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [longitude, latitude] of points) {
    bounds[0] = Math.min(bounds[0], longitude);
    bounds[1] = Math.min(bounds[1], latitude);
    bounds[2] = Math.max(bounds[2], longitude);
    bounds[3] = Math.max(bounds[3], latitude);
  }
  return bounds;
}

// The box around some points, as [west, south, east, north].
export const boundsOfPoints = measuredBounds;

export function boundsOfRing(ring) {
  if (!boundsByRing.has(ring)) boundsByRing.set(ring, measuredBounds(ring));
  return boundsByRing.get(ring);
}

export const doBoundsMeet = (first, second) =>
  first[0] <= second[2] && first[2] >= second[0] && first[1] <= second[3] && first[3] >= second[1];

export const isWithinBounds = (inner, outer) =>
  inner[0] >= outer[0] && inner[2] <= outer[2] && inner[1] >= outer[1] && inner[3] <= outer[3];

// The corners of a closed ring by name: {names, positions}, where names repeats the first corner at the end as the ring
// does, and positions says where in the ring a name stands.
export function cornersOfRing(ring) {
  if (!cornersByRing.has(ring)) {
    const names = ring.map(cornerName);
    const positions = new Map(names.slice(0, -1).map((name, index) => [name, index]));
    cornersByRing.set(ring, {names, positions});
  }
  return cornersByRing.get(ring);
}

export const isSameCorner = (first, second) => first[0] === second[0] && first[1] === second[1];

// Whether a corner of a ring stands twice in a row, for use with its array methods.
export const isRepeatedCorner = (corner, index, ring) => index > 0 && isSameCorner(corner, ring[index - 1]);

// A ring without the corners that stand twice in a row. Some sources write them, and they are one corner to an edit. The
// ring itself when it has none.
export function withoutRepeats(ring) {
  if (!plainRings.has(ring)) {
    const hasRepeats = ring.some(isRepeatedCorner);
    plainRings.set(ring, hasRepeats ? ring.filter((corner, index) => !isRepeatedCorner(corner, index, ring)) : ring);
  }
  return plainRings.get(ring);
}

export const middleOf = ([start, end]) => [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2];

// Twice the signed area: positive for a ring that runs counterclockwise.
export function turningOf(ring) {
  const [originLongitude, originLatitude] = ring[0];
  let twiceArea = 0;
  for (let index = 1; index < ring.length; index += 1) {
    const [start, end] = [ring[index - 1], ring[index]];
    twiceArea +=
      (start[0] - originLongitude) * (end[1] - originLatitude) - (end[0] - originLongitude) * (start[1] - originLatitude);
  }
  return twiceArea;
}
