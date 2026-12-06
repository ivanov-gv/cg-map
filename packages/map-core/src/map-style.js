import {basemapColors as colors} from './basemap-palette.js';
import {inDrawingGroup, drawingGroupKey} from './drawing-order.js';
import {canyonLayers} from './canyon-layers.js';
import {hillLabelLayers, shadeLayers} from './hill-layers.js';
import {contourLabelLayers, contourLayers} from './contour-layers.js';
import {railwayLabelLayers, railwayLayers} from './railway-layers.js';
import {waterNameLayers} from './water-name-layers.js';
import {isOnBridge, isUnderDeck, withLevel} from './level-expressions.js';

const source = 'basemap';
const roadKind = ['get', 'kind'];
const polygon = ['==', ['geometry-type'], 'Polygon'];
const line = ['==', ['geometry-type'], 'LineString'];
const kindIs = kind => ['==', ['get', 'kind'], kind];
const kindIn = kinds => ['in', ['get', 'kind'], ['literal', kinds]];
const greenLandKinds = [
  'park', 'garden', 'woods', 'meadow', 'grass',
  'scrub', 'sports', 'cemetery', 'playground'
];
const majorRoadKinds = [
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'motorway_link',
  'trunk_link',
  'primary_link',
  'secondary_link'
];
const minorRoadKinds = ['unclassified', 'residential', 'living_street', 'service'];
const allRoadKinds = [
  ...majorRoadKinds, ...minorRoadKinds, 'pedestrian', 'footway', 'path', 'track', 'cycleway', 'steps'
];

// Zoom/width stops of street casings.
const majorCasingWidthStops = [7, 0.7, 12, 2, 16, 9, 20, 65];
const minorCasingWidthStops = [13, 1.6, 14, 3.2, 17, 10, 20, 38];
const bridgeEdgeWidthPixels = 2.2;
const raisedRoadLayerSuffix = '-on-bridge';

// Rivers line width stops: [zoom, width, zoom, width, ...] used by the 'rivers' layer.
// Exported so the entity highlight can derive the casing width from it.
export const riversLineWidthStops = [7, 0.6, 13, 3, 18, 12];

const roadKindFilter = roadKinds => ['in', roadKind, ['literal', roadKinds]];
const majorRoadFilter = roadKindFilter(majorRoadKinds);
// Ways that are not carriageways get their own pattern; one generic minor-road stroke hides the walking network.
const streetFilter = roadKindFilter(minorRoadKinds);

// Each road kind is drawn twice: the original id holds ground and lower roads below decks, and a new id holds
// roads whose own tags put them above decks. No look is inferred from a bridge outline crossing the road.
function roadLayersAtLevels(groups) {
  const groundRoads = [];
  const raisedRoads = [];
  for (const {group, layers} of groups) {
    for (const layer of layers) {
      groundRoads.push(inDrawingGroup(group, {
        ...layer,
        filter: withLevel(layer.filter, isUnderDeck)
      }));
      raisedRoads.push(inDrawingGroup(`bridge-${group}`, {
        ...layer,
        id: `${layer.id}${raisedRoadLayerSuffix}`,
        filter: withLevel(layer.filter, isOnBridge)
      }));
    }
  }
  return {groundRoads, raisedRoads};
}

// Dashes end square by default; a dotted line passes cap 'round' with zero-length dashes, so each dot is round.
function roadLineLayer({id, color, width, filter, minzoom = 0, dash, cap = dash ? 'butt' : 'round', opacity}) {
  return {
    id,
    type: 'line',
    source,
    'source-layer': 'roads',
    minzoom,
    filter: ['all', line, filter],
    layout: {'line-cap': cap, 'line-join': 'round'},
    paint: {
      'line-color': color,
      'line-width': width,
      ...(dash ? {'line-dasharray': dash} : {}),
      ...(opacity === undefined ? {} : {'line-opacity': opacity})
    }
  };
}

function zoomWidth(widthStops) {
  return ['interpolate', ['exponential', 1.5], ['zoom'], ...widthStops];
}

