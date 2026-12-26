import {createElement, elementById, isReducedMotionPreferred} from './shared/dom.js';
import {renderPlaceResults, renderStopLineSelection} from './selection/place-details.js';
import {PlaceSelection} from './selection/place-selection.js';
import {createStopLineSelection} from './selection/stop-line-selection.js';
import {SearchHighlights, searchResultMarkerData} from './search/search-highlights.js';
import {hasActiveSearchFilter} from './search/search-state.js';
import {
  highlightResults,
  rankedResults,
  streetEntityIdsOf,
  searchCandidatesFor,
  visibleStreetSegmentsFor
} from './search/search.js';
import {createBridgeTitlesByEntityId, selectTappedFeature} from './selection/map-selection.js';
import {OfflineControls, renderConnectionBadge} from './offline/offline-controls.js';
import {
  categories,
  matchesPlaceSearch,
  placesExcludingCategory,
  placesForMapLayer,
  featureCollection
} from './shared/core.js';
import {indexStopsByEntityId} from './shared/transit-data.js';
import {
  registerArchiveProtocol,
  setSatelliteVisible,
  parseVisibilityConfig,
  markerKeys,
  buildPlaceMarkers,
  placeCategory,
  installPlaces,
  installEntityHighlight,
  selectableLayerIds,
} from '@ivanov-gv/map-core';
import {ArchiveSource} from './offline/offline.js';
import {installTransport, LiveTransport, moveTransportLayersToTop} from './transport/transport.js';
import {createTransportSelection} from './transport/transport-selection.js';
import {busCard, lineRoute, linesAtStop, podgoricaLineByNumber, stopCard, stopSource} from './transport/transit-lines.js';
import {endpointFeatures, installRoutePoints} from './selection/route-points.js';
import {RoutePlanner} from './routing/route-planner.js';
import {RouteEndpoints} from './routing/route-endpoints.js';
import {Navigation} from './navigation/navigation.js';
import {registerAppUpdates} from './offline/app-updates.js';
import {resolveDataMode, resolveLiveStreamURL, dataEndpoints, basemapURL} from './transport/data-mode.js';
import {
  loadCatalog,
  loadLocateView,
  mapAssets,
  stopsView,
  transitView,
  visibilityConfig,
  visibilityPolicy
} from './data-client/map-data.js';
import {installPositionLayers} from './location/position.js';
import {LocationControls} from './location/location-controls.js';
import {framePadding, isInFocusZone} from './interface/geometry.js';
import {MapInterface} from './interface/interface.js';
import {deviceClass, FLIP_MEDIA_QUERY, MOBILE_MEDIA_QUERY} from './shared/device-class.js';
import {renderMapAttribution} from './map/attribution.js';
import {
  createPublicMap,
  installOsmCredit,
  installPositionBadge,
  installPublicMapDebug,
  registerMapLoaded,
  warnAboutSlowStartup
} from './map/map-lifecycle.js';
import {registerPublicMapEvents} from './map/map-events.js';
import {installOrientationControl} from './map/orientation-control.js';

// Re-renders the footer when sources or the viewport change; the renderer shortens the version when needed.
function renderCurrentAttribution() {
  if (!mapState.map) return;
  renderMapAttribution(mapState.map, startupState.build);
}

// Renders the current device class as a data attribute on <body>.
function renderDeviceClass() {
  document.body.dataset.device = deviceClass(matchMedia);
  renderCurrentAttribution();
}

// Sets data-device on <body> so CSS and scripts can target Flip, Mobile, or Desktop.
function trackDeviceClass() {
  renderDeviceClass();
  const flipQuery = matchMedia(FLIP_MEDIA_QUERY);
  const mobileQuery = matchMedia(MOBILE_MEDIA_QUERY);
  flipQuery.addEventListener('change', renderDeviceClass);
  mobileQuery.addEventListener('change', renderDeviceClass);
}

// Re-measures the footer when its own width changes, after layout has settled.
function trackFooterFit() {
  const container = document.getElementById('map-attribution');
  if (!container) return;
  if (typeof ResizeObserver === 'undefined') {
    window.addEventListener('resize', renderCurrentAttribution);
    return;
  }
  new ResizeObserver(renderCurrentAttribution).observe(container);
}

// One map and the controllers installed on it.
const mapState = {
  map: null,
  isMapReady: false,
  hasExploredMap: false,
  shouldIgnoreNextMove: false,
  isSatelliteVisible: false,
  interface: null,
  searchHighlights: null,
  routePlanner: null,
  orientationControl: null,
  liveTransport: null,
  errorTimer: null
};

// Transport's enabled state lives on its controller; every consumer reads this one fact.
function isTransportEnabled() {
  return Boolean(mapState.liveTransport?.isEnabled);
}

// Loaded directory data and the active search, independent of the current selection.
const directoryState = {
  allPlaces: [],
  streets: [],
  addressedEntities: [],
  filteredPlaces: [],
  placesByEntityId: new Map(),
  activeCategory: null,
  displayedMarkerKey: null,
  visibleRoadSegments: [],
  visibleStreetEntityIds: new Set(),
  searchCandidates: [],
  results: [],
  loadingError: null,
  sourceDate: null,
  visibilityConfig: null,
  markerKeysByEntityId: new Map(),
  canonicalCatalog: null,
  bridgeTitlesByEntityId: new Map(),
  canonicalPlaces: null,
  entityHighlight: null,
  placeHitLayers: ['search-place', 'search-result-places'],
  searchTimer: null,
  distanceRefreshTimer: null,
  lastDistanceRefreshAt: 0,
  hasPendingDistanceRerank: false
};

// Host and offline adapters are created during startup and shared with their UI controller.
const startupState = {
  archive: null,
  dataMode: null,
  liveStreamURL: null,
  dataSources: null,
  serviceWorkerRegistration: null,
  offlineControls: null,
  build: null
};

