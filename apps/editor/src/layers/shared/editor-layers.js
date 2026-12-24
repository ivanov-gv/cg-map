// The layers someone chooses from, as the wiki's Editor page lists them. What belongs together on the map is edited
// together, whatever file it is stored in. `types` are the objects that can be picked; `linkedTypes` change only with
// them, such as the municipalities on both sides of a border; `contextTypes` are shown to pick from while one is edited;
// `outlineTypes` are areas full of other things, so only a tap on their line means them.
import {hasRole} from '../places/place-roles.js';
import {fileOfType, objectTypeOf} from './object-types.js';

const hasHouseNumber = ({properties}) => properties['addr:housenumber'] !== undefined;
const isPlace = ({properties}) => properties.kind !== 'building' || hasRole(properties);

export const editorLayers = [
  {
    id: 'buildings',
    group: 'Map',
    name: 'Buildings',
    summary: 'Shape, levels, material, entrances',
    types: ['building', 'entrance'],
    linkedTypes: ['address', 'place']
  },
  {
    id: 'addresses',
    group: 'Map',
    name: 'Addresses',
    summary: 'House numbers and their streets',
    types: ['building', 'entrance', 'address'],
    linkedTypes: [],
    // A building without a number is found with the layer's filter.
    isShown: hasHouseNumber
  },
  {
    id: 'places',
    group: 'Map',
    name: 'Places & points',
    summary: 'Shops, cafés, monuments, gates',
    types: ['place', 'building'],
    linkedTypes: [],
    // A building that is a place itself, such as a hotel, is one of them.
    isShown: isPlace
  },
  {
    id: 'roads',
    group: 'Map',
    name: 'Roads & paths',
    summary: 'Streets, paths, levels, directions, bridge decks',
    types: ['road', 'bridge'],
    // A junction is opened from its joint on the map, together with the roads that meet there.
    linkedTypes: ['junction', 'street', 'restriction', 'railway']
  },
  {
    id: 'green',
    group: 'Map',
    name: 'Parks & green',
    summary: 'Parks, meadows, gardens, woods',
    types: ['greenArea', 'protectedArea', 'shade'],
    linkedTypes: []
  },
  {
    id: 'water',
    group: 'Map',
    name: 'Water',
    summary: 'Lakes, rivers, the coastline',
    types: ['waterArea', 'waterway', 'sea'],
    linkedTypes: ['land', 'municipality', 'country', 'canyonRim']
  },
  {
    id: 'relief',
    group: 'Map',
    name: 'Relief',
    summary: 'Contour lines, summits and canyon edges',
    types: ['contour', 'summit', 'canyonRim'],
    linkedTypes: [],
    guideMinZoom: 13
  },
  {
    id: 'settlements',
    group: 'Map',
    name: 'Settlements & borders',
    summary: 'Towns and their areas, municipalities, country',
    types: ['settlement', 'settlementArea', 'municipality', 'country'],
    // A border on the coast is the shore of the land and the sea too.
    linkedTypes: ['street', 'land', 'sea', 'waterArea', 'waterway'],
    outlineTypes: ['settlementArea', 'municipality', 'country'],
    // Borders need a big screen.
    phoneTypes: ['settlement'],
    guideMinZoom: 7,
    // The country's towns seen together would cover its borders with rings.
    pointGuideMinZoom: 11
  },
  {
    id: 'stops',
    group: 'Transport',
    name: 'Stops',
    summary: 'Bus stops and the lines they serve',
    types: ['stop'],
    linkedTypes: ['variant'],
    guideMinZoom: 13
  },
  {
    id: 'routes',
    group: 'Transport',
    name: 'Routes',
    summary: 'Lines as stop sequences, both ways',
    types: ['line'],
    linkedTypes: ['direction', 'variant'],
    contextTypes: ['stop'],
    guideMinZoom: 13
  },
  {
    id: 'railways',
    group: 'Transport',
    name: 'Railways',
    summary: 'Tracks, platforms, stations',
    types: ['railway'],
    linkedTypes: [],
    guideMinZoom: 13
  }
];

const filesOfTypes = types => [...new Set(types.map(fileOfType))];

// The source files with the objects of a layer, for whoever needs to know what is behind it.
export const layerFiles = layer => filesOfTypes(layer.types);

// The objects that a layer offers: its own types, and on a phone only those that fit a small screen.
export function layerEntries(layer, entriesOf, isPhone = false) {
  const types = new Set((isPhone && layer.phoneTypes) || layer.types);
  const isShown = layer.isShown ?? (() => true);
  return layerFiles(layer).flatMap(filename =>
    entriesOf(filename).filter(({feature}) => types.has(objectTypeOf(filename, feature)) && isShown(feature))
  );
}

// What is drawn to pick from and belongs to another layer.
export function contextEntries(layer, entriesOf) {
  const types = new Set(layer.contextTypes ?? []);
  return filesOfTypes([...types]).flatMap(filename =>
    entriesOf(filename).filter(({feature}) => types.has(objectTypeOf(filename, feature)))
  );
}

// Whether an edit made on a layer may change this object.
export function canLayerChange(layer, filename, feature) {
  return [...layer.types, ...layer.linkedTypes].includes(objectTypeOf(filename, feature));
}

// Which layer's history holds an edit that came from elsewhere: the layer that edits the object itself, or else one that
// changes it along.
export function layerIdOfObject(filename, feature) {
  const type = objectTypeOf(filename, feature);
  const owner =
    editorLayers.find(({types}) => types.includes(type)) ??
    editorLayers.find(({linkedTypes}) => linkedTypes.includes(type));
  return owner?.id ?? filename;
}