// Path widths grow from a thin line at zoom 13 to a street-like stroke at zoom 20.
function scaledWidth(widthAtZoom14, widthAtZoom17, widthAtZoom20) {
  const firstPathZoomFactor = 0.6;
  return [
    'interpolate',
    ['exponential', 1.5],
    ['zoom'],
    13,
    widthAtZoom14 * firstPathZoomFactor,
    14,
    widthAtZoom14,
    17,
    widthAtZoom17,
    20,
    widthAtZoom20
  ];
}

function landLayers() {
  return [
    inDrawingGroup('land', {
      id: 'background',
      type: 'background',
      paint: {'background-color': colors.background}
    }),
    inDrawingGroup('land', {
      id: 'surface-land',
      type: 'fill',
      source,
      'source-layer': 'surface',
      filter: ['all', polygon, kindIs('land')],
      paint: {'fill-color': colors.land}
    }),
    // Protected areas such as Park šuma Gorica name the land without covering it: an invisible fill keeps them
    // hit-testable, so an application can pick the named area over the unnamed woods or water inside it.
    inDrawingGroup('land', {
      id: 'protected-areas',
      type: 'fill',
      source,
      'source-layer': 'green_areas',
      filter: ['all', polygon, kindIs('protected-area')],
      minzoom: 10,
      paint: {'fill-color': colors.land, 'fill-opacity': 0}
    }),
    inDrawingGroup('land', {
      id: 'land',
      type: 'fill',
      source,
      'source-layer': 'green_areas',
      filter: ['all', polygon, kindIn(greenLandKinds)],
      paint: {
        'fill-color': ['case', ['in', ['get', 'kind'], ['literal', greenLandKinds]], colors.park, colors.land]
      }
    })
  ];
}

function waterLayers() {
  // Canonical surface lines are waterways; the retired coastline line is not a river.
  const waterwayLineFilter = [
    'all',
    ['==', ['geometry-type'], 'LineString'],
    kindIn(['river', 'stream', 'canal', 'ditch', 'drain'])
  ];
  return [
    inDrawingGroup('water', {
      id: 'water',
      type: 'fill',
      source,
      'source-layer': 'surface',
      filter: ['all', polygon, kindIn(['sea', 'lake', 'river', 'reservoir', 'pond', 'basin', 'water'])],
      paint: {'fill-color': colors.water}
    }),
    inDrawingGroup('water', {
      id: 'rivers',
      type: 'line',
      source,
      'source-layer': 'surface',
      filter: waterwayLineFilter,
      paint: {
        'line-color': colors.water,
        'line-width': ['interpolate', ['linear'], ['zoom'], ...riversLineWidthStops]
      }
    })
  ];
}

// Keep the neutral building fill independent of an owner's building tags.
function buildingLayers() {
  return [
    inDrawingGroup('buildings', {
      id: 'buildings',
      type: 'fill',
      source,
      'source-layer': 'buildings',
      filter: ['all', polygon, kindIs('building')],
      minzoom: 13,
      paint: {'fill-color': colors.building, 'fill-outline-color': colors.buildingOutline}
    })
  ];
}

// Building entrances from the canonical buildings layer (kind=entrance, Point geometry).
// Reuses the marker look from apps/web: dark circle with light halo and label
// (addr:housenumber, with future 'Ulaz <ref>' support) at zoom 18.
function entranceLayers() {
  // Label text: addr:housenumber when present; if ref becomes available in the
  // canonical tiles, append ', Ulaz <ref>'. Empty string when neither is present.
  const entranceLabelField = [
    'case',
    // addr:housenumber + ref
    ['all', ['has', 'addr:housenumber'], ['has', 'ref']],
    ['concat', ['get', 'addr:housenumber'], ', Ulaz ', ['get', 'ref']],
    // addr:housenumber only
    ['has', 'addr:housenumber'],
    ['get', 'addr:housenumber'],
    // ref only (future-proof)
    ['has', 'ref'],
    ['concat', 'Ulaz ', ['get', 'ref']],
    // none present - empty string means no label rendered
    ''
  ];

  const labelLayout = {
    'text-field': entranceLabelField,
    'text-font': ['Open Sans Semibold'],
    'text-size': 12,
    'text-anchor': 'top',
    'text-offset': [0, 0.4],
    'text-padding': 2
  };
  const labelPaint = {
    'text-color': colors.houseNumber,
    'text-halo-color': colors.houseNumberHalo,
    'text-halo-width': 1.5
  };

  return [
    inDrawingGroup('labels', {
      id: 'building-entrances',
      type: 'circle',
      source,
      'source-layer': 'buildings',
      filter: ['all', ['==', ['geometry-type'], 'Point'], kindIs('entrance')],
      minzoom: 18,
      paint: {
        'circle-radius': 3,
        'circle-color': colors.houseNumber,
        'circle-stroke-color': colors.houseNumberHalo,
        'circle-stroke-width': 1.5
      }
    }),
    inDrawingGroup('labels', {
      id: 'building-entrance-numbers',
      type: 'symbol',
      source,
      'source-layer': 'buildings',
      filter: ['all', ['==', ['geometry-type'], 'Point'], kindIs('entrance')],
      minzoom: 18,
      layout: labelLayout,
      paint: labelPaint
    })
  ];
}

