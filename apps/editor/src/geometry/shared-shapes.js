// Areas that lie side by side: the land and its lakes, the sea and the coast, municipalities and their borders. They
// share the very corners of their outlines, so what an edit does to the corners of one is done to all that have them.
import {boundsOfPoints, boundsOfRing, cornersOfRing, doBoundsMeet, withoutRepeats} from './ring-facts.js';

const fewestCorners = 3;

// Why an outline cannot follow an edit: more than two shapes meet at a corner that was taken out, or only a line is left.
export const conflictReasons = {junctionRemoved: 'junctionRemoved', nothingLeft: 'nothingLeft'};

const changedNames = ({moved, added, removed}) => [...moved.keys(), ...added.keys(), ...removed.keys()];

// The box around every corner that the changes name. A side that gets a point is named from both its ends.
const boundsOfChanges = changes => boundsOfPoints(changedNames(changes).map(name => name.split(',').map(Number)));

const isSamePair = ([first, second], [other, another]) =>
  (first === other && second === another) || (first === another && second === other);

// The outline being written: its corners, which of them are not where a corner was, and after which one a corner is gone.
class OutlineDraft {
  corners = [];
  #changedIndexes = new Set();
  #shortenedIndexes = new Set();

  add(corner, isChanged) {
    if (isChanged) this.#changedIndexes.add(this.corners.length);
    this.corners.push(corner);
  }

  skipCorner() {
    this.#shortenedIndexes.add(this.corners.length - 1);
  }

  get ring() {
    return [...this.corners, this.corners[0]];
  }

  get newSides() {
    const {corners} = this;
    const lastIndex = corners.length - 1;
    const isShortened = index => this.#shortenedIndexes.has(index) || (index === lastIndex && this.#shortenedIndexes.has(-1));
    const isNew = (index, next) =>
      this.#changedIndexes.has(index) || this.#changedIndexes.has(next) || isShortened(index);
    return corners.flatMap((corner, index) => {
      const next = index === lastIndex ? 0 : index + 1;
      return isNew(index, next) ? [[corner, corners[next]]] : [];
    });
  }
}

// A corner can only go where every shape that has it has the same two sides there: they get one side instead of them.
function isJunction(names, index, neighbours) {
  const previousName = names[index === 0 ? names.length - 2 : index - 1];
  return !isSamePair([previousName, names[index + 1]], neighbours);
}

// A ring with the changes made to its own corners: {ring, newSides, oldSides} or {conflict}.
function changedRing(ring, {moved, added, removed}) {
  const {names} = cornersOfRing(ring);
  const draft = new OutlineDraft();
  const oldSides = [];
  const isChanged = name => moved.has(name) || removed.has(name);
  for (let index = 0; index < names.length - 1; index += 1) {
    const [name, nextName] = [names[index], names[index + 1]];
    const points = added.get(name)?.get(nextName) ?? [];
    if (isChanged(name) || isChanged(nextName) || points.length > 0) oldSides.push([ring[index], ring[index + 1]]);
    if (removed.has(name)) {
      if (isJunction(names, index, removed.get(name))) return {conflict: conflictReasons.junctionRemoved};
      draft.skipCorner();
      continue;
    }
    draft.add(moved.get(name) ?? ring[index], moved.has(name));
    for (const point of points) draft.add(point, true);
  }
  if (draft.corners.length < fewestCorners) return {conflict: conflictReasons.nothingLeft};
  return {ring: draft.ring, newSides: draft.newSides, oldSides};
}

const hasCorner = (ring, names) => {
  const {positions} = cornersOfRing(ring);
  return names.some(name => positions.has(name));
};

// An area with the changes: {geometry, rings, conflict}, where rings has {before, ring, newSides, oldSides} for each
// ring that changed. null when the area has none of the changed corners.
function changedArea(geometry, changes, {names, bounds}) {
  const rings = [];
  const followed = before => {
    if (!doBoundsMeet(boundsOfRing(before), bounds) || !hasCorner(before, names)) return before;
    const changed = changedRing(withoutRepeats(before), changes);
    // A ring can have one end of a side that got a point, and not the side itself.
    if (changed.oldSides?.length === 0) return before;
    rings.push({before, ...changed});
    return changed.ring ?? before;
  };
  const isOnePart = geometry.type === 'Polygon';
  const coordinates = isOnePart
    ? geometry.coordinates.map(followed)
    : geometry.coordinates.map(polygon => polygon.map(followed));
  if (rings.length === 0) return null;
  return {geometry: {...geometry, coordinates}, rings, conflict: rings.find(({conflict}) => conflict)?.conflict ?? null};
}

// Every area of these entries that has a changed corner, as the changes leave it: [{entry, geometry, rings, conflict}].
// The changes are those of outline-changes.js.
export function areasWithChanges(entries, changes) {
  const names = changedNames(changes);
  if (names.length === 0) return [];
  const known = {names, bounds: boundsOfChanges(changes)};
  return entries.flatMap(entry => {
    const changed = changedArea(entry.feature.geometry, changes, known);
    return changed ? [{entry, ...changed}] : [];
  });
}
