// Browser-side harness shared by the interface and selection component tests. Playwright replaces __APP_BASE__ with
// Web's own origin, so these modules import the built modules app.js uses. Real index.html markup and style.css stay in
// place; only app.js, MapLibre and the archive are absent. The interface installer mirrors its app callbacks with fake
// cards, while the selection installer mounts the production selection controller against a fake map.
import {categories, featureCollection} from '__APP_BASE__shared/core.js';
import {deviceClass} from '__APP_BASE__shared/device-class.js';
import {MapInterface} from '__APP_BASE__interface/interface.js';

const element = id => document.getElementById(id);
const categoryNames = categories;
let parseVisibilityConfig;
let PlaceSelection;
let selectTappedFeature;
let installMapTaps;
let renderPlaceResults;
let endpointFeatures;
let visibilityConfig;

let state;
let interfaceInstance;

async function loadSelectionModules() {
  if (PlaceSelection) return;
  ({parseVisibilityConfig} = await import('__APP_BASE__map-core/index.js'));
  ({PlaceSelection} = await import('__APP_BASE__selection/place-selection.js'));
  ({selectTappedFeature} = await import('__APP_BASE__selection/map-selection.js'));
  ({installMapTaps} = await import('__APP_BASE__map/map-taps.js'));
  ({renderPlaceResults} = await import('__APP_BASE__selection/place-details.js'));
  ({endpointFeatures} = await import('__APP_BASE__selection/route-points.js'));
  visibilityConfig = parseVisibilityConfig({
    version: 1,
    levels: [12, 14, 15, 16, 17].map((minZoom, index) => ({level: index + 1, minZoom})),
    legacyFallbackLevel: 5
  });
}

function syncDeviceClass() {
  document.body.dataset.device = deviceClass(matchMedia);
}

function renderCategories() {
  const categories = element('categories');
  categories.replaceChildren();
  for (const [value, label] of Object.entries({all: 'All', ...categoryNames})) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'category';
    button.dataset.category = value;
    button.setAttribute('aria-pressed', String(state.category === value));
    if (value === 'all') button.setAttribute('aria-label', 'All categories');
    button.textContent = label;
    categories.append(button);
  }
}

function renderResults() {
  const results = element('results');
  results.replaceChildren();
  for (let index = 1; index <= state.resultCount; index += 1) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'result';
    row.dataset.id = `node/${index}`;
    row.innerHTML = '<span class="symbol">C</span><strong></strong>';
    row.querySelector('strong').textContent = `Cafe ${index}`;
    results.append(row);
  }
}

function fillCard({title = 'Cafe 1', tall = false} = {}) {
  element('place-name').textContent = title;
  element('place-category').textContent = 'Cafe';
  element('place-subtitle').textContent = 'Podgorica';
  const details = element('place-details');
  details.replaceChildren();
  if (tall) {
    for (let paragraph = 1; paragraph <= 12; paragraph += 1) {
      const line = document.createElement('p');
      line.textContent = `Details section ${paragraph}`;
      details.append(line);
    }
  }
}

// place-selection hides the card before asking the interface to reset; keep that order so Flip origin handling matches.
function closeCardFromApp() {
  element('place-card').hidden = true;
  state.cardOpen = false;
  interfaceInstance.resetCardState();
}

function openCardFromApp(options = {}) {
  const card = element('place-card');
  const wasOpen = state.cardOpen;
  state.cardOpen = true;
  card.hidden = false;
  fillCard(options);
  const returnRow = options.returnRowId
    ? [...document.querySelectorAll('.result')].find(row => row.dataset.id === options.returnRowId)
    : null;
  interfaceInstance.placeCardOpened({
    returnFocusElement: returnRow ?? null,
    isCardReplacingSelection: wasOpen
  });
}

function closeSelectionCardFromApp(shouldRestoreFocus = true, settings = {}) {
  state.placeSelection.close(shouldRestoreFocus, settings);
}