const prefersReducedMotion = isReducedMotionPreferred();
const distanceRefreshDelayMilliseconds = 200;
// Half of an endpoint marker, so a framed route never puts one under a panel.
const routeMarkerPixels = 18;
const transportCardKinds = new Set(['Bus stop', 'Bus']);
const canonicalSelectableLayers = () => selectableLayerIds(mapState.canonicalPlaces?.layerIds ?? []);
const stopLineSelection = createStopLineSelection();
let transitViewPromise = null;
let busStopsViewPromise = null;
const transportSelection = createTransportSelection({loadStopView: loadBusStops, showStop});
let stopWatchingTransportCard = null;

function clearTransportSelection() {
  transportSelection.nextGeneration();
  stopWatchingTransportCard?.();
  stopWatchingTransportCard = null;
  stopLineSelection.reset();
  mapState.liveTransport?.clearSelection();
}

function watchTransportCard(vehicleId, onChange) {
  stopWatchingTransportCard = mapState.liveTransport.watchVehicleChanges({vehicleId, onChange});
}

function vehicleHeadingText(card, isVehiclePresent) {
  if (!isVehiclePresent) return 'This bus is no longer reported';
  if (!card.vehicleHeading) return '';
  return `Heading ${card.vehicleHeading}`;
}

const placeSelection = new PlaceSelection({
  map: () => mapState.map,
  interface: () => mapState.interface,
  directory: () => directoryState,
  entityHighlight: () => directoryState.entityHighlight,
  canonicalEntity: entityId => mapState.canonicalPlaces?.resolver.resolve(entityId),
  showBusStop: (entityId, options) =>
    showBusStop(entityId, options).catch(reportTransportSelectionError),
  watchCarParkNumbers: onNumbers => mapState.liveTransport.watchCarParkNumbers(onNumbers),
  clearTransportSelection,
  isMapReady: () => mapState.isMapReady,
  isTransportEnabled,
  onExploreMap: () => {
    mapState.hasExploredMap = true;
  },
  onSelectionChanged: syncPanels,
  onResultsChanged: renderSearchResults,
  prefersReducedMotion
});

function loadTransitView() {
  if (!transitViewPromise) {
    transitViewPromise = transitView()
      .then(({routes, stops}) => ({
        routes,
        linesByNumber: podgoricaLineByNumber(routes),
        stopsByEntityId: indexStopsByEntityId(stops)
      }))
      .catch(error => {
        transitViewPromise = null;
        throw error;
      });
  }
  return transitViewPromise;
}

function loadBusStops() {
  if (!busStopsViewPromise) {
    busStopsViewPromise = stopsView().catch(error => {
      busStopsViewPromise = null;
      throw error;
    });
  }
  return busStopsViewPromise;
}

function reportTransportSelectionError(error) {
  console.error(error);
  notify(error.message);
}

// Returns transit data only for the current selection and suppresses failures from obsolete requests.
async function loadTransitViewForSelection(selectionGeneration) {
  try {
    const transitViewData = await loadTransitView();
    if (!transportSelection.isCurrentGeneration(selectionGeneration)) return null;
    return transitViewData;
  } catch (error) {
    if (!transportSelection.isCurrentGeneration(selectionGeneration)) return null;
    throw error;
  }
}

// Returns the directions and vehicle-heading sections for a bus card.
function vehicleCardSections(card, isVehiclePresent) {
  const directionsRows = card.routeKnown
    ? card.directions.map(direction => ({
        label: '',
        value: `${direction.headsign} · ${direction.stopCount} stops`
      }))
    : [{label: '', value: 'Route not known'}];

  return [
    {id: 'directions', heading: 'Directions', rows: directionsRows},
    {
      id: 'vehicle-heading',
      heading: 'This bus',
      hidden: isVehiclePresent && !card.vehicleHeading,
      rows: [{label: '', value: vehicleHeadingText(card, isVehiclePresent)}]
    }
  ];
}

// Refreshes the open bus card and route emphasis when the live stream changes.
function watchVehicleCard({
  liveTransport,
  vehicleId,
  lineNumber,
  line,
  route,
  sourceDate,
  bearing,
  selectedLines,
  coordinates,
  card,
  isVehiclePresent
}) {
  watchTransportCard(vehicleId, ({vehicleCountsByLine, hasVehicle}) => {
    const updatedCard = busCard({
      liveLine: lineNumber,
      line,
      route,
      busCount: vehicleCountsByLine.get(lineNumber) ?? 0,
      bearing,
      sourceDate
    });
    elementById('place-subtitle').textContent = updatedCard.summary;

    const headingSection = elementById('place-details').querySelector('.details-section--vehicle-heading');
    headingSection.hidden = hasVehicle && !card.vehicleHeading;
    headingSection.querySelector('.detail-value').textContent = vehicleHeadingText(card, hasVehicle);
    if (hasVehicle === isVehiclePresent) return;

    isVehiclePresent = hasVehicle;
    liveTransport.selectLines({
      lines: selectedLines,
      vehicleId: hasVehicle ? vehicleId : undefined,
      anchorCoordinate: coordinates
    });
  });
}

