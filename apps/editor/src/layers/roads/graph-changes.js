// Changes of the road graph that belong together: of roads, of the junction records at their nodes, and of the turn rules
// that name them. A node has one place and one level on every road that ends at it, so both are changed here for all.
import {endNames, graphIndexOf, placeKey, recordLevel} from './road-graph.js';
import {isSameJSON} from '../../shared/json.js';

const roadsFile = 'roads.geojson';
const groundLevel = 0;
// What a junction record says beside its level.
const junctionFacts = ['junctionKind', 'crossing', 'traffic_signals', 'entrance'];

const isLocalNode = node => node.startsWith('local:');
export const newLocalId = () => `local:${crypto.randomUUID()}`;

// The feature with other facts. One set to undefined is taken away.
export function withProperties(feature, properties) {
  const stated = Object.entries({...feature.properties, ...properties}).filter(([, value]) => value !== undefined);
  return {...feature, properties: Object.fromEntries(stated)};
}

export const withCoordinates = (feature, coordinates) => ({...feature, geometry: {...feature.geometry, coordinates}});

export const nodesOf = ({properties}) => [properties.startNode, properties.endNode];

const factsOf = ({properties}) =>
  Object.fromEntries(junctionFacts.filter(name => properties[name] !== undefined).map(name => [name, properties[name]]));

const hasFacts = record => Object.keys(factsOf(record)).length > 0;

const newRecord = (node, coordinate, facts) =>
  withProperties(
    {
      type: 'Feature',
      properties: {entityId: node, kind: 'junction'},
      geometry: {type: 'Point', coordinates: coordinate}
    },
    facts
  );

export class GraphChanges {
  #index;
  #changed = new Map();
  // What a node is called now, where all of it went to another ID.
  #names = new Map();

  // entries are those of the roads file as they stand now.
  constructor(entries) {
    this.entries = entries;
    this.#index = graphIndexOf(entries);
  }

  // An object as these changes leave it, or null once it is gone.
  afterOf({key, feature}) {
    return this.#changed.has(key) ? this.#changed.get(key).after : feature;
  }

  // Several changes of one object, such as a rule that two split roads share, add up to one edit.
  change(entry, change) {
    const after = this.afterOf(entry);
    if (after) this.#changed.set(entry.key, {entry: this.#changed.get(entry.key)?.entry ?? entry, after: change(after)});
  }

  remove(entry) {
    this.change(entry, () => null);
  }

  // States what an object is now. An entry without a feature is one that was not there before.
  put(entry, after) {
    this.#changed.set(entry.key, {entry, after});
  }

  // The local ID of a new object is its key and its identity.
  add(localId, feature) {
    this.put({filename: roadsFile, key: localId, feature: null}, feature);
  }

  // The objects that are not what they were: [{entry, after}]. The feature of an entry that is new is null.
  list() {
    return [...this.#changed.values()].filter(({entry, after}) => !isSameJSON(entry.feature, after));
  }

  edits() {
    return this.list().map(({entry: {key}, after}) => ({filename: roadsFile, key, after}));
  }

  // The turn rules that were there before, with what they say now. What was added here is not among them.
  get restrictions() {
    return this.#index.restrictions
      .map(entry => ({...entry, feature: this.afterOf(entry)}))
      .filter(({feature}) => feature !== null);
  }

  // --- What the changed graph is like

  // The changed objects that were not there before, by a test of what they are now.
  #added(isWanted) {
    return [...this.#changed.values()].filter(({entry, after}) => !entry.feature && after && isWanted(after));
  }

  // The parts of the road with this identity, as they are now: [{entry, after}].
  partsOf(entityId) {
    const known = (this.#index.roadsById.get(entityId) ?? []).map(entry => ({entry, after: this.afterOf(entry)}));
    const isPart = ({properties, geometry}) => geometry?.type === 'LineString' && properties.entityId === entityId;
    return [...known.filter(({after}) => after), ...this.#added(isPart)];
  }

  // The junction record of a node, as an entry whose feature is that of before, or null.
  recordOf(node) {
    const known = this.#index.recordByNode.get(node);
    if (known) return this.afterOf(known) ? known : null;
    const [added] = this.#added(({properties}) => properties.kind === 'junction' && properties.entityId === node);
    return added?.entry ?? null;
  }

  levelOf = node => {
    const record = this.recordOf(node);
    return record ? recordLevel(this.afterOf(record)) : groundLevel;
  };

  recordsAt(coordinate) {
    const place = placeKey(coordinate);
    const known = (this.#index.recordsByPlace.get(place) ?? []).map(entry => ({entry, after: this.afterOf(entry)}));
    const isThere = ({properties, geometry}) => properties.kind === 'junction' && placeKey(geometry.coordinates) === place;
    return [...known.filter(({after}) => after && isThere(after)), ...this.#added(isThere)].map(({entry, after}) => ({
      ...entry,
      feature: after
    }));
  }

  // The ID of a node after everything that ended at it was given another one.
  nameOf(node) {
    return this.#names.has(node) ? this.nameOf(this.#names.get(node)) : node;
  }

  // Whether a node was there before these changes.
  isKnownNode(node) {
    return this.#index.roadsByNode.has(node) || this.#index.recordByNode.has(node);
  }

  roadsThatEndedAt(node) {
    return this.#index.roadsByNode.get(node) ?? [];
  }

  // The roads that end at a node now, as entries.
  roadsEndingAt(node) {
    const candidates = new Map(this.roadsThatEndedAt(node).map(entry => [entry.key, entry]));
    for (const [key, {entry}] of this.#changed) candidates.set(key, entry);
    return [...candidates.values()].filter(entry => {
      const after = this.afterOf(entry);
      return after?.geometry?.type === 'LineString' && nodesOf(after).includes(node);
    });
  }

  // --- Nodes

  #renameNode(node, next) {
    this.#names.delete(next);
    this.#names.set(node, next);
    for (const entry of this.roadsEndingAt(node)) {
      this.change(entry, feature => {
        const [startNode, endNode] = nodesOf(feature).map(known => (known === node ? next : known));
        return withProperties(feature, {startNode, endNode});
      });
    }
  }

  // Two nodes that came to one place become one. What both records say is kept on one of them.
  #mergeNode(gone, kept) {
    this.#renameNode(gone, kept);
    const goneRecord = this.recordOf(gone);
    if (!goneRecord) return;
    const facts = factsOf(this.afterOf(goneRecord));
    const keptRecord = this.recordOf(kept);
    if (keptRecord) this.change(keptRecord, record => withProperties(record, {...facts, ...factsOf(record)}));
    this.remove(goneRecord);
  }

  // Which of several nodes at one place stays: one with a light or a crossing, then one that needs no other level, of two
  // such ones the imported one, and of two equal ones the first.
  #preferredNode(nodes, level) {
    const rank = node => {
      const record = this.recordOf(node);
      if (record && hasFacts(this.afterOf(record))) return 0;
      const isOnLevel = this.levelOf(node) === level;
      return (isOnLevel ? 1 : 3) + (isLocalNode(node) ? 1 : 0);
    };
    return nodes.toSorted((first, second) => rank(first) - rank(second))[0];
  }