// Meadows mark green owners with a destination flag, not every grassy patch.
function meadowLayers() {
  return [
    inDrawingGroup('meadows', {
      id: 'meadows',
      type: 'fill',
      source,
      'source-layer': 'green_areas',
      minzoom: 13,
      filter: ['all', polygon, kindIn(greenLandKinds), ['==', ['get', 'destination'], true]],
      paint: {'fill-color': colors.meadow}
    })
  ];
}

// Casings come first so every street fill covers the casing of the streets it crosses.
function streetLayers() {
  const minorStreetWidth = [
    'interpolate',
    ['exponential', 1.5],
    ['zoom'],
    11,
    0.8,
    14,
    ['match', roadKind, 'service', 1.2, 2],
    17,
    ['match', roadKind, 'service', 5, 8],
    20,
    ['match', roadKind, 'service', 22, 35]
  ];
  const streets = [
    roadLineLayer({
      id: 'road-casing',
      color: colors.majorStreetCasing,
      width: zoomWidth(majorCasingWidthStops),
      filter: majorRoadFilter
    }),
    roadLineLayer({
      id: 'minor-casing',
      color: colors.minorStreetCasing,
      width: zoomWidth(minorCasingWidthStops),
      filter: streetFilter,
      minzoom: 13
    }),
    roadLineLayer({id: 'minor-roads', color: colors.minorStreet, width: minorStreetWidth, filter: streetFilter, minzoom: 11}),
    roadLineLayer({
      id: 'pedestrian-streets',
      color: colors.pedestrianStreet,
      width: scaledWidth(2.5, 7, 28),
      filter: roadKindFilter(['pedestrian']),
      minzoom: 13
    }),
    roadLineLayer({
      id: 'major-roads',
      color: colors.majorStreet,
      width: ['interpolate', ['exponential', 1.5], ['zoom'], 7, 0.5, 12, 1.3, 16, 6, 20, 48],
      filter: majorRoadFilter
    })
  ];
  return streets;
}

// One outline is one deck: the fill carries every road of that crossing, and the closed line draws its dark edge.
// The group sits between ground roads and roads on bridges, so only roads whose own tags name a bridge cover it.
function bridgeLayers() {
  return [
    inDrawingGroup('bridges', {
      id: 'bridge-decks',
      type: 'fill',
      source,
      'source-layer': 'bridges',
      filter: ['all', polygon, kindIs('bridge')],
      minzoom: 12,
      paint: {'fill-color': colors.bridgeDeck}
    }),
    inDrawingGroup('bridges', {
      id: 'bridge-deck-edges',
      type: 'line',
      source,
      'source-layer': 'bridges',
      filter: ['all', polygon, kindIs('bridge')],
      minzoom: 12,
      paint: {'line-color': colors.bridgeDeckEdge, 'line-width': bridgeEdgeWidthPixels}
    })
  ];
}

