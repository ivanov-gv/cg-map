import {LiveStream} from './live-stream.js';
import {carParkBadgeFeatures, carParkNumbers, vehicleFeatures} from './live-vehicles.js';
import {
  eastwardLineRuns,
  lineNumberAnchorsForLines,
  lineNumberSpacingMetresAtZoomBand,
  measureRoutePathsByLine,
  minimumLineNumberSeparationMetresAtZoomBand,
  mergeVariantPaths
} from './transit-lines.js';

const liveViewIntervalMilliseconds = 100;
const defaultBusColour = '#1769AA';
const dimmedTransportOpacity = 0.33;
const selectedBusRingColour = '#D64545';
const selectedBusRingRadiusPixels = 18;
const selectedBusRingStrokeWidthPixels = 2;
const selectedStopRadiusPixels = 6;
const selectedStopStrokeWidthPixels = 2.5;
const pickedStopColour = '#243F37';
const pickedStopRadiusPixels = 7;
const pickedStopStrokeWidthPixels = 3;
const stopRadiusPixels = 5;
const stopStrokeWidthPixels = 2;
// Limits the gap between adjacent route strands at close zooms.
const maximumStrandStepPixels = 5;
// Caps total separation so busy stops remain a compact bundle.
const maximumBundleWidthPixels = 30;
// Outlines selected routes in white so they remain distinct from the basemap.
const selectedRouteCasingWidthRatio = 1.4;
// Keeps selected routes legible as the map zooms in.
const selectedRouteLineWidthPixels = ['interpolate', ['linear'], ['zoom'], 12, 2, 14, 3, 16, 5];
const selectedRouteCasingWidthPixels = [
  'interpolate', ['linear'], ['zoom'],
  12, 2 * selectedRouteCasingWidthRatio,
  14, 3 * selectedRouteCasingWidthRatio,
  16, 5 * selectedRouteCasingWidthRatio
];
// Keeps overlapping lines together until close zooms make their strands useful.
const selectedRouteStrandOffsetPixels = [
  'interpolate', ['linear'], ['zoom'],
  14, 0,
  16, ['get', 'strandOffsetPixels']
];
const lineNumberZoomBands = [12, 13, 14, 15, 16, 17, 18];
const empty = () => ({type: 'FeatureCollection', features: []});
const selectedLinePreviewLayerIds = new Set([
  'transport-selected-line-casing',
  'transport-selected-line',
  'transport-selected-line-numbers',
  'transport-selected-stop',
  'transport-buses',
  'transport-selected-bus',
  'transport-routes',
  'transport-bus-directions'
]);

export const transportLayerIds = [
  'transport-selected-line-casing',
  'transport-selected-line',
  'transport-stops',
  'transport-stop-names',
  'transport-selected-stop',
  'transport-car-park-markers',
  'transport-car-parks',
  'transport-selected-line-numbers',
  'transport-buses',
  'transport-selected-bus',
  'transport-routes',
  'transport-bus-directions'
];

function registerBusDirectionImage(map) {
  const busDirectionCanvas = document.createElement('canvas');
  busDirectionCanvas.width = 22;
  busDirectionCanvas.height = 18;
  const busDirectionContext = busDirectionCanvas.getContext('2d');
  busDirectionContext.scale(2, 2);
  busDirectionContext.beginPath();
  busDirectionContext.moveTo(5.5, 0.6);
  busDirectionContext.lineTo(10.3, 8.4);
  busDirectionContext.lineTo(0.7, 8.4);
  busDirectionContext.closePath();
  busDirectionContext.fillStyle = '#FFD166';
  busDirectionContext.fill();
  busDirectionContext.lineWidth = 1.2;
  busDirectionContext.strokeStyle = '#17212B';
  busDirectionContext.stroke();
  const busDirectionImage = busDirectionContext.getImageData(0, 0, busDirectionCanvas.width, busDirectionCanvas.height);
  map.addImage('bus-direction', busDirectionImage, {pixelRatio: 2});
}

