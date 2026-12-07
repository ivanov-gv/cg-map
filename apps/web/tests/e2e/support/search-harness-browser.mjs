// Browser-side search harness. Playwright replaces __APP_BASE__ with the served Web root, so this module imports the
// same built search modules as app.js. It mounts only the search bar, result list and highlight layers on a small DOM;
// the fake map owns camera, bounds and layer writes so no basemap archive or full app startup is needed.
import {markerKeys} from '__APP_BASE__map-core/index.js';
import {matchesPlaceSearch} from '__APP_BASE__shared/core.js';
import {renderPlaceResults} from '__APP_BASE__selection/place-details.js';
import {SearchHighlights, searchResultMarkerData} from '__APP_BASE__search/search-highlights.js';
import {hasActiveSearchFilter} from '__APP_BASE__search/search-state.js';
import {loadLocateView} from '__APP_BASE__data-client/map-data.js';
import {
  rankedResults,
  streetEntityIdsOf,
  searchCandidatesFor,
  visibleStreetSegmentsFor
} from '__APP_BASE__search/search.js';

const element = id => document.getElementById(id);

// The fake map records the same layer writes SearchHighlights makes in the app and moves a camera enough to decide
// whether a result is already in view. Bounds shrink with zoom so an off-screen row can be revealed by a real click.
function createMap(center, roads) {
  const sources = new Map([
    [
      'search-result-markers',
      {
        data: {features: []},
        setData(data) {
          this.data = data;
        }
      }
    ]
  ]);
  const filters = new Map();
  const layout = new Map([['search-result-places', {visibility: 'visible'}]]);
  const camera = {center: [...center], zoom: 17};
  const source = name => {
    if (!sources.has(name)) {
      sources.set(name, {
        data: {features: []},
        setData(data) {
          this.data = data;
        }
      });
    }
    return sources.get(name);
  };
  return {
    addSource: (name, spec) => source(name).setData(spec.data),
    addLayer: layer => layout.set(layer.id, {...(layer.layout ?? {}), visibility: layer.layout?.visibility ?? 'visible'}),
    getSource: source,
    setFilter: (id, filter) => filters.set(id, filter),
    getFilter: id => filters.get(id),
    getLayoutProperty: (id, property) => layout.get(id)?.[property],
    setLayoutProperty: (id, property, value) => layout.set(id, {...layout.get(id), [property]: value}),
    queryRenderedFeatures: ({layers}) => (layers.length ? roads : []),
    getCenter: () => ({toArray: () => [...camera.center]}),
    getZoom: () => camera.zoom,
    getBounds: () => ({
      contains: coordinates =>
        Math.abs(coordinates[0] - camera.center[0]) < 0.012 / 2 ** (camera.zoom - 17) &&
        Math.abs(coordinates[1] - camera.center[1]) < 0.012 / 2 ** (camera.zoom - 17)
    }),
    easeTo: ({center: destination, zoom}) => {
      camera.center = [...destination];
      if (zoom !== undefined) camera.zoom = zoom;
    },
    fitBounds: (bounds, {maxZoom}) => {
      camera.center = [(bounds[0][0] + bounds[1][0]) / 2, (bounds[0][1] + bounds[1][1]) / 2];
      camera.zoom = maxZoom;
    }
  };
}

let state;

function resultsRows(results) {
  renderPlaceResults({
    results: state.frozenResults ?? results,
    currentId: state.selectedId ?? '',
    onChoose: result => chooseResult(result)
  });
}

function refresh() {
  const query = element('search').value.trim();
  const hasCategory = state.category !== null;
  const places = state.places.filter(place => matchesPlaceSearch(place, query, state.category));
  const roads = visibleStreetSegmentsFor({
    map: state.map,
    layers: ['canonical-street-segments'],
    hasExplicitFilter: Boolean(query) || hasCategory
  });
  state.candidates = searchCandidatesFor({
    places,
    streets: state.streets,
    addressedEntities: state.addressedEntities,
    query,
    category: state.category,
    markerKeys: state.markerKeys
  });
  state.visibleStreetEntityIds = streetEntityIdsOf(roads);
  const results = rankedResults(state.candidates, state.map.getCenter().toArray(), state.origin?.coordinates ?? null);
  state.results = results;
  resultsRows(results);

  const markers = hasActiveSearchFilter({hasQuery: Boolean(query), hasCategory})
    ? searchResultMarkerData(places, state.markerKeys)
    : {type: 'FeatureCollection', features: []};
  state.highlights.setResultMarkers(markers);
  state.visibleHighlights = !hasActiveSearchFilter({hasQuery: Boolean(query), hasCategory})
    ? []
    : state.candidates.filter(candidate => {
      if (String(candidate.id) === String(state.selectedId ?? '')) return false;
      return candidate.kind === 'street'
        ? state.visibleStreetEntityIds.has(candidate.entityId)
        : state.map.getBounds().contains(candidate.coordinates);
    });
  state.highlights.update(state.visibleHighlights);
  element('position-badge').dataset.state = state.origin ? 'live' : 'off';
  element('position-status').textContent = state.origin ? `±${state.origin.accuracy} m` : '';
}