function wireAppEvents() {
  if (state.selectionMode) {
    wireSelectionAppEvents();
    return;
  }
  element('results').addEventListener('click', event => {
    const row = event.target.closest('.result');
    if (row) openCardFromApp({returnRowId: row.dataset.id});
  });
  element('close-place').addEventListener('click', () => {
    if (interfaceInstance.hasFlipCard) interfaceInstance.stepBackOrCloseFlipCard();
    else closeCardFromApp();
  });
  // Mirrors app.js: Escape is the shared step-back for a Flip card, then the dock, then search/card states.
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const card = element('place-card');
    if (!card.hidden) {
      if (interfaceInstance.hasFlipCard) interfaceInstance.stepBackOrCloseFlipCard();
      else closeCardFromApp();
    } else if (interfaceInstance.view === 'dock') {
      interfaceInstance.close(true);
    } else if (interfaceInstance.isDesktop && interfaceInstance.state === 'filled') {
      interfaceInstance.clearQuery();
      interfaceInstance.restoreFocus(element('search'));
    } else if (interfaceInstance.isDesktop && interfaceInstance.state === 'open') {
      interfaceInstance.closeResults();
    } else if (interfaceInstance.view !== 'closed') {
      interfaceInstance.close(true);
    }
  });
}

// The selection harness mirrors registerSelectionControls and initializeInterface without loading app.js or its map.
function wireSelectionAppEvents() {
  element('search').addEventListener('input', () => applySelectionFilter({query: element('search').value}));
  element('categories').addEventListener('click', event => {
    const button = event.target.closest('button[data-category]');
    if (!button) return;
    const category = button.dataset.category === 'all' ? null : button.dataset.category;
    applySelectionFilter({category: state.directory.activeCategory === category ? null : category});
  });
  element('point-from').addEventListener('click', () => setRouteEndpoint('from'));
  element('point-to').addEventListener('click', () => setRouteEndpoint('to'));
  element('clear-route-points').addEventListener('click', clearRouteEndpoints);
  element('close-place').addEventListener('click', () => {
    if (interfaceInstance.hasFlipCard) interfaceInstance.stepBackOrCloseFlipCard();
    else closeSelectionCardFromApp();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const card = element('place-card');
    if (!card.hidden) {
      if (interfaceInstance.hasFlipCard) interfaceInstance.stepBackOrCloseFlipCard();
      else closeSelectionCardFromApp();
    } else if (interfaceInstance.view === 'dock') {
      interfaceInstance.close(true);
    } else if (interfaceInstance.isDesktop && interfaceInstance.state === 'filled') {
      interfaceInstance.clearQuery();
      interfaceInstance.restoreFocus(element('search'));
    } else if (interfaceInstance.isDesktop && interfaceInstance.state === 'open') {
      interfaceInstance.closeResults();
    } else if (interfaceInstance.view !== 'closed') {
      interfaceInstance.close(true);
    }
  });
}