// Walking paths by what they are to a walker (wiki UI 3.Core, Penpot hills rules):
// - park routes: stored `park` paths, a cream path over a casing;
// - trails: stored `trail` paths, a quiet dotted line;
// - city footpaths: stored `city` paths, small round dots;
// - stairways: a step pattern; cycleways outside parks keep their own blue dashes.
// Unclassified footways and tracks still use the trail pattern; `inGreenArea` is not a canonical fact.
const pathClass = ['get', 'pathClass'];
const isParkRoute = [
  'all',
  roadKindFilter(['footway', 'path', 'track', 'cycleway']),
  ['==', pathClass, 'park']
];
// Steps, cycleways and pedestrian streets with a trail class (OSM sac_scale) keep their own pattern.
const isTrail = [
  'all',
  roadKindFilter(['footway', 'path', 'track']),
  ['any', ['==', pathClass, 'trail'], ['!', ['has', 'pathClass']]]
];
const isCityFootpath = [
  'all',
  roadKindFilter(['footway', 'path', 'track']),
  ['==', pathClass, 'city']
];
const isCyclewayOutsideParks = ['all', roadKindFilter(['cycleway']), ['!', isParkRoute]];
// Dot spacing in line widths, the Penpot value: a zero-length dash with round caps is one dot, so 1.8 px dots sit about
// 4 px apart, centre to centre.
const dottedLine = [0, 2.2];
const trailOpacity = 0.75;

function walkingLayerGroups() {
  return [
    {
      group: 'trails',
      layers: [
        roadLineLayer({
          id: 'paths',
          color: colors.trail,
          width: scaledWidth(1, 1.5, 3),
          filter: isTrail,
          minzoom: 13,
          dash: dottedLine,
          cap: 'round',
          opacity: trailOpacity
        }),
        roadLineLayer({
          id: 'footways',
          color: colors.cityFootpath,
          width: scaledWidth(1.2, 1.8, 3.5),
          filter: isCityFootpath,
          minzoom: 13,
          dash: dottedLine,
          cap: 'round'
        })
      ]
    },
    {
      group: 'main-routes',
      layers: [
        roadLineLayer({
          id: 'park-route-casing',
          color: colors.parkRouteCasing,
          width: scaledWidth(2.4, 3.6, 9),
          filter: isParkRoute,
          minzoom: 13
        }),
        roadLineLayer({
          id: 'park-routes',
          color: colors.parkRoute,
          width: scaledWidth(1.4, 2.2, 6),
          filter: isParkRoute,
          minzoom: 13
        }),
        roadLineLayer({
          id: 'cycleways',
          color: colors.cycleway,
          width: scaledWidth(1.2, 2, 4),
          filter: isCyclewayOutsideParks,
          minzoom: 13,
          dash: [3, 1.5]
        })
      ]
    },
    {
      group: 'stairways',
      layers: [
        roadLineLayer({
          id: 'steps',
          color: colors.stairway,
          width: scaledWidth(2.4, 4, 9),
          filter: roadKindFilter(['steps']),
          minzoom: 13,
          dash: [0.4, 0.35]
        })
      ]
    }
  ];
}

const roadLayerGroups = () => [
  {group: 'streets', layers: streetLayers()},
  ...walkingLayerGroups()
];
const baseRoadLayerIds = new Set(roadLayerGroups().flatMap(({layers}) => layers.map(({id}) => id)));

// Applications that hit-test roads by style layer id pass the base ids they already use and get both levels back.
// An unknown id fails loudly, so a renamed, label or already-raised layer cannot silently drop roads from a query.
export function roadLayerIds(baseIds) {
  return baseIds.flatMap(id => {
    if (!baseRoadLayerIds.has(id)) throw new Error(`Unknown road layer: ${id}`);
    return [id, `${id}${raisedRoadLayerSuffix}`];
  });
}

// Layer IDs for hit-testing POIs plus canonical selectable features. POI layers are installed at runtime, while
// basemap layers are derived from the style so visual changes cannot silently make an owner unselectable.
const EXCLUDED_LAYER_IDS = new Set([
  'surface-land',
  'shades'
]);
const selectableSourceLayers = new Set(['buildings', 'roads', 'surface', 'green_areas', 'bridges']);

function isSelectableBasemapLayer(layer) {
  const sourceLayer = layer['source-layer'];
  if (!selectableSourceLayers.has(sourceLayer)) return false;
  if (layer.type !== 'fill' && layer.type !== 'line') return false;
  if (EXCLUDED_LAYER_IDS.has(layer.id)) return false;
  return true;
}

// Returns installed POI layers followed by selectable basemap layers for buildings, roads, water, green areas and bridges.
export function selectableLayerIds(placeLayerIds) {
  const style = mapStyle('pmtiles://archive', 'https://local.test/');
  return [...placeLayerIds, ...style.layers.filter(isSelectableBasemapLayer).map(layer => layer.id)];
}