function chooseResult(result) {
  state.selectedId = String(result.id);
  if (result.focus?.bounds) {
    state.map.fitBounds(result.focus.bounds, result.focus);
  } else if (result.focus?.center) {
    state.map.easeTo({center: result.focus.center, zoom: result.focus.zoom});
  } else if (!state.map.getBounds().contains(result.coordinates)) {
    state.map.easeTo({center: result.coordinates, zoom: 16});
  }
  // A card freezes the order at the first selection; a replacement card keeps that same order.
  if (!state.cardOpen) state.frozenResults = state.results;
  state.cardOpen = true;
  element('card-title').textContent = result.label ?? result.facts?.name ?? result.feature?.properties?.name ?? result.id;
  element('card').hidden = false;
  refresh();
}

function closeCard() {
  state.cardOpen = false;
  state.frozenResults = null;
  state.selectedId = null;
  element('card').hidden = true;
  refresh();
}

function snapshot() {
  const map = state.map;
  return {
    rows: [...document.querySelectorAll('.result')].map(row => ({
      id: row.dataset.id,
      kind: row.dataset.kind,
      symbol: row.querySelector('.symbol')?.textContent ?? '',
      label: row.querySelector('strong')?.textContent ?? '',
      distance: row.querySelector('.distance')?.textContent ?? null
    })),
    center: map.getCenter().toArray(),
    zoom: map.getZoom(),
    streetFilter: map.getFilter('search-street-outline'),
    buildingFilter: map.getFilter('search-building-outline'),
    addressFilter: map.getFilter('search-address-outline'),
    rings: map.getSource('search-place-highlights').data.features.map(feature => feature.properties.markerKey).sort(),
    markerVisibility: map.getLayoutProperty('search-result-places', 'visibility'),
    cardTitle: element('card-title').textContent,
    cardHidden: element('card').hidden,
    positionState: element('position-badge').dataset.state,
    positionStatus: element('position-status').textContent
  };
}

export async function installSearchHarness({
  places,
  streets,
  addressedEntities = [],
  roads,
  centre,
  baseURL,
  category = null
}) {
  await loadLocateView({baseURL});
  state = {
    places,
    streets,
    addressedEntities,
    markerKeys: markerKeys(places),
    category,
    map: createMap(centre, roads),
    highlights: null,
    candidates: [],
    results: [],
    frozenResults: null,
    selectedId: null,
    cardOpen: false,
    visibleHighlights: [],
    visibleStreetEntityIds: new Set(),
    origin: null
  };
  state.highlights = new SearchHighlights(state.map);
  element('search').addEventListener('input', () => refresh());
  element('clear-search').addEventListener('click', () => {
    element('search').value = '';
    refresh();
  });
  element('card-close').addEventListener('click', closeCard);
  refresh();
  window.searchHarness = {
    jumpTo(centre) {
      state.map.easeTo({center: centre, zoom: 17});
      refresh();
    },
    setPlaces(places) {
      state.places = places;
      state.markerKeys = markerKeys(state.places);
      refresh();
    },
    setCanonicalSearchEntities({addressedEntities, streets}) {
      state.addressedEntities = addressedEntities;
      state.streets = streets;
      refresh();
    },
    setCategory(value) {
      state.category = value;
      refresh();
    },
    setOrigin(origin) {
      state.origin = origin;
      refresh();
    },
    clearOrigin() {
      state.origin = null;
      refresh();
    },
    choose(id) {
      chooseResult(state.results.find(result => String(result.id) === id));
    },
    closeCard,
    snapshot
  };
}
