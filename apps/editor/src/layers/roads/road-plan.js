// A road that is drawn or reshaped, and everything that goes with it as Apply records it: what was joined to its moved
// points comes along, its ends join what they were put on, and the roads that it touches get a point there.
import {GraphChanges} from './graph-changes.js';
import {finishedEdits} from './joint-edits.js';
import {isRing, levelAt, memberAt, membersAt, placeKey, recordsAt, roadLevel} from './road-graph.js';
import {exactPlace, joinToPlace, moveGroup, touchRoads} from './road-meetings.js';

const roadsFile = 'roads.geojson';

const lastIndexOf = ({geometry: {coordinates}}) => coordinates.length - 1;
const endIndexes = feature => (isRing(feature) ? [0] : [0, lastIndexOf(feature)]);
const hasLine = feature => feature?.geometry?.type === 'LineString' && feature.geometry.coordinates.length > 1;

// Points put where another road has one get its exact coordinate, because only equal ones are joined.
function withExactPoints(feature, before, entries, ownKeys) {
  const known = new Set((before?.geometry.coordinates ?? []).map(placeKey));
  const coordinates = feature.geometry.coordinates.map(point =>
    known.has(placeKey(point)) ? point : exactPlace(point, entries, ownKeys)
  );
  return {...feature, geometry: {...feature.geometry, coordinates}};
}

// One edit of a road. edit is {key, feature, before, origins, freePoints, levels}: the places of the points that were
// taken out of their joints, and the levels chosen for its ends, {start, end}.
class RoadPlan {
  #edit;
  #context;
  #changes;
  #entry;
  #ownKeys;

  constructor(edit, context) {
    const {key, feature, before} = edit;
    const entries = context.entriesOf(roadsFile);
    this.#ownKeys = new Set([key]);
    this.#context = context;
    this.#changes = new GraphChanges(entries);
    this.#entry = {filename: roadsFile, key, feature: before};
    this.#edit = {...edit, feature: withExactPoints(feature, before, entries, this.#ownKeys)};
    this.#changes.put(this.#entry, this.#edit.feature);
  }

