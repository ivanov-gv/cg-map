// What becomes of the turn rules when the roads that they name change. A rule leads from one road over nodes or other
// roads onto a last one, and the importer refuses one that nobody could drive any more.
import {nodesOf, withProperties} from './graph-changes.js';
import {endAt, endNames, placeKey, roadLevel} from './road-graph.js';

const chainOf = ({from, to, viaWays = []}) => [from, ...viaWays, to];

const vertexOf = (coordinate, level) => `${placeKey(coordinate)} ${level}`;

// The one-way steps between the points of a road, [{from, to, departureNode, arrivalNode}]. A named end is on the level of
// its node; one without a name joins nothing.
function stepsOf({entry, after}, levelOfNode) {
  const {geometry: {coordinates}, properties} = after;
  const nodeAt = index => properties[endNames[endAt(index, coordinates.length)]];
  const vertexAt = index => {
    const end = endAt(index, coordinates.length);
    if (!end) return vertexOf(coordinates[index], roadLevel(properties));
    return nodeAt(index) ? vertexOf(coordinates[index], levelOfNode(nodeAt(index))) : `${entry.key} ${end}`;
  };
  const stepBetween = (from, to) => ({
    from: vertexAt(from),
    to: vertexAt(to),
    departureNode: nodeAt(from),
    arrivalNode: nodeAt(to)
  });
  return coordinates.slice(1).flatMap((_point, index) => {
    const along = properties.oneway === '-1' ? [] : [stepBetween(index, index + 1)];
    const against = properties.oneway === 'yes' ? [] : [stepBetween(index + 1, index)];
    return [...along, ...against];
  });
}

// The places of a node: where roads end at it, and where its record stands.
function verticesOfNode(node, changes) {
  const vertices = changes.roadsEndingAt(node).flatMap(entry => {
    const feature = changes.afterOf(entry);
    const {coordinates} = feature.geometry;
    const ends = [coordinates[0], coordinates.at(-1)].filter((_point, index) => nodesOf(feature)[index] === node);
    return ends.map(coordinate => vertexOf(coordinate, changes.levelOf(node)));
  });
  const record = changes.recordOf(node);
  const standing = record ? [vertexOf(changes.afterOf(record).geometry.coordinates, changes.levelOf(node))] : [];
  return new Set([...vertices, ...standing]);
}

// Searches the ways through the roads of one rule, in their order and over its nodes, as the importer does.
class RuleSearch {
  #stepsByRoad;
  #viaNodes;
  #verticesByNode;