async function showVehicle(feature) {
  const lineNumber = feature.properties.line;
  const coordinates = feature.geometry.coordinates;
  const vehicleId = feature.properties.id;
  placeSelection.close(false);
  const selectionGeneration = transportSelection.nextGeneration();
  const transitViewData = await loadTransitViewForSelection(selectionGeneration);
  if (!transitViewData) return;

  const {routes, linesByNumber, stopsByEntityId} = transitViewData;
  const line = linesByNumber.get(lineNumber) ?? null;
  const route = line ? lineRoute(line, routes, stopsByEntityId) : null;
  const liveTransport = mapState.liveTransport;
  const busCountsByLine = liveTransport.vehicleCountsByLine();
  const busCount = busCountsByLine.get(lineNumber) ?? 0;
  const isVehiclePresent = liveTransport.hasVehicle(vehicleId);
  const sourceDate = routes.retrievedAt.slice(0, 10);
  const card = busCard({
    liveLine: lineNumber,
    line,
    route,
    busCount,
    bearing: feature.properties.bearing,
    sourceDate
  });
  placeSelection.showPoint({
    id: vehicleId,
    name: card.title,
    kind: 'Bus',
    coordinates: [...coordinates],
    card: {...card, subtitle: card.summary, sections: vehicleCardSections(card, isVehiclePresent)},
    hasRouteActions: false
  });
  const selectedLines = [{number: lineNumber, route}];
  liveTransport.selectLines({
    lines: selectedLines,
    vehicleId: isVehiclePresent ? vehicleId : undefined,
    anchorCoordinate: coordinates
  });
  watchVehicleCard({
    liveTransport,
    vehicleId,
    lineNumber,
    line,
    route,
    sourceDate,
    bearing: feature.properties.bearing,
    selectedLines,
    coordinates,
    card,
    isVehiclePresent
  });
}

async function showStop(feature, {trigger = null, reveal = false} = {}) {
  placeSelection.close(false);
  const selectionGeneration = transportSelection.nextGeneration();
  const transitViewData = await loadTransitViewForSelection(selectionGeneration);
  if (!transitViewData) return;

  const {routes, stopsByEntityId} = transitViewData;
  const sourceDate = routes.retrievedAt.slice(0, 10);
  const stopEntityId = feature.properties.entityId;
  const stopCoordinates = [...feature.geometry.coordinates];
  const linesForStop = linesAtStop(routes, stopEntityId);
  const busCountsByLine = mapState.liveTransport.vehicleCountsByLine();
  const linesForCard = linesForStop.map(line => {
    const route = lineRoute(line, routes, stopsByEntityId);
    return {line, route, busCount: busCountsByLine.get(line.number) ?? 0};
  });
  const card = stopCard({
    stop: feature,
    lines: linesForCard,
    sourceDate
  });
  const lineChips = card.chips.map(lineChip => ({
    ...lineChip,
    onSelect: () => toggleStopLineSelection(lineChip.number, linesForCard, stopEntityId, stopCoordinates)
  }));
  const cardWithLineActions = {...card, chips: lineChips};
  placeSelection.showPoint(
    {
      id: stopEntityId,
      name: card.title,
      kind: 'Bus stop',
      coordinates: stopCoordinates,
      entityId: stopEntityId,
      facts: feature.properties,
      source: stopSource(stopEntityId, sourceDate),
      card: cardWithLineActions
    },
    {trigger, reveal}
  );
  const selectedLines = linesForCard.map(({line, route}) => ({number: line.number, route}));
  mapState.liveTransport.selectLines({lines: selectedLines, stopEntityId, anchorCoordinate: stopCoordinates});
  watchTransportCard(undefined, ({vehicleCountsByLine: currentCountsByLine}) => {
    const updatedLinesForCard = linesForCard.map(({line, route}) => ({
      line,
      route,
      busCount: currentCountsByLine.get(line.number) ?? 0
    }));
    const updatedCard = stopCard({
      stop: feature,
      lines: updatedLinesForCard,
      sourceDate
    });
    const sectionsByLineNumber = new Map(updatedCard.sections.map(section => [section.lineNumber, section]));
    for (const sectionElement of elementById('place-details').querySelectorAll('[data-line-number]')) {
      const section = sectionsByLineNumber.get(sectionElement.dataset.lineNumber);
      const countValue = sectionElement.querySelector('.detail-value');
      if (!section || !countValue) continue;
      countValue.textContent = section.rows[0].value;
    }
  });
}

function showBusStop(entityId, options) {
  return transportSelection.showBusStop(entityId, options);
}

function toggleStopLineSelection(lineNumber, linesForCard, stopEntityId, anchorCoordinate) {
  const selectedLineNumber = stopLineSelection.toggle(lineNumber);
  const selectedLinesForMap = linesForCard
    .filter(({line}) => selectedLineNumber === null || line.number === selectedLineNumber)
    .map(({line, route}) => ({number: line.number, route}));
  mapState.liveTransport.selectLines({lines: selectedLinesForMap, stopEntityId, anchorCoordinate});
  placeSelection.holdCameraForCardResize();
  renderStopLineSelection(selectedLineNumber);
}