  // The point of the road that this one was, or null for one that was added.
  #originOf(index) {
    const {before, origins} = this.#edit;
    if (!before) return null;
    return origins ? (origins[index] ?? null) : index;
  }

  // The points that were moved, each place once: a ring is twice where it begins.
  #moves() {
    const {before, feature} = this.#edit;
    const seen = new Set();
    return feature.geometry.coordinates.flatMap((to, nextIndex) => {
      const index = this.#originOf(nextIndex);
      const from = index === null ? null : before.geometry.coordinates[index];
      if (!from || placeKey(from) === placeKey(to) || seen.has(placeKey(from))) return [];
      seen.add(placeKey(from));
      return [{from, to, index, nextIndex}];
    });
  }

  // The level someone chose for an end, or undefined where it stays as it is.
  #chosenLevel(end) {
    return end ? this.#edit.levels?.[end] : undefined;
  }

  // The road at one of its points as it is edited.
  #ownMember(index, level) {
    const entry = {...this.#entry, feature: this.#edit.feature};
    const member = memberAt(entry, index, this.#changes.levelOf);
    return {...member, level: level ?? member.level};
  }

  #join(group, coordinate, keepsLevel) {
    const exceptKeys = new Set([...this.#ownKeys, ...group.members.map(({entry}) => entry.key)]);
    return joinToPlace(this.#changes, group, {coordinate, exceptKeys, keepsLevel}, this.#context).problem ?? null;
  }

  // What a point of the road was joined to before the edit.
  #jointBefore(index) {
    const {before} = this.#edit;
    const own = memberAt({...this.#entry, feature: before}, index, this.#changes.levelOf);
    const place = before.geometry.coordinates[index];
    const others = membersAt(place, this.#changes.entries, this.#ownKeys);
    return {own, along: others.filter(({level}) => level === own.level)};
  }

  // The node that goes along with a point. A road that leaves the others alone leaves it to them.
  #nodeAlong(coordinate, {own, along}, isLeaving) {
    if (isLeaving && along.length > 0) return null;
    if (own.node) return own.node;
    const named = along.find(({node}) => node);
    const [standing] = recordsAt(coordinate, this.#changes.entries);
    return named?.node ?? standing?.feature.properties.entityId ?? null;
  }

  // Moves a point with everything that is joined to it, and joins all of that to what is there.
  #applyMove({from, to, index, nextIndex}) {
    const joint = this.#jointBefore(index);
    const {end} = this.#ownMember(nextIndex);
    const isSameEnd = Boolean(end && joint.own.end);
    const chosenLevel = isSameEnd ? this.#chosenLevel(end) : undefined;
    const isDisconnected = Boolean(this.#edit.freePoints?.has(placeKey(from)));
    const isLeaving = isDisconnected || (chosenLevel ?? joint.own.level) !== joint.own.level;
    const node = this.#nodeAlong(from, joint, isLeaving);
    const along = isLeaving ? [] : joint.along;
    moveGroup(this.#changes, {members: along, node}, from, to);
    const level = end ? (chosenLevel ?? joint.own.level) : roadLevel(this.#edit.feature.properties);
    const own = this.#ownMember(nextIndex, level);
    const keepsLevel = !end || chosenLevel !== undefined;
    return this.#join({level, node, members: [own, ...along]}, to, keepsLevel);
  }

  // An end that no moved point accounts for: a drawn one, one where the road was cut short, or one put on another level.
  #applyEnd(index) {
    const {feature, before} = this.#edit;
    const coordinate = feature.geometry.coordinates[index];
    const {end} = this.#ownMember(index);
    const origin = this.#originOf(index);
    const wasEnd = origin !== null && (origin === 0 || origin === lastIndexOf(before));
    const levelBefore = origin === null ? null : levelAt(before, origin, this.#changes.levelOf);
    const level = this.#chosenLevel(end) ?? levelBefore;
    if (wasEnd && level === levelBefore) return null;
    // On another level the road leaves its node to the others, and takes it along when it is alone there.
    const node = wasEnd ? this.#nodeAlong(coordinate, this.#jointBefore(origin), true) : null;
    const isChosen = this.#chosenLevel(end) !== undefined;
    return this.#join({level, node, members: [this.#ownMember(index, level)]}, coordinate, isChosen);
  }

  // The roads that the drawn, added and moved points lie on get a point there.
  #touchOthers() {
    const {before, feature} = this.#edit;
    const own = this.#changes.afterOf(this.#entry);
    const known = new Set((before?.geometry.coordinates ?? []).map(placeKey));
    feature.geometry.coordinates.forEach((point, index) => {
      if (known.has(placeKey(point))) return;
      touchRoads(this.#changes, point, levelAt(own, index, this.#changes.levelOf), this.#ownKeys);
    });
  }

  // Returns {feature, edits, problem}: the road itself, and the edits of everything else.
  result() {
    const moves = this.#moves();
    for (const move of moves) {
      const problem = this.#applyMove(move);
      if (problem) return {feature: this.#edit.feature, edits: [], problem};
    }
    const movedIndexes = new Set(moves.map(({nextIndex}) => nextIndex));
    for (const index of endIndexes(this.#edit.feature).filter(end => !movedIndexes.has(end))) this.#applyEnd(index);
    this.#touchOthers();
    const {edits} = finishedEdits(this.#changes);
    const {key} = this.#entry;
    return {feature: this.#changes.afterOf(this.#entry), edits: edits.filter(edit => edit.key !== key), problem: null};
  }
}

export const planRoad = (edit, context) =>
  hasLine(edit.feature) && (!edit.before || hasLine(edit.before))
    ? new RoadPlan(edit, context).result()
    : {feature: edit.feature, edits: [], problem: null};