function registerStretchableBadgeImage(map, imageId, color) {
  const badgeCanvas = document.createElement('canvas');
  badgeCanvas.width = 40;
  badgeCanvas.height = 36;
  const badgeContext = badgeCanvas.getContext('2d');
  badgeContext.beginPath();
  badgeContext.roundRect(1.5, 1.5, 37, 33, 16.5);
  badgeContext.fillStyle = color;
  badgeContext.fill();
  badgeContext.lineWidth = 3;
  badgeContext.strokeStyle = '#ffffff';
  badgeContext.stroke();
  const badgeImage = badgeContext.getImageData(0, 0, badgeCanvas.width, badgeCanvas.height);
  map.addImage(imageId, badgeImage, {
    pixelRatio: 2,
    stretchX: [[19, 21]],
    content: [2, 2, 38, 34]
  });
}

function installCarParkLayer(map) {
  map.addSource('transport-car-parks', {type: 'geojson', data: empty()});
  map.addLayer({
    id: 'transport-car-park-markers',
    type: 'symbol',
    source: 'transport-car-parks',
    layout: {
      visibility: 'none',
      'icon-image': 'place-parking',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true
    }
  });
  map.addLayer({
    id: 'transport-car-parks',
    type: 'symbol',
    source: 'transport-car-parks',
    layout: {
      visibility: 'none',
      'icon-image': ['case', ['get', 'isFull'], 'car-park-full', 'car-park-spots'],
      'icon-text-fit': 'both',
      'icon-text-fit-padding': [1, 4, 1, 4],
      'icon-allow-overlap': true,
      'text-field': ['get', 'label'],
      'text-font': ['Open Sans Semibold'],
      'text-size': 11,
      'text-offset': [1, -1],
      'text-allow-overlap': true
    },
    paint: {'text-color': '#ffffff'}
  });
}

function installStopLayers(map) {
  map.addSource('transport-stops', {type: 'geojson', data: empty()});
  map.addLayer({
    id: 'transport-stops',
    type: 'circle',
    source: 'transport-stops',
    minzoom: 13,
    layout: {visibility: 'none'},
    paint: {
      'circle-color': '#ffffff',
      'circle-radius': stopRadiusPixels,
      'circle-stroke-color': '#195c9e',
      'circle-stroke-width': stopStrokeWidthPixels
    }
  });
  map.addLayer({
    id: 'transport-stop-names',
    type: 'symbol',
    source: 'transport-stops',
    minzoom: 16,
    layout: {
      visibility: 'none',
      'text-field': ['get', 'name'],
      'text-font': ['Open Sans Semibold'],
      'text-size': 11,
      'text-anchor': 'top',
      'text-offset': [0, 0.8],
      'text-max-width': 14
    },
    paint: {'text-color': '#195c9e', 'text-halo-color': '#ffffff', 'text-halo-width': 2}
  });
  map.addLayer({
    id: 'transport-selected-stop',
    type: 'circle',
    source: 'transport-stops',
    minzoom: 13,
    layout: {visibility: 'none'},
    filter: ['==', ['get', 'entityId'], ''],
    paint: {
      'circle-radius': selectedBusRingRadiusPixels,
      'circle-color': selectedBusRingColour,
      'circle-opacity': 0.18,
      'circle-stroke-color': selectedBusRingColour,
      'circle-stroke-width': selectedBusRingStrokeWidthPixels
    }
  });
}

function installSelectedLineLayers(map) {
  map.addSource('transport-selected-line', {type: 'geojson', data: empty()});
  map.addSource('transport-selected-line-numbers', {type: 'geojson', data: empty()});
  map.addLayer({
    id: 'transport-selected-line-casing',
    type: 'line',
    source: 'transport-selected-line',
    layout: {'line-cap': 'round', 'line-join': 'round'},
    paint: {
      'line-color': '#ffffff',
      'line-width': selectedRouteCasingWidthPixels,
      'line-offset': selectedRouteStrandOffsetPixels
    }
  }, 'transport-stops');
  map.addLayer({
    id: 'transport-selected-line',
    type: 'line',
    source: 'transport-selected-line',
    layout: {'line-cap': 'round', 'line-join': 'round'},
    paint: {
      'line-color': ['get', 'colour'],
      'line-width': selectedRouteLineWidthPixels,
      'line-offset': selectedRouteStrandOffsetPixels
    }
  }, 'transport-stops');
}