const locationControls = new LocationControls({
  map: () => mapState.map,
  mapSize: () => {
    const {clientWidth, clientHeight} = mapState.map.getContainer();
    return {width: clientWidth, height: clientHeight};
  },
  interface: () => mapState.interface,
  hasExploredMap: () => mapState.hasExploredMap,
  onAutomaticCameraMove: () => {
    mapState.shouldIgnoreNextMove = true;
  },
  closeSelection: () => placeSelection.close(false),
  onDistanceOriginChanged: scheduleDistanceRefresh,
  onPositionChanged: snapshot => {
    routeEndpoints.positionChanged(snapshot);
    navigation.positionChanged(snapshot);
  },
  onFollowingChanged: () => {
    mapState.orientationControl?.render();
    mapState.interface.reconcile();
  },
  notify,
  prefersReducedMotion
});
const routeEndpoints = new RouteEndpoints({
  position: () => locationControls.snapshot,
  requestPosition: () => locationControls.ensurePosition(),
  showMarkers: endpoints => mapState.map.getSource('route-points').setData(endpointFeatures(endpoints)),
  onChange: renderRoutePlan
});
const navigation = new Navigation({
  planner: () => mapState.routePlanner,
  interface: () => mapState.interface,
  locationControls,
  endpoints: routeEndpoints,
  onFinished: () => routeEndpoints.clear()
});
// config.json comes from the host: the Go server answers {"api":"server"}, static hosts serve the
// artifact's {"api":"mock"}. A missing file, an offline start or a server error falls back to the
// bundled data (a server error visibly). Other HTTP errors and invalid content stop startup.
async function loadHostConfig() {
  let response = null;
  let config = null;
  try {
    response = await fetch('config.json', {cache: 'no-store'});
  } catch (error) {
    console.warn('config.json unreachable (offline start); using bundled data', error);
  }
  if (response?.ok) {
    try {
      config = await response.json();
    } catch (error) {
      throw new Error('Invalid config.json: ' + error.message, {cause: error});
    }
  } else if (response && response.status >= 500) {
    notify(
      `Server settings unavailable (HTTP ${response.status}). Showing preview data.`
    );
  } else if (response && response.status !== 404)
    throw new Error('Could not load config.json: HTTP ' + response.status);
  const liveStreamURL = resolveLiveStreamURL(config);
  if (!liveStreamURL) console.warn('Live transport disabled: config.json has no valid backendDomain');
  return {
    dataMode: resolveDataMode(location.search, config),
    liveStreamURL
  };
}

function notify(message) {
  elementById('error-text').textContent = message;
  elementById('error').hidden = false;
}

function syncPanels() {
  updateSearchHighlights();
  // Choosing another place card does not close the card, so only a real close consumes the deferred ranking.
  if (directoryState.hasPendingDistanceRerank && elementById('place-card').hidden) {
    directoryState.hasPendingDistanceRerank = false;
    refreshSearchResults();
  }
}

// The card opens before the planner starts, so a finished route is framed in the map area the card leaves free.
function renderRoutePlan(endpoints, missingEndpointMessage) {
  if (routeEndpoints.isEmpty) mapState.interface.closeRouteCard();
  else mapState.interface.openRouteCard();
  mapState.routePlanner.setEndpoints(endpoints, missingEndpointMessage);
}

function setRouteEndpoint(role) {
  if (!placeSelection.point) return;
  const {name, coordinates} = placeSelection.point;
  // A route to somewhere else has to be planned and started again.
  navigation.stop();
  // The route card lies under search and the dock, so choosing an endpoint leaves them.
  mapState.interface.close();
  mapState.interface.moveSearchBelowRoute();
  routeEndpoints.set(role, {name, coordinates});
  placeSelection.close();
}

// Leaving navigation keeps the plan it started from; leaving the plan clears it.
function dismissRoute() {
  if (navigation.isActive) navigation.stop();
  else routeEndpoints.clear();
}

// The free map area as the padding MapLibre keeps clear around a framed route.
function routeFramePadding() {
  return framePadding(mapState.interface.mapGeometry(), routeMarkerPixels);
}

// The list and both highlight layers share one candidate set; row order and distance text follow the view center or a
// usable fix, while highlights always follow the view.
function searchQuery() {
  return elementById('search').value.trim();
}

function computeSearchCandidates() {
  return searchCandidatesFor({
    places: directoryState.filteredPlaces,
    streets: directoryState.streets,
    addressedEntities: directoryState.addressedEntities,
    query: searchQuery(),
    category: directoryState.activeCategory,
    markerKeys: directoryState.markerKeysByEntityId
  });
}

// Visible road segments drive street highlights, while candidate locations come from the pinned locate view.
function refreshVisibleStreetSegments() {
  const hasExplicitFilter = Boolean(searchQuery()) || directoryState.activeCategory !== null;
  const canQueryStreets = mapState.isMapReady && mapState.map;
  directoryState.visibleRoadSegments = canQueryStreets
    ? visibleStreetSegmentsFor({map: mapState.map, layers: canonicalSelectableLayers(), hasExplicitFilter})
    : [];
  directoryState.visibleStreetEntityIds = streetEntityIdsOf(directoryState.visibleRoadSegments);
  directoryState.searchCandidates = computeSearchCandidates();
}

function rankSearchCandidates() {
  return rankedResults(
    directoryState.searchCandidates,
    mapState.map?.getCenter().toArray(),
    locationControls.distanceOrigin
  );
}

// Rendering preserves focus when a camera move rebuilds rows after the selected card closes.
function renderSearchResults() {
  renderPlaceResults({
    results: directoryState.loadingError ? [] : directoryState.results,
    currentId: placeSelection.currentResultId,
    loadingError: directoryState.loadingError,
    onChoose: placeSelection.showSearchResult
  });
}

// Every in-view match is marked, including those past the 40-row list limit. An active filter supplies a marker for
// every result place; choosing a hidden match reveals it later. Search, selection and view handlers all call this, so
// a card or closed list never decides which marks the map shows.
function updateSearchHighlights() {
  if (!mapState.isMapReady || !mapState.searchHighlights) return;
  const hasQuery = Boolean(searchQuery());
  const hasCategory = directoryState.activeCategory !== null;
  if (!hasActiveSearchFilter({hasQuery, hasCategory})) {
    mapState.searchHighlights.clear();
    return;
  }
  const visible = highlightResults({
    candidates: directoryState.searchCandidates,
    visibleStreetEntityIds: directoryState.visibleStreetEntityIds,
    selectedId: String(placeSelection.currentResultId ?? ''),
    bounds: mapState.map.getBounds(),
    hasQuery,
    hasCategory
  });
  mapState.searchHighlights.update(visible);
}

function refreshSearchResults() {
  directoryState.results = rankSearchCandidates();
  renderSearchResults();
  updateSearchHighlights();
}