function snapshot() {
  const card = element('place-card');
  const box = card.getBoundingClientRect();
  const menuIcon = element('menu-toggle').querySelector('use');
  const result = {
    view: interfaceInstance.view,
    device: document.body.dataset.device,
    isApplyingDeviceClassChange: interfaceInstance.isApplyingDeviceClassChange,
    flipDockScreen: interfaceInstance.flipDockScreen,
    state: interfaceInstance.state,
    cardHidden: card.hidden,
    cardState: card.hidden ? null : (card.dataset.state ?? null),
    cardTop: Math.round(box.top),
    cardHeight: Math.round(box.height),
    cardInlineTop: card.style.top || null,
    cardScrollTop: card.scrollTop,
    cardScrollable: card.scrollHeight > card.clientHeight + 1,
    cardTouchAction: card.style.touchAction || null,
    bodyMobileCardState: document.body.dataset.mobileCardState ?? null,
    visibleHeight: getComputedStyle(document.documentElement).getPropertyValue('--visible-height').trim(),
    keyboardInset: getComputedStyle(document.documentElement).getPropertyValue('--keyboard-inset').trim(),
    searchTop: getComputedStyle(document.documentElement).getPropertyValue('--search-top').trim(),
    dockHidden: element('dock-content').hidden,
    dockMainHidden: element('dock-main').hidden,
    resultsHidden: element('results').hidden,
    footerHidden: document.querySelector('.dock-footer').hidden,
    menuLabel: element('menu-toggle').getAttribute('aria-label'),
    menuIcon: menuIcon.getAttribute('href'),
    menuAriaExpanded: element('menu-toggle').getAttribute('aria-expanded'),
    clearVisible: element('clear-search').dataset.clearVisible,
    clearAriaHidden: element('clear-search').getAttribute('aria-hidden'),
    activeChipHidden: element('active-category-chip').hidden,
    activeChipLabel: element('active-category-chip-label').textContent,
    queryChipHidden: element('query-chip').hidden,
    queryChipLabel: element('query-chip-label').textContent,
    searchExpanded: element('search').getAttribute('aria-expanded'),
    searchValue: element('search').value,
    resultsStripLabel: element('results-strip-label').textContent,
    panelParent: element('browse-panel').parentElement.id,
    categoriesScrollLeft: element('categories').scrollLeft,
    focusedId: document.activeElement?.id ?? null,
    focusedResultId: document.activeElement?.dataset?.id ?? null,
    cardAtLocate: document.body.dataset.cardAtLocate ?? null,
    callbacks: {...state.callbacks}
  };
  if (!state.selectionMode) return result;
  const details = element('place-details');
  const mapSnapshot = state.map.snapshot();
  const currentRow = element('results').querySelector('.result[aria-current="true"]');
  return {
    ...result,
    cardTitle: element('place-name').textContent,
    cardEyebrow: element('place-category').textContent,
    cardSubtitle: element('place-subtitle').textContent,
    cardSource: element('place-source').textContent,
    sectionTitles: [...details.querySelectorAll('.section-title')].map(title => title.textContent),
    detailRows: [...details.querySelectorAll('.detail-row')].map(row => ({
      section: row.closest('.details-section')?.className ?? '',
      label: row.querySelector('.detail-label')?.textContent?.trim().replace(/:$/, '') ?? '',
      value: row.querySelector('.detail-value')?.textContent ?? ''
    })),
    links: [...details.querySelectorAll('a')].map(link => ({name: link.textContent, href: link.getAttribute('href')})),
    resultIds: [...element('results').querySelectorAll('.result')].map(row => row.dataset.id),
    currentResultId: currentRow?.dataset.id ?? null,
    selected: {
      entityId: state.placeSelection.currentResultId,
      point: state.placeSelection.point,
      hasOpenCard: state.placeSelection.hasOpenCard
    },
    endpoints: structuredClone(state.routeEndpoints),
    routeEndpointsHidden: element('route-endpoints').hidden,
    camera: {center: mapSnapshot.center, zoom: mapSnapshot.zoom},
    cameraCalls: mapSnapshot.cameraCalls,
    fitCalls: mapSnapshot.fitCalls,
    filters: mapSnapshot.filters,
    layers: mapSnapshot.layers,
    layout: mapSnapshot.layout,
    featureStates: mapSnapshot.featureStates,
    zoomRanges: mapSnapshot.zoomRanges,
    sources: mapSnapshot.sources,
    requestedPlaceIds: mapSnapshot.sources['requested-place']?.flatMap(feature => {
      const activeIds = feature.activeIds;
      if (Array.isArray(activeIds)) return activeIds;
      if (typeof activeIds !== 'string') return [];
      if (!activeIds.startsWith('[')) return [activeIds];
      return JSON.parse(activeIds);
    }) ?? [],
    activeCategory: state.directory.activeCategory,
    cardLayoutDisplay: getComputedStyle(element('card-layout')).display,
    placeDetailsDisplay: getComputedStyle(details).display
  };
}

function expressionValue(feature, expression) {
  if (!Array.isArray(expression)) return expression;
  if (expression[0] === 'id') return feature.id;
  if (expression[0] === 'get') return feature.properties?.[expression[1]];
  return undefined;
}

function matchesFilter(feature, filter) {
  if (!filter) return true;
  if (filter[0] === 'all') return filter.slice(1).every(part => matchesFilter(feature, part));
  const [operator, left, right] = filter;
  const actual = expressionValue(feature, left);
  if (operator === '==') return actual === right;
  if (operator === '!=') return actual !== right;
  if (operator === 'in') return right.includes(actual);
  return true;
}

function createGeojsonSource(data = featureCollection([])) {
  return {
    data,
    setData(next) {
      this.data = next;
    },
    serialize() {
      return {type: 'geojson', data: this.data};
    }
  };
}