function lineNumberTextFieldExpression() {
  const firstZoomBand = lineNumberZoomBands[0];
  const expression = [
    'step',
    ['zoom'],
    ['case', ['==', ['get', 'zoomBand'], firstZoomBand], ['get', 'number'], '']
  ];
  for (const zoomBand of lineNumberZoomBands.slice(1)) {
    const output = ['case', ['==', ['get', 'zoomBand'], zoomBand], ['get', 'number'], ''];
    expression.push(zoomBand, output);
  }
  return expression;
}

function installSelectedLineNumberLayer(map) {
  map.addLayer({
    id: 'transport-selected-line-numbers',
    type: 'symbol',
    source: 'transport-selected-line-numbers',
    layout: {
      'text-field': lineNumberTextFieldExpression(),
      'text-font': ['Open Sans Semibold'],
      'text-size': 14,
      'symbol-sort-key': ['get', 'lineNumberOrder'],
      'text-allow-overlap': false,
      'text-rotation-alignment': 'map',
      'text-rotate': ['get', 'textRotationDegrees']
    },
    paint: {
      'text-color': ['get', 'colour'],
      'text-halo-color': '#ffffff',
      'text-halo-width': 2.5
    }
  }, 'transport-buses');
}

function installBusLayers(map) {
  installCarParkLayer(map);
  map.addSource('transport', {type: 'geojson', data: empty()});
  map.addLayer({
    id: 'transport-buses',
    type: 'circle',
    source: 'transport',
    layout: {visibility: 'none'},
    paint: {
      'circle-radius': 13,
      'circle-color': defaultBusColour,
      'circle-stroke-width': 2,
      'circle-stroke-color': '#ffffff'
    }
  });
  map.addLayer({
    id: 'transport-selected-bus',
    type: 'circle',
    source: 'transport',
    filter: ['==', ['get', 'id'], ''],
    paint: {
      'circle-radius': selectedBusRingRadiusPixels,
      'circle-color': selectedBusRingColour,
      'circle-opacity': 0.18,
      'circle-stroke-color': selectedBusRingColour,
      'circle-stroke-width': selectedBusRingStrokeWidthPixels
    }
  });
  map.addLayer({
    id: 'transport-routes',
    type: 'symbol',
    source: 'transport',
    layout: {
      visibility: 'none',
      'text-field': ['get', 'line'],
      'text-font': ['Open Sans Semibold'],
      'text-size': ['case', ['>=', ['length', ['get', 'line']], 3], 8, 11],
      'text-allow-overlap': true,
      'text-ignore-placement': true
    },
    paint: {'text-color': '#ffffff'}
  });
  map.addLayer({
    id: 'transport-bus-directions',
    type: 'symbol',
    source: 'transport',
    filter: ['has', 'bearing'],
    layout: {
      visibility: 'none',
      'icon-image': 'bus-direction',
      'icon-rotate': ['get', 'bearing'],
      'icon-rotation-alignment': 'map',
      'icon-offset': [0, -17],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true
    }
  });
}

// Compare counts by key and value so a Map with a different insertion order still matches.
function sameCountsById(previousCounts, currentCounts) {
  if (previousCounts === null || previousCounts.size !== currentCounts.size) return false;
  for (const [id, count] of currentCounts) {
    if (previousCounts.get(id) !== count) return false;
  }
  return true;
}

function selectedLineNumberFeaturesForLines(lines, lineNumberRouteCoordinatesByLine, anchorCoordinate) {
  const firstLineRoutePaths = lineNumberRouteCoordinatesByLine.find(routePaths => routePaths.length > 0);
  const firstRoutePath = firstLineRoutePaths?.[0];
  const firstRouteCoordinate = firstRoutePath?.[0];
  const lineNumberLatitude = anchorCoordinate?.[1] ?? firstRouteCoordinate?.[1] ?? 0;
  const measuredRoutePathsByLine = measureRoutePathsByLine(lineNumberRouteCoordinatesByLine);
  const selectedLineNumberFeatures = [];
  for (const zoomBand of lineNumberZoomBands) {
    const spacingMetres = lineNumberSpacingMetresAtZoomBand(lineNumberLatitude, zoomBand, lines.length);
    const minimumLineNumberSeparationMetres = minimumLineNumberSeparationMetresAtZoomBand(
      lineNumberLatitude,
      zoomBand
    );
    const lineNumberAnchors = lineNumberAnchorsForLines(
      measuredRoutePathsByLine,
      spacingMetres,
      minimumLineNumberSeparationMetres,
      anchorCoordinate
    );
    for (const {lineIndex, ringIndex, coordinates, textRotationDegrees} of lineNumberAnchors) {
      selectedLineNumberFeatures.push({
        type: 'Feature',
        properties: {
          number: lines[lineIndex].number,
          colour: lines[lineIndex].route?.colour ?? defaultBusColour,
          textRotationDegrees,
          lineNumberOrder: ringIndex * lines.length + lineIndex,
          zoomBand
        },
        geometry: {type: 'Point', coordinates}
      });
    }
  }
  return selectedLineNumberFeatures;
}