  constructor({viaNodes = [], ...rule}, changes) {
    this.#stepsByRoad = chainOf(rule).map(id =>
      changes.partsOf(id).flatMap(part => stepsOf(part, changes.levelOf))
    );
    this.#viaNodes = viaNodes;
    this.#verticesByNode = new Map(viaNodes.map(node => [node, verticesOfNode(node, changes)]));
  }

  // How many of the rule's nodes are behind someone who comes to this vertex.
  #passedNodes(passed, vertex, node) {
    const next = this.#viaNodes[passed];
    const isThere = next !== undefined && this.#verticesByNode.get(next).has(vertex);
    return isThere && (node === undefined || node === next) ? passed + 1 : passed;
  }

  // Whether someone at a vertex can go on with a step. Ends that name different nodes are not joined there.
  #canGoOn({vertex, node, passed}, {departureNode}) {
    const names = [node, departureNode].filter(name => name !== undefined);
    if (new Set(names).size > 1) return false;
    const previous = this.#viaNodes[passed - 1];
    const isAtPrevious = previous !== undefined && this.#verticesByNode.get(previous).has(vertex);
    return !isAtPrevious || names.every(name => name === previous);
  }

  #stateAfter(step, roadIndex, passed) {
    const {to: vertex, arrivalNode: node} = step;
    return {vertex, node, roadIndex, passed: this.#passedNodes(passed, vertex, node)};
  }

  #firstStates() {
    return this.#stepsByRoad[0].map(step =>
      this.#stateAfter(step, 0, this.#passedNodes(0, step.from, step.departureNode))
    );
  }

  // From every state someone stays on the same road or goes onto the next one.
  #nextStates(state) {
    const reachedRoads = [state.roadIndex, state.roadIndex + 1].filter(index => index < this.#stepsByRoad.length);
    return reachedRoads.flatMap(roadIndex =>
      this.#stepsByRoad[roadIndex]
        .filter(step => step.from === state.vertex && this.#canGoOn(state, step))
        .map(step => this.#stateAfter(step, roadIndex, state.passed))
    );
  }

  #isArrived({roadIndex, passed}) {
    return roadIndex === this.#stepsByRoad.length - 1 && passed === this.#viaNodes.length;
  }

  hasWay() {
    const seen = new Set();
    const pending = this.#firstStates();
    while (pending.length > 0) {
      const state = pending.pop();
      const name = JSON.stringify(state);
      if (seen.has(name)) continue;
      if (this.#isArrived(state)) return true;
      seen.add(name);
      pending.push(...this.#nextStates(state));
    }
    return false;
  }
}

// Whether the roads and nodes of a rule still form a way that someone can drive.
export const canDriveRule = (rule, changes) => new RuleSearch(rule, changes).hasWay();

// Where a road ends now that ended at this node before: the same node if it still does, or what took its place.
function endInPlaceOf(node, before, after) {
  if (nodesOf(after).includes(node)) return node;
  return nodesOf(after)[nodesOf(before).indexOf(node)];
}

// The nodes that the roads which ended at one node end at now, as [[node, count of roads]].
function heirsOf(node, entries, changes) {
  const ends = entries
    .filter(entry => changes.afterOf(entry))
    .map(entry => endInPlaceOf(node, entry.feature, changes.afterOf(entry)));
  return [...Map.groupBy(ends, end => end)].map(([end, roads]) => [end, roads.length]);
}

// The node that a rule names after its roads went somewhere else, or null when it lost it. A rule goes along when all of
// its roads went to one place. Not so a road that left the others for an end of its own: it has nothing to turn onto.
function followedNode(node, rule, changes) {
  const name = changes.nameOf(node);
  const roads = new Set(chainOf(rule));
  const ended = changes.roadsThatEndedAt(node);
  const own = ended.filter(({feature}) => roads.has(feature.properties.entityId));
  const isLeft = changes.roadsEndingAt(node).length === 0;
  const heirs = heirsOf(node, own.length > 0 ? own : isLeft ? ended : [], changes);
  if (heirs.length === 0) return name;
  if (heirs.length > 1) return null;
  const [[heir, count]] = heirs;
  const isSameJunction = heir === name || isLeft || changes.isKnownNode(heir) || count > 1;
  return isSameJunction ? (heir ?? null) : null;
}

function withFollowedNodes(feature, changes) {
  const {viaNodes} = feature.properties;
  if (!viaNodes) return feature;
  const followed = viaNodes.map(node => followedNode(node, feature.properties, changes));
  return followed.includes(null) ? null : withProperties(feature, {viaNodes: followed});
}

// The identities that the changes so far touch: of roads, and of nodes that lost or got a road.
function touchedIds(changes) {
  const features = changes.list().flatMap(({entry, after}) => [entry.feature, after].filter(Boolean));
  return new Set(features.flatMap(feature => [feature.properties.entityId, ...nodesOf(feature)]).filter(Boolean));
}

// Makes the rules follow the roads and nodes that changed. A rule that nobody could drive any more goes.
export function followRules(changes) {
  const touched = touchedIds(changes);
  for (const entry of changes.restrictions) {
    const {properties} = entry.feature;
    const names = [...chainOf(properties), ...(properties.viaNodes ?? [])];
    if (!names.some(name => touched.has(name))) continue;
    const followed = withFollowedNodes(entry.feature, changes);
    changes.change(entry, () => (followed && canDriveRule(followed.properties, changes) ? followed : null));
  }
}

// --- Rules of roads that are split or joined

const placesOf = parts => new Set(parts.flatMap(({after}) => after.geometry.coordinates.map(placeKey)));

function placeOfNode(formerNode, changes) {
  const node = changes.nameOf(formerNode);
  const record = changes.recordOf(node);
  if (record) return placeKey(changes.afterOf(record).geometry.coordinates);
  const [entry] = changes.roadsEndingAt(node);
  if (!entry) return null;
  const feature = changes.afterOf(entry);
  return placeKey(feature.geometry.coordinates.at(nodesOf(feature)[0] === node ? 0 : -1));
}

// Where a rule goes from one of its roads onto the next: at its node, or at the one place both roads have. null when that
// cannot be told.
function placeBetween(rule, roadIndex, changes) {
  const {viaNodes = [], viaWays = []} = rule;
  if (viaWays.length === 0) return viaNodes.length === 1 ? placeOfNode(viaNodes[0], changes) : null;
  const [first, second] = chainOf(rule).slice(roadIndex, roadIndex + 2).map(id => placesOf(changes.partsOf(id)));
  const shared = [...first].filter(place => second.has(place));
  return shared.length === 1 ? shared[0] : null;
}

// Which halves of a split road stand for it in a rule that comes onto it at one point and leaves it at another. The first
// and the last road of a rule have only one of them. null when that cannot be told.
function halvesBetween(entering, leaving, splitIndex, [firstId, secondId]) {
  const points = [entering, leaving].filter(index => index !== undefined);
  const isEndAtSplit = points.length === 1 && points[0] === splitIndex;
  if (isEndAtSplit || points.includes(null)) return null;
  if (points.every(index => index <= splitIndex)) return [firstId];
  if (points.every(index => index >= splitIndex)) return [secondId];
  return entering < leaving ? [firstId, secondId] : [secondId, firstId];
}

// The one point of a road that lies at a place, or null when it has none or several there.
function pointAtPlace({geometry}, place) {
  const indexes = geometry.coordinates.flatMap((coordinate, index) => (placeKey(coordinate) === place ? [index] : []));
  return indexes.length === 1 ? indexes[0] : null;
}

// The chain of a rule with the right halves in the place of a road that is split, or null.
function chainWithHalves(rule, {after, splitIndex, ids}, changes) {
  const chain = chainOf(rule);
  const pointAfter = roadIndex => {
    const place = placeBetween(rule, roadIndex, changes);
    return place && pointAtPlace(after, place);
  };
  const links = chain.map((id, index) => {
    if (id !== ids[0]) return [id];
    const entering = index === 0 ? undefined : pointAfter(index - 1);
    const leaving = index === chain.length - 1 ? undefined : pointAfter(index);
    return halvesBetween(entering, leaving, splitIndex, ids);
  });
  return links.includes(null) ? null : links.flat();
}

function withChain(feature, chain) {
  const viaWays = chain.slice(1, -1);
  return withProperties(feature, {from: chain[0], to: chain.at(-1), viaWays: viaWays.length > 0 ? viaWays : undefined});
}

const rulesOnRoad = (id, changes) =>
  changes.restrictions.filter(({feature}) => chainOf(feature.properties).includes(id));

const lostBySplit = 'This road has turn rules that a split would lose. Remove them first.';

// Makes the rules of a road that is about to be split name the half they lead over. Returns why that cannot be, or null.
export function renameSplitRoad(entry, splitIndex, secondId, changes) {
  const after = changes.afterOf(entry);
  const firstId = after.properties.entityId;
  for (const rule of rulesOnRoad(firstId, changes)) {
    const chain = chainWithHalves(rule.feature.properties, {after, splitIndex, ids: [firstId, secondId]}, changes);
    if (!chain) return lostBySplit;
    changes.change(rule, feature => withChain(feature, chain));
  }
  return null;
}

const lostByJoin = 'These roads have turn rules that a join would lose. Remove them first.';

// Whether a rule turns where two roads are joined into one, unless it only leads on from one to the other.
function isLostByJoin(rule, joinedIds, place, changes) {
  const chain = chainOf(rule);
  return chain.slice(1).some((id, index) => {
    const pair = [chain[index], id];
    if (!pair.some(road => joinedIds.includes(road))) return false;
    const turnPlace = placeBetween(rule, index, changes);
    const isInside = index > 0 && index + 1 < chain.length - 1;
    const isLedOn = isInside && pair.every(road => joinedIds.includes(road));
    return turnPlace === null || (turnPlace === place && !isLedOn);
  });
}

// Makes the rules of two roads that are about to be joined name the one that stays. place is where they meet. Returns why
// that cannot be, or null.
export function renameJoinedRoad(keptId, goneId, place, changes) {
  const isAffected = ({feature}) => chainOf(feature.properties).some(id => id === keptId || id === goneId);
  for (const rule of changes.restrictions.filter(isAffected)) {
    const {properties} = rule.feature;
    if (isLostByJoin(properties, [keptId, goneId], placeKey(place), changes)) return lostByJoin;
    const renamed = chainOf(properties).map(id => (id === goneId ? keptId : id));
    const [from, ...rest] = renamed;
    const to = rest.pop();
    const viaWays = rest.filter((id, index) => id !== rest[index - 1]);
    changes.change(rule, feature => withChain(feature, [from, ...viaWays, to]));
  }
  return null;
}