function applyDistanceRefresh() {
  directoryState.lastDistanceRefreshAt = Date.now();
  if (placeSelection.hasOpenCard) {
    directoryState.hasPendingDistanceRerank = true;
    return;
  }
  refreshSearchResults();
}

// A new fix arrives independently of camera moves. Refresh at most once per interval with a final trailing run, and
// keep the open card's row order frozen until syncPanels() applies the deferred ranking when that card closes.
function scheduleDistanceRefresh() {
  if (directoryState.distanceRefreshTimer !== null) return;
  const elapsedMilliseconds = Date.now() - directoryState.lastDistanceRefreshAt;
  if (elapsedMilliseconds >= distanceRefreshDelayMilliseconds) {
    applyDistanceRefresh();
    return;
  }
  directoryState.distanceRefreshTimer = setTimeout(() => {
    directoryState.distanceRefreshTimer = null;
    applyDistanceRefresh();
  }, distanceRefreshDelayMilliseconds - elapsedMilliseconds);
}

// A category narrows the map's places; a query only narrows the result rows and rings.
function applyPlaceSearch() {
  const query = searchQuery();
  const hasCategory = directoryState.activeCategory !== null;
  const isTransportOn = isTransportEnabled();
  const categoryPlaces = placesForMapLayer(directoryState.allPlaces, directoryState.activeCategory);
  directoryState.filteredPlaces = categoryPlaces.filter(feature =>
    matchesPlaceSearch(feature, query, directoryState.activeCategory)
  );
  // Transport draws its own stop markers, so place symbols omit bus stops while it is enabled.
  const symbolPlaces = isTransportOn
    ? placesExcludingCategory(categoryPlaces, 'bus_stop')
    : categoryPlaces;
  if (mapState.isMapReady && !directoryState.loadingError) {
    const markerKey = `${directoryState.activeCategory}@${isTransportOn}`;
    if (directoryState.displayedMarkerKey !== markerKey) {
      const markers = buildPlaceMarkers(symbolPlaces, directoryState.markerKeysByEntityId);
      mapState.map.getSource('places').setData(featureCollection(markers));
      directoryState.displayedMarkerKey = markerKey;
    }
    const hasExplicitFilter = Boolean(query) || hasCategory;
    // A category keeps all its places in the all-zoom overlay; the query narrows only rows and rings.
    const overlayPlaces = hasCategory ? symbolPlaces : directoryState.filteredPlaces;
    // Bus stops stay searchable, but Transport owns their only map marker while it is on.
    const resultMarkerPlaces = isTransportOn
      ? placesExcludingCategory(overlayPlaces, 'bus_stop')
      : overlayPlaces;
    mapState.searchHighlights.setResultMarkers(
      hasExplicitFilter
        ? searchResultMarkerData(resultMarkerPlaces, directoryState.markerKeysByEntityId)
        : featureCollection([])
    );
  }
  placeSelection.onFilterChanged();
  refreshVisibleStreetSegments();
  refreshSearchResults();
  placeSelection.updateRequestedPlace();
  // Update desktop search UI after results change.
  mapState.interface.syncDesktopSearchUI();
  mapState.interface.syncClearButton();
}

// D-06: the status always names the location condition; without a fix the default camera is a fallback view.

// Public startup owns location, offline transport and workflow state; map modules own the map lifecycle.
async function start() {
  if (location.protocol === 'file:' || location.protocol === 'content:') {
    notify(
      'Open Kompas through the supplied local server or an HTTPS address. A downloaded HTML file cannot install the offline app.'
    );
    elementById('loading').hidden = true;
    return;
  }
  if (!globalThis.maplibregl || !globalThis.pmtiles) {
    notify('The bundled map libraries did not load. Check the application files.');
    return;
  }
  // Location, places and house numbers start immediately and never block the base map.
  locationControls.start();
  const placesReady = loadDirectoryData();
  await initializeMapTransport();
  registerArchiveProtocol(maplibregl, pmtiles, startupState.archive);
  // This MapLibre bundle has no supported() helper. Map construction reports
  // graphics initialization errors through the existing startup catch handler.
  mapState.map = createPublicMap({
    engine: maplibregl,
    basemapURL: basemapURL(startupState.dataSources, startupState.archive.url, !!startupState.archive.local),
    assetBaseURL: location.href
  });
  installPublicMapDebug({
    debugTarget: window,
    mapState,
    getEndpoints: () => routeEndpoints.endpoints,
    isOffline: () => !!startupState.archive.local,
    getSelectedPlace: () => placeSelection.currentResultId,
    getPlaceCount: () => directoryState.allPlaces.length,
    getSelectableLayers: canonicalSelectableLayers,
    isTransportEnabled,
    getDataMode: () => startupState.dataMode,
    getPosition: () => locationControls.state,
    getFocusZone: () => {
      const area = mapState.interface.mapArea();
      return {area, isInFocusZone: point => isInFocusZone(point, area)};
    }
  });
  installMapControls();
  registerMapLoaded(
    mapState.map,
    () => installApplicationLayers(placesReady),
    renderCurrentAttribution
  );
  registerPublicMapEvents(mapState.map, {
    mapState,
    locationControls,
    getBuild: () => startupState.build,
    onMoveEnd: () => {
      refreshVisibleStreetSegments();
      if (!placeSelection.hasOpenCard) {
        directoryState.results = rankSearchCandidates();
        renderSearchResults();
      }
      updateSearchHighlights();
      placeSelection.flushPendingReveal();
    },
    onIdle: () => {
      refreshVisibleStreetSegments();
      updateSearchHighlights();
    },
    onMapTap: event =>
      selectTappedFeature(mapState.map, event, {
        isMapReady: mapState.isMapReady,
        placesByEntityId: directoryState.placesByEntityId,
        bridgeTitlesByEntityId: directoryState.bridgeTitlesByEntityId,
        canonicalPlaces: () => mapState.canonicalPlaces,
        showPlace: placeSelection.showPlace,
        showPoint: placeSelection.showPoint,
        showVehicle: feature => showVehicle(feature).catch(reportTransportSelectionError),
        showStop: feature => showStop(feature).catch(reportTransportSelectionError),
        onEmptyTap: () => mapState.interface?.handleEmptyMapTap() ?? false
      }),
    notify,
    hideError: () => {
      elementById('error').hidden = true;
    }
  });
  warnAboutSlowStartup({mapState, elementById, notify});
}