export function installTransport(map) {
  registerBusDirectionImage(map);
  registerStretchableBadgeImage(map, 'car-park-spots', '#2E7D32');
  registerStretchableBadgeImage(map, 'car-park-full', '#C62828');
  installStopLayers(map);
  installSelectedLineLayers(map);
  installBusLayers(map);
  installSelectedLineNumberLayer(map);
}

// Move every transport layer above places, preserving the feature interaction order.
export function moveTransportLayersToTop(map) {
  for (const layerId of transportLayerIds) map.moveLayer(layerId);
}

// Owns live bus updates while the optional transport layer is enabled and the page is active.
export class LiveTransport {
  constructor(
    map,
    {
      streamFactory = options => new LiveStream(options),
      requestLiveStreamURL = null,
      schedule = (...argumentsList) => setInterval(...argumentsList),
      cancel = timer => clearInterval(timer),
      now = Date.now,
      isPageActive = () => true
    } = {}
  ) {
    Object.assign(this, {map, streamFactory, requestLiveStreamURL, schedule, cancel, now, isPageActive});
    this.source = map.getSource('transport');
    this.carParkSource = map.getSource('transport-car-parks');
    this.selectedLineSource = map.getSource('transport-selected-line');
    this.selectedLineNumberSource = map.getSource('transport-selected-line-numbers');
    this.carParks = [];
    this.lastCarParkNumbers = null;
    this.carParkNumberWatchers = new Set();
    this.currentVehicleCountsByLine = new Map();
    this.currentVehicleIds = new Set();
    this.lastVehicleCountsByLine = null;
    this.vehicleWatchers = new Set();
    this.offModeLineNumbers = null;
    this.isEnabled = false;
    this.isPaused = false;
    this.generation = 0;
    this.latestState = null;
    this.stream = null;
    this.timer = null;
  }

  // Set the catalog car parks whose live counts should be displayed.
  setCarParks(carParks) {
    this.carParks = carParks;
  }

  // Select a live vehicle through the same multi-line paint path used by stop selections.
  selectVehicle({vehicleId, liveLine, route, anchorCoordinate}) {
    this.selectLines({lines: [{number: liveLine, route}], vehicleId, anchorCoordinate});
  }

