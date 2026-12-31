import {isArea} from '../../geometry/area-magnet.js';
import {symbolPoint} from '../../geometry/area-symbol.js';
import {objectName, typeLabel} from './object-names.js';
import {busStopHighway, fileOfType, objectTypeOf} from './object-types.js';

// What a layer does differently with the objects of one type. Every hook is optional:
//   kind(feature), title(feature, context)      the small label and the name in the inspector
//   overlapTitle(feature, context)              the name in the overlap notice, when it needs more than the title
//   sections(feature, edit)                     form sections in order, [{title, fields, isCollapsed}]
//   controls(edit)                              controls that replace single fields, {name: value => element}
//   usualValues(feature, context)               what free fields usually say, offered as a list, {name: [value]}
//   listsDependOn                               fields whose choice changes those lists
//   measures(feature, before)                   lines of facts shown under the form
//   renderExtras(container, edit)               anything else in the inspector
//   tools(feature, edit)                        extra tool buttons, [{label, run(), isDesktopOnly}]
//   vertexTools(feature, handle, edit)          what can be done at the picked point, [{id, label, run(), isDisabled}]
//   joinsLines                                  whether the points of this line join others
//   joinedPoints(entry, context)                the points of a line that others share
//   marks(feature)                              letters on the map for the picked object, [{coordinate, label}]
//   isDerived                                   it only stands for others: Apply records its companion edits, not itself
//   isViewOnly(context)                         the object can be read and not changed here
//   isReshapable(context)                       whether its shape can be changed on this screen
//   hasSymbol(feature)                          whether the layer moves the symbol that the map draws inside this area
//   course(feature, context)                    where an object without a shape runs, as lines [[lon, lat]], or none
//   isDeletable                                 whether the layer offers to delete it, where the rules allow that
//   snappedPoint(event, context, feature)       where a placed or drawn point belongs, or null for where it was put
//   limitedGeometry(geometry, change, context)  where a drag must stop, with change = {key, feature, previousGeometry,
//                                             origins, draggedIndex}, the point of a line that is dragged or null
//   hasMagnet(feature, isDrawingOutline)        whether its points go to what is close; areas and outlines do by default
//   mayContainOthers                            whether an area inside another one is no overlap
//   closesLines                                 a drawn line ends on its first point when that is tapped
//   dragTarget(geometry, context)               {feature, label} of what a moved object would belong to, or null
//   prepared(feature, context, edit)            the feature as Apply will record it
//   problem(change, context)                    why Apply must refuse it, or null
//   companionEdits(change, context)             edits of linked files that belong to it, [{filename, key, after}]
//   appliedNote(companionEdits, context)        what someone should know was taken along by Apply, or null
//   record({key, feature}, context)             keeps the object somewhere else than in a source file
//   applyLabel(edit)                            what Apply is called
//   afterApply(entry, context)                  what happens once the edit is recorded
//   deletion(entry, context)                    {problem} when it must stay, else {message, edits, options}. Options are
//                                               [{label, edits or async resolve()}]; resolve() may ask for more on the
//                                               map and gives the edits, or null to keep the object
// problem and companionEdits get change = {filename, key, feature, before, extras, origins}; origins are those of
// line-origins.js. An edit is the open one, as InspectorEditing describes it in #editContext. The context is what app.js
// gives in behaviorContext().
const behaviors = new Map();

const behaviorKey = (type, layerId) => (layerId ? `${layerId}/${type}` : type);

// Adds what a layer does differently, by object type. With a layer, only while that layer is active.
export function registerBehaviors(behaviorByType, layerId = null) {
  for (const [type, behavior] of Object.entries(behaviorByType)) {
    behaviors.set(behaviorKey(type, layerId), behavior);
  }
}

const defaultBehavior = (type, filename, layerId) => ({
  kind: () => typeLabel(type),
  title: feature => objectName(feature, filename),
  overlapTitle: (feature, context) => behaviorOf(filename, feature, layerId).title(feature, context),
  sections: () => null,
  tools: () => [],
  renderExtras: () => {},
  prepared: feature => feature,
  problem: () => null,
  companionEdits: () => [],
  appliedNote: () => null,
  deletion: () => ({message: '', edits: []}),
  measures: () => [],
  controls: () => ({}),
  vertexTools: () => [],
  joinsLines: false,
  joinedPoints: () => [],
  marks: () => [],
  isDerived: false,
  isReshapable: () => true,
  hasSymbol: feature => symbolPoint(feature) !== null,
  course: () => [],
  isDeletable: true,
  hasMagnet: (feature, isDrawingOutline) => isDrawingOutline || isArea(feature.geometry),
  mayContainOthers: true,
  isViewOnly: () => false,
  usualValues: () => ({}),
  listsDependOn: [],
  applyLabel: () => 'Apply',
  afterApply: () => {},
  dragTarget: () => null
});