function labelLayers() {
  return [
    inDrawingGroup('labels', {
      id: 'road-labels',
      type: 'symbol',
      source,
      'source-layer': 'roads',
      minzoom: 13,
      filter: ['all', line, kindIn(allRoadKinds), ['has', 'name'], ['!=', ['get', 'name'], '']],
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 350,
        'text-field': ['get', 'name'],
        'text-font': ['Open Sans Semibold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 13, 10, 17, 13]
      },
      paint: {
        'text-color': colors.streetLabel,
        'text-halo-color': colors.streetLabelHalo,
        'text-halo-width': 1.5
      }
    }),
    inDrawingGroup('labels', {
      id: 'building-numbers',
      type: 'symbol',
      source,
      'source-layer': 'label_points',
      filter: ['all', ['==', ['geometry-type'], 'Point'], kindIn(['building', 'entrance', 'address'])],
      minzoom: 13,
      layout: {
        visibility: 'none',
        'text-field': ['get', 'addr:housenumber'],
        'text-font': ['Open Sans Semibold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 15, 11, 21, 14],
        'text-anchor': 'center',
        'text-max-width': 6,
        'text-padding': 2
      },
      paint: {
        'text-color': colors.houseNumber,
        'text-halo-color': colors.houseNumberHalo,
        'text-halo-width': 1
      }
    })
  ];
}

// basemapURL: 'pmtiles://<archive>' for the archive read directly, or the server's TileJSON URL.
// Layers follow drawingGroups bottom to top; points of interest are installed later, above every basemap layer.
export function mapStyle(basemapURL, assetBaseURL) {
  const roads = roadLayersAtLevels(roadLayerGroups());
  const railways = railwayLayers();
  // Split railway layers into ground (in 'railways' group) and raised (in 'bridge-railways' group)
  const groundRailways = railways.filter(layer => layer.metadata?.[drawingGroupKey] === 'railways');
  const raisedRailways = railways.filter(layer => layer.metadata?.[drawingGroupKey] === 'bridge-railways');
  return {
    version: 8,
    glyphs: new URL('fonts/', assetBaseURL).href + '{fontstack}/{range}.pbf',
    sources: {
      basemap: {
        type: 'vector',
        url: basemapURL,
        attribution:
          '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a> · ODbL · Natural Earth'
      }
    },
    layers: [
      ...landLayers(),
      ...shadeLayers(),
      ...canyonLayers(),
      ...waterLayers(),
      ...buildingLayers(),
      ...meadowLayers(),
      ...contourLayers(),
      ...groundRailways,
      ...roads.groundRoads,
      ...bridgeLayers(),
      ...raisedRailways,
      ...roads.raisedRoads,
      ...contourLabelLayers(),
      // Water names first in the labels group so other labels (roads, POIs, parks, railways, hills, entrances)
      // win collisions. In MapLibre, later layers are placed first and win; water names should yield.
      ...waterNameLayers(),
      ...labelLayers(),
      ...railwayLabelLayers(),
      ...hillLabelLayers(),
      ...entranceLayers()
    ]
  };
}

// Match the 100px metric ScaleControl: it rounds distances below 200m to
// 100m or less. Unprojecting also follows latitude, viewport and pitch changes.
export function installBuildingNumberScale(map) {
  const scaleWidthPixels = 100;
  const numberScaleLimitMetres = 200;
  let isVisible;
  const update = () => {
    const {clientWidth, clientHeight} = map.getContainer();
    const left = map.unproject([clientWidth / 2 - scaleWidthPixels / 2, clientHeight / 2]);
    const right = map.unproject([clientWidth / 2 + scaleWidthPixels / 2, clientHeight / 2]);
    const shouldBeVisible = left.distanceTo(right) < numberScaleLimitMetres;
    if (shouldBeVisible !== isVisible) {
      map.setLayoutProperty('building-numbers', 'visibility', shouldBeVisible ? 'visible' : 'none');
      isVisible = shouldBeVisible;
    }
  };
  map.on('move', update);
  map.on('resize', update);
  update();
  return () => {
    map.off('move', update);
    map.off('resize', update);
  };
}