  // Emphasize selected lines and stops while keeping every transport feature tappable.
  selectLines({lines, vehicleId, stopEntityId, anchorCoordinate}) {
    const selectedLineFeatures = [];
    const selectedLineColourStops = [];
    const lineNumberRouteCoordinates = [];
    const lineCount = lines.length;
    const strandStepPixels = Math.min(
      maximumStrandStepPixels,
      maximumBundleWidthPixels / lineCount
    );
    const selectedStopIds = new Set(stopEntityId ? [stopEntityId] : []);
    for (const [lineIndex, {number, route}] of lines.entries()) {
      const strandOffsetPixels = (lineIndex - (lineCount - 1) / 2) * strandStepPixels;
      const colour = route?.colour ?? defaultBusColour;
      const routeFeatures = route?.features ?? [];
      selectedLineColourStops.push(number, colour);
      const mergedPaths = mergeVariantPaths(routeFeatures.map(feature => feature.geometry.coordinates));
      lineNumberRouteCoordinates.push(mergedPaths);
      for (const coordinates of mergedPaths) {
        for (const eastwardCoordinates of eastwardLineRuns(coordinates)) {
          selectedLineFeatures.push({
            ...routeFeatures[0],
            properties: {...routeFeatures[0].properties, number, strandOffsetPixels},
            geometry: {...routeFeatures[0].geometry, coordinates: eastwardCoordinates}
          });
        }
      }
      for (const routeStopId of route?.stopIds ?? []) selectedStopIds.add(routeStopId);
    }

    const selectedLineNumberFeatures = selectedLineNumberFeaturesForLines(
      lines,
      lineNumberRouteCoordinates,
      anchorCoordinate
    );

    this.selectedLineSource.setData({type: 'FeatureCollection', features: selectedLineFeatures});
    this.selectedLineNumberSource.setData({type: 'FeatureCollection', features: selectedLineNumberFeatures});
    this.map.setFilter('transport-selected-bus', ['==', ['get', 'id'], vehicleId ?? '']);
    this.map.setFilter('transport-selected-stop', ['==', ['get', 'entityId'], stopEntityId ?? '']);

    const selectedLineNumbers = lines.map(({number}) => number);
    // Keep an off-mode preview selection through an enabled toggle and its line-chip updates.
    if (!this.isEnabled || this.offModeLineNumbers !== null) {
      this.offModeLineNumbers = new Set(selectedLineNumbers);
    }
    const isVehicleOnSelectedLine = ['in', ['get', 'line'], ['literal', selectedLineNumbers]];
    const vehicleOpacity = ['case', isVehicleOnSelectedLine, 1, dimmedTransportOpacity];
    const vehicleColour = selectedLineColourStops.length > 0
      ? ['match', ['get', 'line'], ...selectedLineColourStops, defaultBusColour]
      : defaultBusColour;
    const selectedStopEntityIds = [...selectedStopIds];
    const isStopOnSelectedRoute = [
      'in', ['get', 'entityId'], ['literal', selectedStopEntityIds]
    ];
    const stopOpacity = ['case', isStopOnSelectedRoute, 1, dimmedTransportOpacity];
    const isPickedStop = ['==', ['get', 'entityId'], stopEntityId ?? ''];
    const routeStopRadius = ['case', isStopOnSelectedRoute, selectedStopRadiusPixels, stopRadiusPixels];
    const stopRadius = ['case', isPickedStop, pickedStopRadiusPixels, routeStopRadius];
    const routeStopStrokeWidth = ['case', isStopOnSelectedRoute, selectedStopStrokeWidthPixels, stopStrokeWidthPixels];
    const stopStrokeWidth = ['case', isPickedStop, pickedStopStrokeWidthPixels, routeStopStrokeWidth];
    const stopStrokeColour = ['case', isPickedStop, pickedStopColour, '#195c9e'];

    this.map.setPaintProperty('transport-buses', 'circle-color', vehicleColour);
    this.map.setPaintProperty('transport-buses', 'circle-opacity', vehicleOpacity);
    this.map.setPaintProperty('transport-buses', 'circle-stroke-opacity', vehicleOpacity);
    this.map.setPaintProperty('transport-routes', 'text-opacity', vehicleOpacity);
    this.map.setPaintProperty('transport-bus-directions', 'icon-opacity', vehicleOpacity);
    this.map.setPaintProperty('transport-car-parks', 'icon-opacity', dimmedTransportOpacity);
    this.map.setPaintProperty('transport-car-parks', 'text-opacity', dimmedTransportOpacity);
    this.map.setPaintProperty('transport-stops', 'circle-opacity', stopOpacity);
    this.map.setPaintProperty('transport-stops', 'circle-stroke-opacity', stopOpacity);
    this.map.setPaintProperty('transport-stops', 'circle-radius', stopRadius);
    this.map.setPaintProperty('transport-stops', 'circle-stroke-color', stopStrokeColour);
    this.map.setPaintProperty('transport-stops', 'circle-stroke-width', stopStrokeWidth);
    this.map.setPaintProperty('transport-stop-names', 'text-opacity', stopOpacity);
    this.setLayerVisibility(this.isEnabled);
  }