// Bottom controls stack upwards, so the orientation button added last sits above Locate.
function installMapControls() {
  installOsmCredit(mapState.map, document);
  installPositionBadge(mapState.map, elementById);
  mapState.orientationControl = installOrientationControl(mapState.map, {
    elementById,
    readState: () => ({
      isNorthUpHeld: locationControls.isNorthUpHeld,
      isTurningWithPerson: locationControls.isTurningWithPerson
    }),
    onPress: () => locationControls.toggleNorthUp()
  });
}

// These independent requests never block streets/buildings and each reports its own failure.
function loadDirectoryData() {
  return Promise.all([
    loadCatalog(),
    loadLocateView(),
    visibilityConfig(),
    visibilityPolicy()
  ])
    .then(([catalog, , config, policy]) => {
      if (!Array.isArray(catalog?.entities)) throw new Error('Map catalog: missing entities');
      directoryState.canonicalCatalog = catalog;
      directoryState.bridgeTitlesByEntityId = createBridgeTitlesByEntityId(catalog.entities);
      directoryState.streets = catalog.entities.filter(entity => {
        const name = entity.facts?.name;
        return entity.kind === 'street' && typeof name === 'string' && name.trim();
      });
      directoryState.addressedEntities = catalog.entities.filter(entity =>
        ((entity.kind === 'building' || entity.kind === 'address') && entity.facts?.['addr:housenumber']) ||
        (entity.kind === 'entrance' && entity.facts?.ref && entity.links?.buildingEntityId)
      );
      directoryState.visibilityConfig = parseVisibilityConfig(config, policy);
    })
    .catch(error => {
      console.error(error);
      directoryState.loadingError = error.message;
      notify(`Map data could not load (${error.message}). Search results are unavailable.`);
      renderSearchResults();
    });
}

// Storage and server/mock selection remain public-app adapters, not shared map policy.
async function initializeMapTransport() {
  if ('serviceWorker' in navigator && isSecureContext) {
    startupState.serviceWorkerRegistration = await registerAppUpdates().catch(error => {
      notify('Offline setup failed: ' + error.message);
      return null;
    });
  }
  const hostConfig = await loadHostConfig();
  startupState.dataMode = hostConfig.dataMode;
  startupState.liveStreamURL = hostConfig.liveStreamURL;
  startupState.dataSources = dataEndpoints(startupState.dataMode, location.href);
  document.documentElement.dataset.api = startupState.dataMode;
  const {archive, archiveURL} = await mapAssets();
  startupState.build = null;
  startupState.archive = new ArchiveSource(archiveURL, {
    archive,
    shell: [], shellCache: 'kompas-shell-canonical', totalBytes: archive.bytes
  });
  startupState.offlineControls = new OfflineControls({
    archive: startupState.archive,
    manifest: startupState.archive.manifest,
    dataSources: startupState.dataSources,
    hasServiceWorker: Boolean(startupState.serviceWorkerRegistration),
    map: () => mapState.map,
    notify,
    clearNotice: () => {
      elementById('error').hidden = true;
    }
  });
  await startupState.offlineControls.initialize();
}

// App workflows attach to the shared map after its common sources/layers have loaded.
function installApplicationLayers(placesReady) {
  elementById('satellite-toggle').disabled = false;
  mapState.searchHighlights = new SearchHighlights(mapState.map);
  installTransport(mapState.map);
  loadBusStops()
    .then(stops => mapState.map.getSource('transport-stops').setData(stops))
    .catch(error => {
      console.error(error);
      notify(error.message);
    });
  installRoutePoints(mapState.map);
  mapState.routePlanner = new RoutePlanner(mapState.map, {
    transitView,
    framePadding: routeFramePadding
  });
  mapState.liveTransport = new LiveTransport(mapState.map, {
    liveStreamURL: startupState.liveStreamURL,
    isPageActive: () => !document.hidden && navigator.onLine
  });
  if (document.hidden || !navigator.onLine) mapState.liveTransport.pause();
  elementById('transport-toggle').disabled = false;
  installPositionLayers(mapState.map);
  locationControls.refresh();
  placesReady.then(() => {
    if (!directoryState.loadingError) {
      mapState.canonicalPlaces = installPlaces(
        mapState.map,
        directoryState.canonicalCatalog,
        directoryState.visibilityConfig
      );
      const carParks = [];
      for (const entity of directoryState.canonicalCatalog.entities) {
        const carParkRef = entity.facts?.['ref:epodgorica'];
        if (!carParkRef || !entity.iconPoint) continue;
        carParks.push({entityId: entity.entityId, ref: carParkRef, coordinates: entity.iconPoint});
      }
      mapState.liveTransport.setCarParks(carParks);
      directoryState.entityHighlight = installEntityHighlight(mapState.map);
      moveTransportLayersToTop(mapState.map);
      directoryState.allPlaces = mapState.canonicalPlaces.directory.map(feature => ({
        ...feature,
        properties: {
          ...feature.properties,
          category: placeCategory(feature.properties),
          kind: feature.properties.role
        }
      }));
      directoryState.placesByEntityId = new Map(
        directoryState.allPlaces.map(feature => [feature.properties.entityId, feature])
      );
      directoryState.markerKeysByEntityId = markerKeys(directoryState.allPlaces);
      directoryState.filteredPlaces = directoryState.allPlaces;
    }
    mapState.isMapReady = true;
    elementById('loading').hidden = true;
    applyPlaceSearch();
  });
}