  // The level of an imported node is recorded under a new identity: a new record cannot claim an imported one.
  #nodeWithRecord(node, coordinate, facts) {
    const named = isLocalNode(node) ? node : newLocalId();
    this.add(named, newRecord(named, coordinate, facts));
    if (named !== node) this.#renameNode(node, named);
    return named;
  }

  // Puts a node, with every road that ends at it, on a level. Returns its ID from then on.
  #nodeOnLevel(node, level, coordinate) {
    if (this.levelOf(node) === level) return node;
    const record = this.recordOf(node);
    if (!record) return this.#nodeWithRecord(node, coordinate, {level});
    // Without a level it is on the ground.
    this.change(record, feature => withProperties(feature, {level: level === groundLevel ? undefined : level}));
    return node;
  }

  // One node for a place and a level, and gives its ID. nodes are the ones that meet there with every road that ends at
  // them, and may be empty or undefined; without any it is a new one.
  nodeAt(coordinate, {nodes, level}) {
    const known = [...new Set(nodes.filter(Boolean).map(node => this.nameOf(node)))];
    const kept = known.length > 0 ? this.#preferredNode(known, level) : newLocalId();
    for (const node of known) if (node !== kept) this.#mergeNode(node, kept);
    return this.#nodeOnLevel(kept, level, coordinate);
  }

  // Makes the members of one place that end there end at one node. Where all roads only pass, nothing needs a node, and
  // only what already stands there is one.
  joinAt(coordinate, {members, nodes, level}) {
    const ending = members.filter(({end}) => end);
    if (ending.length === 0 && !nodes.some(Boolean)) return;
    const node = this.nodeAt(coordinate, {nodes, level});
    for (const {entry, end, isRing} of ending) {
      const names = isRing ? Object.values(endNames) : [endNames[end]];
      this.change(entry, feature => withProperties(feature, Object.fromEntries(names.map(name => [name, node]))));
    }
  }

  // What stands at a node goes with it.
  moveRecord(node, coordinate) {
    const record = node && this.recordOf(node);
    if (record) this.change(record, feature => withCoordinates(feature, coordinate));
  }

  // States what stands at a place, {junctionKind, crossing, …}; an undefined fact is taken away. node is the one there. It
  // is null where roads only pass and nothing stands yet, and then level is theirs.
  setFacts({node, level}, coordinate, facts) {
    const record = node && this.recordOf(node);
    const isStated = Object.values(facts).some(value => value !== undefined);
    if (record) this.change(record, feature => withProperties(feature, facts));
    else if (isStated && node) this.#nodeWithRecord(node, coordinate, facts);
    else if (isStated) this.#nodeWithRecord(newLocalId(), coordinate, {...facts, level: level || undefined});
  }

  // A record that says nothing goes: one without facts on the ground, or one that gave a level to a node that no road ends
  // at any more.
  dropEmptyRecords() {
    const changedNodes = this.list().flatMap(({entry: {feature}, after}) =>
      [feature, after].filter(Boolean).flatMap(({properties}) => [
        properties.startNode,
        properties.endNode,
        properties.entityId
      ])
    );
    for (const node of new Set(changedNodes.filter(Boolean))) {
      const record = this.recordOf(node);
      if (!record || hasFacts(this.afterOf(record))) continue;
      const isLevelNeeded = this.levelOf(node) !== groundLevel && this.roadsEndingAt(node).length > 0;
      if (!isLevelNeeded) this.remove(record);
    }
  }
}