  // Remove the selected route and restore the normal strength and appearance of transport layers.
  clearSelection() {
    this.selectedLineSource.setData(empty());
    this.selectedLineNumberSource.setData(empty());
    this.map.setFilter('transport-selected-bus', ['==', ['get', 'id'], '']);
    this.map.setFilter('transport-selected-stop', ['==', ['get', 'entityId'], '']);
    this.map.setPaintProperty('transport-buses', 'circle-color', defaultBusColour);
    this.map.setPaintProperty('transport-buses', 'circle-opacity', 1);
    this.map.setPaintProperty('transport-buses', 'circle-stroke-opacity', 1);
    this.map.setPaintProperty('transport-routes', 'text-opacity', 1);
    this.map.setPaintProperty('transport-bus-directions', 'icon-opacity', 1);
    this.map.setPaintProperty('transport-car-parks', 'icon-opacity', 1);
    this.map.setPaintProperty('transport-car-parks', 'text-opacity', 1);
    this.map.setPaintProperty('transport-stops', 'circle-opacity', 1);
    this.map.setPaintProperty('transport-stops', 'circle-stroke-opacity', 1);
    this.map.setPaintProperty('transport-stops', 'circle-radius', stopRadiusPixels);
    this.map.setPaintProperty('transport-stops', 'circle-stroke-color', '#195c9e');
    this.map.setPaintProperty('transport-stops', 'circle-stroke-width', stopStrokeWidthPixels);
    this.map.setPaintProperty('transport-stop-names', 'text-opacity', 1);
    this.offModeLineNumbers = null;
    if (!this.isEnabled) this.source.setData(empty());
    this.setLayerVisibility(this.isEnabled);
  }

  // Enable/disable the transport layers and their live bus updates.
  setEnabled(isEnabled) {
    this.isEnabled = isEnabled;
    this.setLayerVisibility(isEnabled);
    this.syncStream();
  }

  // Keep the live stream available to open car-park cards without enabling map layers.
  watchCarParkNumbers(onNumbers) {
    const watcher = {onNumbers, lastCarParkNumbers: null};
    this.carParkNumberWatchers.add(watcher);
    this.syncStream();
    return () => {
      this.carParkNumberWatchers.delete(watcher);
      this.syncStream();
    };
  }

  // Watch live counts and, optionally, the presence of one picked vehicle.
  watchVehicleChanges({vehicleId, onChange}) {
    const watcher = {
      vehicleId,
      onChange,
      lastHasVehicle: vehicleId === undefined ? undefined : this.hasVehicle(vehicleId)
    };
    this.vehicleWatchers.add(watcher);
    this.syncStream();
    return () => {
      this.vehicleWatchers.delete(watcher);
      this.syncStream();
    };
  }

  // Return live bus counts by line from the latest view tick.
  vehicleCountsByLine() {
    return new Map(this.currentVehicleCountsByLine);
  }

  // Return whether the latest view tick still contains a live vehicle.
  hasVehicle(vehicleId) {
    return this.currentVehicleIds.has(vehicleId);
  }

  // Return whether the current selection has an off-mode line preview.
  get hasOffModeLineSelection() {
    return this.offModeLineNumbers !== null;
  }

  // Stop live updates while leaving enabled layer visibility unchanged.
  pause() {
    if (this.isPaused) return;
    this.isPaused = true;
    const emptyCarParkNumbers = new Map();
    for (const watcher of this.carParkNumberWatchers) {
      if (sameCountsById(watcher.lastCarParkNumbers, emptyCarParkNumbers)) continue;
      watcher.lastCarParkNumbers = new Map(emptyCarParkNumbers);
      watcher.onNumbers(emptyCarParkNumbers);
    }
    this.syncStream();
  }

  // Resume live updates when Transport or an open transport card needs them.
  resume() {
    this.isPaused = false;
    this.syncStream();
  }

  // A stream is needed only while visible, online, and used by a layer or card.
  syncStream() {
    const hasConsumer = this.isEnabled || this.carParkNumberWatchers.size > 0 || this.vehicleWatchers.size > 0;
    if (!this.isPaused && this.isPageActive() && hasConsumer) {
      this.start();
      return;
    }
    this.stop();
  }

  // Start one stream and one fixed-rate map update timer.
  start() {
    if (this.stream || !this.requestLiveStreamURL) return;
    this.latestState = null;
    const generation = ++this.generation;
    this.stream = this.streamFactory({
      requestLiveStreamURL: this.requestLiveStreamURL,
      onState: state => {
        if (generation === this.generation) this.latestState = state;
      }
    });
    this.stream.start();
    this.timer = this.schedule(() => this.update(), liveViewIntervalMilliseconds);
  }