// UI-only key for the row's first chip; the shared category contract has no "all" entry.
const ALL_CATEGORIES_KEY = '';

// The row's first chip returns to all categories without changing the search query.
function registerCategoryControls() {
  const allButton = createElement('button', 'All');
  allButton.type = 'button';
  allButton.dataset.category = ALL_CATEGORIES_KEY;
  allButton.setAttribute('aria-label', 'All categories');
  allButton.addEventListener('click', () => selectCategory(null));
  const container = elementById('categories');
  container.append(allButton);

  for (const [key, label] of Object.entries(categories)) {
    const button = createElement('button', label);
    button.type = 'button';
    button.dataset.category = key;
    button.addEventListener('click', () => selectCategory(key));
    container.append(button);
  }
  // One shared pill and × follow the active chip, so every category row has the same control.
  const pill = createElement('span');
  pill.id = 'active-category-pill';
  pill.className = 'category-pill is-placeholder';
  const removeButton = document.createElement('button');
  removeButton.id = 'remove-category';
  removeButton.className = 'category-remove active-category-chip-remove';
  removeButton.type = 'button';
  removeButton.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-remove"/></svg>';
  removeButton.addEventListener('click', removeCategory);
  // Keep one control in flow even for All: removing it would shrink scrollWidth and clamp the saved scroll position.
  removeButton.classList.add('is-placeholder');
  removeButton.setAttribute('aria-hidden', 'true');
  removeButton.disabled = true;
  removeButton.tabIndex = -1;
  pill.append(removeButton);
  container.append(pill);
  syncCategoryButtons();
}

// Clearing a category must not scroll the shared row back to All.
function removeCategory() {
  const categoriesRow = elementById('categories');
  const scrollLeft = categoriesRow.scrollLeft;
  selectCategory(null);
  categoriesRow.scrollLeft = scrollLeft;
}

function syncCategoryButtons() {
  const activeCategory = directoryState.activeCategory ?? ALL_CATEGORIES_KEY;
  const categoryButtons = [...elementById('categories').querySelectorAll('button[data-category]')];
  for (const button of categoryButtons)
    button.setAttribute('aria-pressed', String(button.dataset.category === activeCategory));
  syncCategoryPill(activeCategory, categoryButtons);
  categoryButtons
    .find(button => button.dataset.category === activeCategory)
    ?.scrollIntoView({block: 'nearest', inline: 'nearest'});
  mapState.interface?.syncStandaloneChips();
}

// Move the shared pill around the active chip; All parks it inert at the row's end.
function syncCategoryPill(activeCategory, categoryButtons) {
  const row = elementById('categories');
  const pill = elementById('active-category-pill');
  const removeButton = elementById('remove-category');
  const activeButton = categoryButtons.find(button => button.dataset.category === activeCategory);
  const previousButton = pill.querySelector('button[data-category]');

  if (previousButton && previousButton !== activeButton) {
    previousButton.classList.remove('active-category-chip-label');
    insertBeforeFollowingChip(row, previousButton, previousButton, categoryButtons);
  }
  if (!activeCategory || !activeButton) {
    row.append(pill);
    pill.classList.add('is-placeholder');
    removeButton.classList.add('is-placeholder');
    removeButton.setAttribute('aria-hidden', 'true');
    removeButton.removeAttribute('aria-label');
    removeButton.disabled = true;
    removeButton.tabIndex = -1;
    return;
  }

  activeButton.classList.add('active-category-chip-label');
  pill.insertBefore(activeButton, removeButton);
  insertBeforeFollowingChip(row, pill, activeButton, categoryButtons);
  pill.classList.remove('is-placeholder');
  removeButton.classList.remove('is-placeholder');
  removeButton.removeAttribute('aria-hidden');
  removeButton.setAttribute('aria-label', `Remove category ${categories[activeCategory]}`);
  removeButton.disabled = false;
  removeButton.tabIndex = 0;
}

// Keep the row's original chip order while one chip lives inside the shared pill.
function insertBeforeFollowingChip(row, element, referenceButton, categoryButtons) {
  const index = categoryButtons.indexOf(referenceButton);
  const followingChip = categoryButtons.slice(index + 1).find(button => button.parentElement === row);
  row.insertBefore(element, followingChip ?? null);
}

function selectCategory(key) {
  directoryState.activeCategory = directoryState.activeCategory === key ? null : key;
  syncCategoryButtons();
  // A floating desktop chip reveals the same results the dock row would show.
  if (!mapState.interface.isPhoneLayout && mapState.interface.view === 'closed')
    mapState.interface.showResults();
  applyPlaceSearch();
  mapState.interface.reconcile();
}