export function behaviorOf(filename, feature, layerId = null) {
  const type = objectTypeOf(filename, feature);
  return {
    ...defaultBehavior(type, filename, layerId),
    ...behaviors.get(type),
    ...behaviors.get(behaviorKey(type, layerId))
  };
}

// Where the symbol of an object stands that can be moved on a layer, or null.
export function movableSymbol({filename, feature}, layerId) {
  const coordinates = symbolPoint(feature);
  return coordinates && behaviorOf(filename, feature, layerId).hasSymbol(feature) ? coordinates : null;
}

// Finds the object with a stable identity. A split object has several entries; the first part stands for it.
export const entityFinder = session => (filename, entityId) => session.entriesOfEntity(filename, entityId)[0];

// What every behavior hook may read. The host supplies the session, rules and callbacks; findEntity stays here so a
// behavior never has to know how a source entry keeps its identity.
export function createBehaviorContext(host) {
  const entriesOfType = type => {
    const filename = fileOfType(type);
    return host.entriesOf(filename).filter(({feature}) => objectTypeOf(filename, feature) === type);
  };
  return {
    ...host,
    entriesOfType,
    findEntity: entityFinder(host.session)
  };
}

// What can be added on each layer. properties are the facts the choice itself states. Bridges, protected areas and canyon
// edges are missing: the importer takes no new ones, which tests/importer.test.mjs and tests/import-roads.test.mjs prove.
const drawChoices = {
  buildings: [
    {label: 'Draw building', type: 'building', shape: 'Polygon', properties: {kind: 'building', building: 'yes'}}
  ],
  places: [{label: 'Add place', type: 'place', shape: 'Point', properties: {kind: 'place'}}],
  roads: [
    {label: 'Draw road', type: 'road', shape: 'LineString', properties: {}},
    {label: 'Draw path', type: 'road', shape: 'LineString', properties: {kind: 'path'}}
  ],
  green: [{label: 'Draw area', type: 'greenArea', shape: 'Polygon', properties: {}}],
  water: [
    {label: 'Draw water area', type: 'waterArea', shape: 'Polygon', properties: {}},
    {label: 'Draw river', type: 'waterway', shape: 'LineString', properties: {}}
  ],
  relief: [
    {label: 'Draw contour', type: 'contour', shape: 'LineString', properties: {kind: 'contour'}, isDesktopOnly: true},
    {label: 'Add summit', type: 'summit', shape: 'Point', properties: {kind: 'summit'}}
  ],
  settlements: [
    {label: 'Add town', type: 'settlement', shape: 'Point', properties: {kind: 'settlement'}},
    {
      label: 'Draw settlement area',
      type: 'settlementArea',
      shape: 'Polygon',
      properties: {kind: 'settlement-area'},
      isDesktopOnly: true
    }
  ],
  stops: [{label: 'Add stop', type: 'stop', shape: 'Point', properties: {kind: 'place', highway: busStopHighway}}],
  routes: [
    {
      label: 'New line',
      type: 'line',
      shape: 'None',
      recordKind: 'line',
      properties: {network: 'bus'},
      isDesktopOnly: true
    }
  ],
  railways: [
    {label: 'Add station', type: 'railway', shape: 'Point', properties: {kind: 'station'}},
    {label: 'Add halt', type: 'railway', shape: 'Point', properties: {kind: 'halt'}},
    {label: 'Draw rail', type: 'railway', shape: 'LineString', properties: {kind: 'rail'}},
    {label: 'Draw disused rail', type: 'railway', shape: 'LineString', properties: {kind: 'disused_rail'}},
    {label: 'Draw platform', type: 'railway', shape: 'Polygon', properties: {kind: 'platform'}}
  ]
};

export const drawChoicesOf = layer =>
  (drawChoices[layer?.id] ?? []).map(choice => ({...choice, filename: fileOfType(choice.type)}));