  // Stop the stream and timer and clear every live transport feature.
  stop() {
    this.generation++;
    if (this.timer !== null) {
      this.cancel(this.timer);
      this.timer = null;
    }
    this.stream?.stop();
    this.stream = null;
    this.latestState = null;
    this.lastCarParkNumbers = null;
    this.#publishVehicleState([]);
    this.source.setData(empty());
    this.carParkSource.setData(empty());
  }

  // Render the state at device time so expiry occurs between stream messages.
  update() {
    const hasWatcher = this.carParkNumberWatchers.size > 0;
    const hasVehicleWatcher = this.vehicleWatchers.size > 0;
    if (this.isPaused || !this.isPageActive() || (!this.isEnabled && !hasWatcher && !hasVehicleWatcher)) return;
    const now = this.now();
    const carParkNumbersAtNow = carParkNumbers(this.latestState, now);
    if (this.isEnabled && !sameCountsById(this.lastCarParkNumbers, carParkNumbersAtNow)) {
      this.lastCarParkNumbers = new Map(carParkNumbersAtNow);
      const carParkFeatures = carParkBadgeFeatures(this.carParks, carParkNumbersAtNow);
      const carParkFeatureCollection = {type: 'FeatureCollection', features: carParkFeatures};
      this.carParkSource.setData(carParkFeatureCollection);
    }
    for (const watcher of this.carParkNumberWatchers) {
      if (sameCountsById(watcher.lastCarParkNumbers, carParkNumbersAtNow)) continue;
      watcher.lastCarParkNumbers = new Map(carParkNumbersAtNow);
      watcher.onNumbers(carParkNumbersAtNow);
    }
    if (!this.isEnabled && !hasVehicleWatcher) return;

    const vehicleFeaturesAtNow = vehicleFeatures(this.latestState, now);
    this.#publishVehicleState(vehicleFeaturesAtNow);
    if (!this.isEnabled && !this.hasOffModeLineSelection) return;
    const visibleVehicleFeatures = this.isEnabled
      ? vehicleFeaturesAtNow
      : vehicleFeaturesAtNow.filter(({properties}) => this.offModeLineNumbers.has(properties.line));
    const vehicleFeatureCollection = {type: 'FeatureCollection', features: visibleVehicleFeatures};
    this.source.setData(vehicleFeatureCollection);
  }

  // Cache tick vehicles and notify only when counts or a watched vehicle's presence changes.
  #publishVehicleState(vehicleFeaturesAtNow) {
    const vehicleCountsByLine = new Map();
    const vehicleIds = new Set();
    for (const vehicleFeature of vehicleFeaturesAtNow) {
      const {id, line} = vehicleFeature.properties;
      vehicleIds.add(id);
      vehicleCountsByLine.set(line, (vehicleCountsByLine.get(line) ?? 0) + 1);
    }

    const countsChanged = !sameCountsById(this.lastVehicleCountsByLine, vehicleCountsByLine);
    this.currentVehicleCountsByLine = vehicleCountsByLine;
    this.currentVehicleIds = vehicleIds;
    this.lastVehicleCountsByLine = new Map(vehicleCountsByLine);
    for (const watcher of this.vehicleWatchers) {
      const hasVehicle = watcher.vehicleId === undefined ? undefined : vehicleIds.has(watcher.vehicleId);
      const presenceChanged = watcher.lastHasVehicle !== hasVehicle;
      if (!countsChanged && !presenceChanged) continue;

      watcher.lastHasVehicle = hasVehicle;
      watcher.onChange({vehicleCountsByLine: new Map(vehicleCountsByLine), hasVehicle});
    }
  }

  // Show the normal Transport layers or the selected line's off-mode preview.
  setLayerVisibility(isVisible) {
    const shouldShowSelectedLinePreview = !isVisible && !this.isEnabled && this.hasOffModeLineSelection;
    for (const layerId of transportLayerIds) {
      const shouldBeVisible = isVisible ||
        (shouldShowSelectedLinePreview && selectedLinePreviewLayerIds.has(layerId));
      const visibility = shouldBeVisible ? 'visible' : 'none';
      this.map.setLayoutProperty(layerId, 'visibility', visibility);
    }
  }
}
