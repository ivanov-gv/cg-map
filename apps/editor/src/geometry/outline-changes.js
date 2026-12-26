// What an edit did to an area, corner by corner. Areas that lie side by side share their corners, so the same changes
// made to every neighbour leave neither a gap nor an overlap between them.
import {ringsOf} from './area-magnet.js';
import {cornerName, cornersOfRing, isSameCorner, withoutRepeats} from './ring-facts.js';

const cornersOf = ring => ring.slice(0, -1);

const isSameRing = (ring, other) =>
  ring === other || (ring.length === other.length && ring.every((corner, index) => isSameCorner(corner, other[index])));

// Rings before and after as pairs, with the holes that are new or gone. A ring that keeps a corner is the same one. What
// is left was moved as a whole, and goes in order.
function pairedRings(ringsBefore, ringsAfter) {
  if (ringsBefore.length === ringsAfter.length) {
    return {pairs: ringsBefore.map((ring, index) => [ring, ringsAfter[index]]), addedHoles: [], removedHoles: []};
  }
  const unpaired = new Set(ringsBefore);
  const pairs = [];
  const strangers = [];
  for (const after of ringsAfter) {
    const before = [...unpaired].find(ring => after.some(corner => cornersOfRing(ring).positions.has(cornerName(corner))));
    if (before) {
      pairs.push([before, after]);
      unpaired.delete(before);
    } else strangers.push(after);
  }
  const movedRings = [...unpaired].slice(0, strangers.length).map((ring, index) => [ring, strangers[index]]);
  return {
    pairs: [...pairs, ...movedRings],
    addedHoles: strangers.slice(movedRings.length),
    removedHoles: [...unpaired].slice(movedRings.length)
  };
}

const squaredDistance = (first, second) => (first[0] - second[0]) ** 2 + (first[1] - second[1]) ** 2;

// Which points of the longer run the points of the shorter one are, in order, so that together they moved the least.
function closestPartners(shorter, longer) {
  const spareCount = longer.length - shorter.length;
  let costs = new Array(spareCount + 1).fill(0);
  // For every point and number of spare points left out so far, how many were left out before that point.
  const skippedBefore = shorter.map((point, index) => {
    let cheapest = 0;
    const nextCosts = [];
    const skipped = costs.map((cost, spare) => {
      if (cost < costs[cheapest]) cheapest = spare;
      nextCosts.push(costs[cheapest] + squaredDistance(point, longer[index + spare]));
      return cheapest;
    });
    costs = nextCosts;
    return skipped;
  });
  let spare = costs.indexOf(Math.min(...costs));
  const partners = [];
  for (let index = shorter.length - 1; index >= 0; index -= 1) {
    partners.unshift(index + spare);
    spare = skippedBefore[index][spare];
  }
  return partners;
}

function addPoints(changes, start, end, points) {
  if (points.length === 0) return;
  const sides = [
    [cornerName(start), cornerName(end), points],
    [cornerName(end), cornerName(start), points.toReversed()]
  ];
  for (const [startName, endName, inOrder] of sides) {
    if (!changes.added.has(startName)) changes.added.set(startName, new Map());
    changes.added.get(startName).set(endName, inOrder);
  }
}

function movePoint(changes, from, to) {
  if (!isSameCorner(from, to)) changes.moved.set(cornerName(from), to);
}

// Points were added between two corners that stayed.
function addGrownRun(changes, {start, end, before, after}) {
  let previous = start;
  let next = 0;
  closestPartners(before, after).forEach((partner, index) => {
    addPoints(changes, previous, before[index], after.slice(next, partner));
    movePoint(changes, before[index], after[partner]);
    previous = before[index];
    next = partner + 1;
  });
  addPoints(changes, previous, end, after.slice(next));
}

// Points were taken out between two corners that stayed. Each says what stood beside it.
function addShrunkRun(changes, {start, end, before, after}) {
  const partners = closestPartners(after, before);
  partners.forEach((partner, index) => movePoint(changes, before[partner], after[index]));
  const kept = new Set(partners);
  before.forEach((point, index) => {
    if (kept.has(index)) return;
    const neighbours = [before[index - 1] ?? start, before[index + 1] ?? end].map(cornerName);
    changes.removed.set(cornerName(point), neighbours);
  });
}

// The corners that both rings have, as [position before, position after] in the order of the ring. When all of them went
// elsewhere, the first one is still the first one.
function anchorsOf(before, after) {
  const {positions} = cornersOfRing(before);
  const shared = cornersOf(after).flatMap((corner, index) => {
    const position = positions.get(cornerName(corner));
    return position === undefined ? [] : [[position, index]];
  });
  if (shared.length === 0) return [[0, 0]];
  const [[firstPosition]] = shared;
  const cornerCount = before.length - 1;
  let farthest = -1;
  return shared.filter(([position]) => {
    const alongRing = (position - firstPosition + cornerCount) % cornerCount;
    const isInOrder = alongRing > farthest;
    if (isInOrder) farthest = alongRing;
    return isInOrder;
  });
}

// The corners after one position and before the next, across the end of the ring.
const cornersBetween = (corners, from, to) =>
  to > from ? corners.slice(from + 1, to) : [...corners.slice(from + 1), ...corners.slice(0, to)];

function addRingChanges(changes, before, after) {
  if (isSameRing(before, after)) return;
  const cornersBefore = cornersOf(before);
  const cornersAfter = cornersOf(after);
  const anchors = anchorsOf(before, after);
  anchors.forEach(([position, positionAfter], index) => {
    const [nextPosition, nextPositionAfter] = anchors[(index + 1) % anchors.length];
    movePoint(changes, cornersBefore[position], cornersAfter[positionAfter]);
    const run = {
      start: cornersBefore[position],
      end: cornersBefore[nextPosition],
      before: cornersBetween(cornersBefore, position, nextPosition),
      after: cornersBetween(cornersAfter, positionAfter, nextPositionAfter)
    };
    if (run.after.length >= run.before.length) addGrownRun(changes, run);
    else addShrunkRun(changes, run);
  });
}

export const noChanges = () => ({moved: new Map(), added: new Map(), removed: new Map(), addedHoles: [], removedHoles: []});

// The changes between two states of one area:
//   moved                      where a corner went, by its name
//   added                      the points that are new on a side, by the names of its two corners, in either direction
//   removed                    the two corners that stood beside one that was taken out, by its name
//   addedHoles, removedHoles   rings of the islands that are new or gone
export function outlineChanges(before, after) {
  const {pairs, addedHoles, removedHoles} = pairedRings(ringsOf(before), ringsOf(after));
  const changes = {...noChanges(), addedHoles, removedHoles};
  for (const [ringBefore, ringAfter] of pairs) addRingChanges(changes, withoutRepeats(ringBefore), withoutRepeats(ringAfter));
  return changes;
}