function createSelectionMap(options) {
  const camera = {center: [...(options.centre ?? [19.26, 42.44])], zoom: options.zoom ?? 15};
  const sources = new Map(
    ['requested-place', 'route-points'].map(name => [name, createGeojsonSource()])
  );
  const filters = new Map();
  const layers = new Map(
    ['canonical-entities', 'route-point-circles', 'route-point-labels', 'search-place', 'search-result-places']
      .map(id => [id, {id}])
  );
  const layout = new Map();
  const paints = new Map();
  const featureStates = new Map();
  const listeners = new Map();
  const cameraCalls = [];
  const fitCalls = [];
  const zoomRanges = new Map();
  let isMoving = false;
  const sourceOf = name => {
    if (!sources.has(name)) sources.set(name, createGeojsonSource());
    return sources.get(name);
  };
  const canvas = document.createElement('div');
  canvas.className = 'selection-fake-canvas';
  canvas.tabIndex = 0;
  canvas.style.width = '800px';
  canvas.style.height = '600px';
  element('map').append(canvas);

  return {
    addSource: (name, specification) => sourceOf(name).setData(specification.data),
    getSource: sourceOf,
    addLayer(layer) {
      layers.set(layer.id, {...layer});
      layout.set(layer.id, {...(layer.layout ?? {})});
      if (layer.filter) filters.set(layer.id, layer.filter);
      if (layer.paint) paints.set(layer.id, layer.paint);
    },
    getLayer: id => layers.get(id),
    getPaintProperty: (id, property) => paints.get(id)?.[property],
    setPaintProperty(id, property, value) {
      paints.set(id, {...paints.get(id), [property]: value});
    },
    getFilter: id => filters.get(id),
    setFilter(id, filter) {
      filters.set(id, filter);
    },
    getLayoutProperty: (id, property) => layout.get(id)?.[property],
    setLayoutProperty(id, property, value) {
      layout.set(id, {...layout.get(id), [property]: value});
    },
    setLayerZoomRange(id, minimum, maximum) {
      zoomRanges.set(id, [minimum, maximum]);
    },
    setFeatureState(target, next) {
      const key = JSON.stringify(target);
      featureStates.set(key, {...featureStates.get(key), ...next});
    },
    getFeatureState: target => featureStates.get(JSON.stringify(target)) ?? {},
    queryRenderedFeatures(pointOrOptions, options = {}) {
      const query = Array.isArray(pointOrOptions) || !pointOrOptions?.layers ? options : pointOrOptions;
      const requestedLayers = query.layers ?? [];
      return state.hits.filter(
        hit => requestedLayers.includes(hit.layer.id) && matchesFilter(hit, query.filter)
      );
    },
    querySourceFeatures: name => sourceOf(name).data.features,
    getCenter: () => ({toArray: () => [...camera.center]}),
    getZoom: () => camera.zoom,
    getCanvas: () => canvas,
    getBounds: () => ({
      contains: coordinates =>
        Math.abs(coordinates[0] - camera.center[0]) < 0.02 / 2 ** (camera.zoom - 15) &&
        Math.abs(coordinates[1] - camera.center[1]) < 0.02 / 2 ** (camera.zoom - 15)
    }),
    project(coordinates) {
      const pixelsPerDegree = 12000 * 2 ** (camera.zoom - 15);
      return {
        x: 400 + (coordinates[0] - camera.center[0]) * pixelsPerDegree,
        y: 300 - (coordinates[1] - camera.center[1]) * pixelsPerDegree
      };
    },
    easeTo({center: destination, zoom}) {
      cameraCalls.push({center: [...destination], zoom});
      return this.jumpTo({center: destination, zoom});
    },
    jumpTo({center: destination, zoom}) {
      camera.center = [...destination];
      if (zoom !== undefined) camera.zoom = zoom;
      return this;
    },
    fitBounds(bounds, settings) {
      fitCalls.push({positions: [...bounds.positions], ...settings});
      camera.zoom = settings.maxZoom ?? camera.zoom;
      return this;
    },
    isMoving: () => isMoving,
    setMoving(value) {
      isMoving = value;
    },
    on(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    off(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    emit(type, event) {
      for (const listener of listeners.get(type) ?? []) listener(event);
    },
    snapshot: () => ({
      center: [...camera.center],
      zoom: camera.zoom,
      cameraCalls: structuredClone(cameraCalls),
      fitCalls: structuredClone(fitCalls),
      filters: Object.fromEntries(filters),
      layers: Object.fromEntries([...layers].map(([id, layer]) => [id, layer])),
      layout: Object.fromEntries(layout),
      featureStates: Object.fromEntries(featureStates),
      zoomRanges: Object.fromEntries(zoomRanges),
      sources: Object.fromEntries(
        [...sources].map(([name, source]) => [name, source.data.features.map(feature => feature.properties ?? {})])
      )
    })
  };
}


function placeResult(feature) {
  return {
    id: String(feature.properties.entityId),
    kind: 'place',
    feature,
    label: feature.properties.name,
    coordinates: feature.geometry.coordinates
  };
}

function selectionResults(options, allPlaces) {
  return options.results ?? allPlaces.map(placeResult);
}

function renderSelectionResults() {
  renderPlaceResults({
    results: state.directory.results,
    currentId: state.placeSelection?.currentResultId ?? '',
    loadingError: state.directory.loadingError,
    onChoose: (result, button) => state.placeSelection.showSearchResult(result, button)
  });
}

function chooseSelectionResult(id) {
  const result = state.directory.results.find(entry => String(entry.id) === String(id));
  const row = [...element('results').querySelectorAll('.result')].find(entry => entry.dataset.id === String(id));
  if (result && row) state.placeSelection.showSearchResult(result, row);
}

function applySelectionFilter({query, category}) {
  if (query !== undefined) element('search').value = query;
  const activeCategory = category ?? null;
  state.category = activeCategory ?? 'all';
  state.directory.activeCategory = activeCategory;
  renderCategories();
  interfaceInstance.syncStandaloneChips();
  const needle = element('search').value.trim().toLowerCase();
  const matches = place => {
    const matchesQuery = !needle ||
      String(place.properties.entityId).toLowerCase().includes(needle) ||
      String(place.properties.name).toLowerCase().includes(needle);
    const matchesCategory = !activeCategory || place.properties.category === activeCategory;
    return matchesQuery && matchesCategory;
  };
  state.directory.filteredPlaces = state.directory.allPlaces.filter(matches);
  state.directory.results = state.directory.filteredPlaces.map(placeResult);
  renderSelectionResults();
  state.placeSelection.onFilterChanged();
  state.placeSelection.updateRequestedPlace();
  interfaceInstance.syncDesktopSearchUI();
  interfaceInstance.syncClearButton();
}

function setRouteEndpoint(role) {
  const point = state.placeSelection.point;
  if (!point) return;
  state.routeEndpoints[role] = {name: point.name, coordinates: [...point.coordinates]};
  for (const endpointRole of ['from', 'to']) {
    const endpoint = state.routeEndpoints[endpointRole];
    element(`route-${endpointRole}`).textContent = endpoint
      ? `${endpoint.name} · ${endpoint.coordinates.slice().reverse().map(value => value.toFixed(5)).join(', ')}`
      : 'Not selected';
  }
  element('route-endpoints').hidden = false;
  state.map.getSource('route-points').setData(endpointFeatures(state.routeEndpoints));
  interfaceInstance.close();
  state.placeSelection.close(false);
}

function clearRouteEndpoints() {
  state.routeEndpoints = {from: null, to: null};
  element('route-from').textContent = 'Not selected';
  element('route-to').textContent = 'Not selected';
  element('route-endpoints').hidden = true;
  state.map.getSource('route-points').setData(featureCollection([]));
}

function selectMapEvent(event) {
  selectTappedFeature(state.map, event, {
    isMapReady: true,
    placesByEntityId: state.directory.placesByEntityId,
    bridgeTitlesByEntityId: state.directory.bridgeTitlesByEntityId,
    canonicalPlaces: () => state.directory.canonicalPlaces,
    showPlace: state.placeSelection.showPlace,
    showPoint: state.placeSelection.showPoint,
    showStop: feature => state.placeSelection.showPoint({
      id: feature.properties.entityId,
      name: feature.properties.name ?? feature.properties.entityId,
      kind: 'Bus stop',
      coordinates: [...feature.geometry.coordinates],
      entityId: feature.properties.entityId,
      facts: feature.properties,
      source: 'ePodgorica'
    }),
    onEmptyTap: () => false
  });
}

function tapSelectionMap() {
  const event = {point: [400, 300], lngLat: {toArray: () => state.map.getCenter().toArray()}};
  selectMapEvent(event);
}

async function setupSelection(options) {
  await loadSelectionModules();
  state.selectionMode = true;
  state.hits = options.hits ?? [];
  state.routeEndpoints = {from: null, to: null};
  state.map = createSelectionMap(options);
  const allPlaces = (options.places ?? []).map(feature => ({
    ...feature,
    properties: {
      ...feature.properties,
      visibilityLevel: feature.properties.visibilityLevel ?? 5
    }
  }));
  const canonicalEntities = new Map(
    allPlaces.map(feature => [feature.properties.entityId, {
      entityId: feature.properties.entityId,
      kind: 'place',
      facts: feature.properties,
      links: []
    }])
  );
  for (const entity of options.canonicalEntities ?? []) canonicalEntities.set(entity.entityId, entity);
  let highlightedEntityId = null;
  const entityHighlight = {
    clear() {
      if (highlightedEntityId)
        state.map.setFeatureState({source: 'canonical-entities', id: highlightedEntityId}, {selected: false});
      highlightedEntityId = null;
    },
    show(entityId) {
      this.clear();
      highlightedEntityId = entityId;
      state.map.setFeatureState({source: 'canonical-entities', id: entityId}, {selected: true});
    }
  };
  state.directory = {
    allPlaces,
    filteredPlaces: allPlaces,
    placesByEntityId: new Map(allPlaces.map(place => [place.properties.entityId, place])),
    activeCategory: options.category ?? null,
    loadingError: options.loadingError ?? null,
    sourceDate: options.sourceDate ?? '2026-10-17T20:20:51Z',
    bridgeTitlesByEntityId: new Map(Object.entries(options.bridgeTitlesByEntityId ?? {})),
    visibilityConfig,
    markerKeysByEntityId: new Map(allPlaces.map(place => [place.properties.entityId, place.properties.entityId])),
    canonicalPlaces: {
      layerIds: ['canonical-entities'],
      resolver: {resolve: entityId => canonicalEntities.get(entityId)}
    },
    entityHighlight,
    results: selectionResults(options, allPlaces)
  };
  state.placeSelection = new PlaceSelection({
    map: () => state.map,
    interface: () => interfaceInstance,
    directory: () => state.directory,
    entityHighlight: () => state.directory.entityHighlight,
    canonicalEntity: entityId => state.directory.canonicalPlaces.resolver.resolve(entityId),
    isMapReady: () => true,
    isTransportEnabled: () => false,
    onExploreMap: () => {},
    onSelectionChanged: () => {
      element('route-endpoints').hidden = (!state.routeEndpoints.from && !state.routeEndpoints.to) ||
        interfaceInstance.view !== 'closed' || !element('place-card').hidden;
    },
    onResultsChanged: renderSelectionResults,
    prefersReducedMotion: options.prefersReducedMotion ?? true
  });
  renderSelectionResults();
  if (options.mapTaps) installMapTaps(state.map, selectMapEvent);
}

function installSelectionApi() {
  window.selectionHarness = {
    snapshot: () => snapshot(),
    mapState: () => state.map.snapshot(),
    tap: tapSelectionMap,
    dispatchMapEvent(type, {detail = 1} = {}) {
      const event = {
        point: [400, 300],
        lngLat: {toArray: () => state.map.getCenter().toArray()},
        originalEvent: {detail}
      };
      state.map.emit(type, event);
    },
    setHits(hits) {
      state.hits = hits;
    },
    setCamera({center, zoom}) {
      state.map.jumpTo({center: center ?? state.map.getCenter().toArray(), zoom: zoom ?? state.map.getZoom()});
    },
    setMoving(value) {
      state.map.setMoving(value);
    },
    emitIdle() {
      state.map.emit('idle');
      state.map.emit('moveend');
    },
    choose: chooseSelectionResult,
    setFilter: applySelectionFilter,
    setResults(results) {
      state.directory.results = results;
      renderSelectionResults();
    },
    showPoint(point, feature, settings = {}) {
      state.placeSelection.showPoint(point, feature, settings);
    },
    showPlace(placeId) {
      state.placeSelection.showPlace(placeId);
    },
    closeCard: closeSelectionCardFromApp,
    setRouteEndpoint,
    clearRouteEndpoints,
    setKeyboardHeight: (pixels, offsetTop = 0) => window.interfaceHarness.setKeyboardHeight(pixels, offsetTop),
    clearKeyboard: () => window.interfaceHarness.clearKeyboard()
  };
}

export async function installSelectionHarness(options = {}) {
  await installInterfaceHarness({...options, selection: true});
}

export async function installInterfaceHarness(options = {}) {
  state = {
    category: options.category ?? 'all',
    resultCount: options.resultCount ?? 4,
    cardOpen: false,
    selectionMode: Boolean(options.selection),
    callbacks: {
      search: 0,
      refreshed: 0,
      change: 0,
      viewport: 0,
      swipedAway: 0,
      resultsClosed: 0,
      categoryRemoved: 0,
      flipCardClosed: 0
    }
  };
  syncDeviceClass();
  renderCategories();
  if (state.selectionMode) await setupSelection(options);
  else renderResults();
  element('search').value = options.query ?? '';
  window.addEventListener('resize', syncDeviceClass);

  interfaceInstance = new MapInterface(state.selectionMode ? {
    onSearch: () => {
      state.callbacks.search += 1;
      closeSelectionCardFromApp(false);
      applySelectionFilter({});
    },
    onResultsRefreshed: () => {
      state.callbacks.refreshed += 1;
      applySelectionFilter({});
    },
    onChange: () => {
      state.callbacks.change += 1;
      if (interfaceInstance.view === 'closed') state.placeSelection.clearRequestedPlace();
    },
    onViewport: reason => {
      state.callbacks.viewport += 1;
      state.placeSelection.viewportChanged(reason);
    },
    onCardSwipedAway: () => {
      state.callbacks.swipedAway += 1;
      closeSelectionCardFromApp();
    },
    onResultsClosed: () => {
      state.callbacks.resultsClosed += 1;
      closeSelectionCardFromApp();
    },
    onRemoveCategory: () => {
      state.callbacks.categoryRemoved += 1;
      const scrollLeft = element('categories').scrollLeft;
      applySelectionFilter({category: null});
      element('categories').scrollLeft = scrollLeft;
    },
    activeCategoryLabel: () => categoryNames[state.category] ?? '',
    onFlipCardClosed: ({restoreDock}) => {
      state.callbacks.flipCardClosed += 1;
      closeSelectionCardFromApp(false, {preserveFlipCardOrigin: true});
      if (restoreDock) interfaceInstance.setView('dock');
    },
    resultsLabel: () => {
      const categoryLabel = categoryNames[state.category] ?? 'All';
      const query = element('search').value.trim();
      return query ? `${categoryLabel} · “${query}”` : categoryLabel;
    }
  } : {
    onSearch: () => {
      state.callbacks.search += 1;
    },
    onResultsRefreshed: () => {
      state.callbacks.refreshed += 1;
    },
    onChange: () => {
      state.callbacks.change += 1;
    },
    onViewport: () => {
      state.callbacks.viewport += 1;
    },
    onCardSwipedAway: () => {
      state.callbacks.swipedAway += 1;
      closeCardFromApp();
    },
    onResultsClosed: () => {
      state.callbacks.resultsClosed += 1;
      closeCardFromApp();
    },
    onRemoveCategory: () => {
      state.callbacks.categoryRemoved += 1;
      state.category = 'all';
      renderCategories();
      interfaceInstance.syncStandaloneChips();
    },
    activeCategoryLabel: () => categoryNames[state.category] ?? '',
    onFlipCardClosed: ({restoreDock}) => {
      state.callbacks.flipCardClosed += 1;
      closeCardFromApp();
      if (restoreDock) interfaceInstance.setView('dock');
    },
    resultsLabel: () => {
      const categoryLabel = categoryNames[state.category] ?? 'All';
      const query = element('search').value.trim();
      return query ? `${categoryLabel} · “${query}”` : categoryLabel;
    }
  });
  wireAppEvents();

  window.interfaceHarness = {
    snapshot,
    openCard: openCardFromApp,
    closeCard: closeCardFromApp,
    setCategory(value) {
      state.category = value;
      renderCategories();
      interfaceInstance.syncStandaloneChips();
    },
    setCardState(value) {
      interfaceInstance.setCardState(value);
    },
    setView(value) {
      interfaceInstance.setView(value);
    },
    tapEmptyMap() {
      return interfaceInstance.handleEmptyMapTap();
    },
    setKeyboardHeight(pixels, offsetTop = 0) {
      Object.defineProperty(window.visualViewport, 'height', {
        configurable: true,
        value: Math.max(100, innerHeight - pixels)
      });
      Object.defineProperty(window.visualViewport, 'offsetTop', {configurable: true, value: offsetTop});
      window.visualViewport.dispatchEvent(new Event('resize'));
    },
    clearKeyboard() {
      delete window.visualViewport.height;
      window.visualViewport.dispatchEvent(new Event('resize'));
    },
    isApplyingDeviceClassChange: () => interfaceInstance.isApplyingDeviceClassChange,
    mapArea: () => interfaceInstance.mapArea()
  };
  if (state.selectionMode) installSelectionApi();
}