// Search and selection controls operate on the existing map and details card.
function registerSelectionControls() {
  elementById('search').addEventListener('input', () => {
    mapState.interface.openSearch();
    clearTimeout(directoryState.searchTimer);
    directoryState.searchTimer = setTimeout(applyPlaceSearch, 120);
  });
  elementById('point-from').addEventListener('click', () => setRouteEndpoint('from'));
  elementById('point-to').addEventListener('click', () => setRouteEndpoint('to'));
  elementById('close-route').addEventListener('click', () => {
    if (mapState.interface.hasFlipCard) mapState.interface.stepBackOrCloseFlipCard();
    else dismissRoute();
  });
  elementById('close-place').addEventListener('click', () => {
    if (mapState.interface?.hasFlipCard) mapState.interface.stepBackOrCloseFlipCard();
    else placeSelection.close();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      const isDesktop = mapState.interface.isDesktop;
      if (!elementById('place-card').hidden) {
        // On Flip, Escape follows the Icon Button: Fullscreen returns to Peek, then Peek closes.
        if (mapState.interface.hasFlipCard) mapState.interface.stepBackOrCloseFlipCard();
        else placeSelection.close();
      } else if (mapState.interface.view === 'dock') {
        // When the dock is open, Escape closes it.
        mapState.interface.close(true);
      } else if (isDesktop && mapState.interface.state === 'filled') {
        // On desktop with dock closed, Escape clears the query and refocuses the input; results stay Open.
        mapState.interface.clearQuery();
        mapState.interface.restoreFocus(elementById('search'));
      } else if (isDesktop && mapState.interface.state === 'open') {
        // A second Escape leaves the Open state, matching the × action.
        mapState.interface.closeResults();
      } else if (mapState.interface.view !== 'closed') {
        // On mobile with search view (not dock), Escape closes the search.
        mapState.interface.close(true);
      }
    }
    if (event.key === '/' && document.activeElement?.tagName !== 'INPUT') {
      event.preventDefault();
      elementById('search').focus();
    }
  });
}

// Optional layers keep their own visibility states.
function registerLayerControls() {
  elementById('satellite-toggle').addEventListener('click', () => {
    if (!mapState.isMapReady) return;
    mapState.isSatelliteVisible = !mapState.isSatelliteVisible;
    setSatelliteVisible(mapState.map, mapState.isSatelliteVisible);
    elementById('satellite-toggle').setAttribute('aria-pressed', String(mapState.isSatelliteVisible));
    elementById('satellite-note').hidden = !mapState.isSatelliteVisible;
    renderCurrentAttribution();
    if (mapState.isSatelliteVisible) {
      placeSelection.close(false);
      mapState.hasExploredMap = true;
    }
  });
  elementById('transport-toggle').addEventListener('click', () => {
    if (!mapState.liveTransport) return;
    const isEnabled = !mapState.liveTransport.isEnabled;
    const shouldPreserveOffModeStop =
      mapState.liveTransport.hasOffModeLineSelection && placeSelection.point?.kind === 'Bus stop';
    if (!isEnabled && transportCardKinds.has(placeSelection.point?.kind) && !shouldPreserveOffModeStop)
      placeSelection.close(false);
    elementById('transport-toggle').setAttribute('aria-pressed', String(isEnabled));
    elementById('transport-info').hidden = !isEnabled;
    mapState.liveTransport.setEnabled(isEnabled);
    if (isEnabled) {
      if (!shouldPreserveOffModeStop) placeSelection.close(false);
      mapState.hasExploredMap = true;
      if (!navigator.onLine) mapState.liveTransport.pause();
    }
    applyPlaceSearch();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) mapState.liveTransport?.pause();
    else if (navigator.onLine) mapState.liveTransport?.resume();
  });
  addEventListener('offline', () => mapState.liveTransport?.pause());
  addEventListener('online', () => {
    if (!document.hidden) mapState.liveTransport?.resume();
  });
}

// Downloads and location actions report failures in the common visible error panel.
function registerDeviceControls() {
  elementById('retry').addEventListener('click', () => location.reload());
  elementById('dismiss-error').addEventListener('click', () => {
    elementById('error').hidden = true;
    mapState.interface.restoreFocus(elementById('search'));
  });
  elementById('position-action').addEventListener('click', () => {
    mapState.interface?.moveSearchBelowRoute();
    locationControls.pressLocationButton();
  });
  for (const eventType of ['online', 'offline']) {
    addEventListener(eventType, () => renderConnectionBadge(Boolean(startupState.archive?.local)));
  }
}

// Interface callbacks run after construction and always use the current selection.
function initializeInterface() {
  mapState.interface = new MapInterface({
    onSearch: () => {
      placeSelection.close(false);
      applyPlaceSearch();
    },
    onResultsRefreshed: () => {
      // Opening results or clearing a query is not a new search: keep the chosen place and refresh the list.
      applyPlaceSearch();
    },
    onChange: () => {
      // The footer can be hidden while its width is measured, so re-check the fit when the dock changes.
      renderCurrentAttribution();
      syncPanels();
      if (mapState.interface && mapState.interface.view !== 'closed' && !mapState.hasExploredMap) {
        mapState.hasExploredMap = true;
        locationControls.refresh();
      }
      if (mapState.interface?.view === 'closed') {
        placeSelection.clearRequestedPlace();
      }
    },
    // Recompute selection framing only after keyboard and camera changes have settled.
    onViewport: reason => placeSelection.viewportChanged(reason),
    onCardSwipedAway: () => placeSelection.close(),
    onRouteCardDismissed: dismissRoute,
    onResultsClosed: () => placeSelection.close(),
    onRemoveCategory: removeCategory,
    isFollowing: () => locationControls.isFollowing,
    onFollowingEnded: () => locationControls.stopFollowing(),
    activeCategoryLabel: () => categories[directoryState.activeCategory] ?? '',
    // A Flip card opened from the dock returns to the same list; a map pick returns to the bare map.
    onFlipCardClosed: ({restoreDock}) => {
      placeSelection.close(false);
      if (restoreDock) mapState.interface.setView('dock');
    },
    resultsLabel: () => {
      const query = elementById('search').value.trim();
      const activeCategoryLabel = directoryState.activeCategory
        ? categories[directoryState.activeCategory]
        : 'All';
      if (query) return `${activeCategoryLabel} · “${query}”`;
      return activeCategoryLabel;
    }
  });
}

registerCategoryControls();
registerSelectionControls();
registerLayerControls();
registerDeviceControls();
initializeInterface();
trackDeviceClass();
trackFooterFit();
start().catch(error => {
  console.error(error);
  elementById('loading').hidden = true;
  notify(error.message || 'Map startup failed.');
});
