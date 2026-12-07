// Green search highlights are Web interaction layers. Building polygons and address points filter the canonical tile
// source by entityId; places use their own point source.
import {buildPlaceMarkers} from '@ivanov-gv/map-core';
import {featureCollection, SEARCH_HIGHLIGHT_COLOR} from '../shared/core.js';

const noStreetEntityIds = ['in', ['get', 'streetEntityId'], ['literal', []]];
const streetEntityFilter = entityIds => ['in', ['get', 'streetEntityId'], ['literal', entityIds]];
const noAddressedEntityIds = ['in', ['get', 'entityId'], ['literal', []]];
const addressedEntityFilter = entityIds => ['in', ['get', 'entityId'], ['literal', entityIds]];

// One marker per result location, carrying every matching listing at that point. The highest band already holds all
// members at a shared location, so it gives the icon and activeIds without any level's zoom threshold.
export function searchResultMarkerData(places, markerKeysById) {
  const bands = buildPlaceMarkers(places, markerKeysById);
  const byMarkerKey = new Map();
  for (const marker of bands) {
    const markerKey = marker.properties.markerKey;
    const chosen = byMarkerKey.get(markerKey);
    if (!chosen || marker.properties.start > chosen.properties.start) byMarkerKey.set(markerKey, marker);
  }
  return featureCollection(
    [...byMarkerKey.values()].map(marker => ({
      type: 'Feature',
      geometry: marker.geometry,
      properties: {
        markerKey: marker.properties.markerKey,
        icon: marker.properties.icon,
        count: marker.properties.count,
        activeIds: marker.properties.activeIds
      }
    }))
  );
}

function searchResultLayer() {
  return {
    id: 'search-result-places',
    type: 'symbol',
    source: 'search-result-markers',
    layout: {
      'icon-image': ['get', 'icon'],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'text-field': ['get', 'count'],
      'text-font': ['Open Sans Semibold'],
      'text-size': 12,
      'text-allow-overlap': true,
      'text-ignore-placement': true,
      visibility: 'none'
    },
    paint: {'text-color': '#ffffff'}
  };
}

function requestedPlaceLayer() {
  return {
    id: 'search-place',
    type: 'symbol',
    source: 'requested-place',
    layout: {
      'icon-image': ['get', 'icon'],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'text-field': ['get', 'label'],
      'text-font': ['Open Sans Semibold'],
      'text-size': 12,
      'text-anchor': 'top',
      'text-offset': [0, 1.1],
      'text-optional': true
    },
    paint: {
      'text-color': '#304c3e',
      'text-halo-color': '#fffff9',
      'text-halo-width': 2
    }
  };
}

export class SearchHighlights {
  constructor(map) {
    this.map = map;
    this.highlightKey = null;
    map.addSource('search-result-markers', {
      type: 'geojson',
      data: featureCollection([])
    });
    map.addSource('requested-place', {
      type: 'geojson',
      data: featureCollection([])
    });
    // Search results are an interaction overlay: the canonical directory owns the ordinary place layers.
    map.addLayer(searchResultLayer(), 'road-labels');
    map.addLayer(requestedPlaceLayer(), 'road-labels');
    map.addSource('search-place-highlights', {
      type: 'geojson',
      data: featureCollection([])
    });
    map.addLayer(
      {
        id: 'search-place-rings',
        type: 'circle',
        source: 'search-place-highlights',
        paint: {
          'circle-radius': 15,
          'circle-color': SEARCH_HIGHLIGHT_COLOR,
          'circle-opacity': 0,
          'circle-stroke-color': SEARCH_HIGHLIGHT_COLOR,
          'circle-stroke-width': 3
        }
      },
      'road-labels'
    );
    // A street row filters visible road segments by their canonical street owner.
    map.addLayer(
      {
        id: 'search-street-outline',
        type: 'line',
        source: 'basemap',
        'source-layer': 'roads',
        filter: noStreetEntityIds,
        paint: {
          'line-color': SEARCH_HIGHLIGHT_COLOR,
          'line-width': 4
        },
        layout: {'line-join': 'round', 'line-cap': 'round'}
      },
      'road-labels'
    );
    map.addLayer(
      {
        id: 'search-building-outline',
        type: 'line',
        source: 'basemap',
        'source-layer': 'buildings',
        filter: noAddressedEntityIds,
        paint: {
          'line-color': SEARCH_HIGHLIGHT_COLOR,
          'line-width': 4
        },
        layout: {'line-join': 'round', 'line-cap': 'round'}
      },
      'road-labels'
    );
    map.addLayer(
      {
        id: 'search-address-outline',
        type: 'circle',
        source: 'basemap',
        'source-layer': 'buildings',
        filter: noAddressedEntityIds,
        paint: {
          'circle-radius': 15,
          'circle-color': SEARCH_HIGHLIGHT_COLOR,
          'circle-opacity': 0,
          'circle-stroke-color': SEARCH_HIGHLIGHT_COLOR,
          'circle-stroke-width': 3
        }
      },
      'road-labels'
    );
  }

  // One source update when the filter changes, never one per result or per camera move. An empty set hides the layer
  // until explicit results are shown again.
  setResultMarkers(data) {
    this.map.getSource('search-result-markers').setData(data);
    const visibility = data.features.length ? 'visible' : 'none';
    if (this.map.getLayoutProperty('search-result-places', 'visibility') !== visibility)
      this.map.setLayoutProperty('search-result-places', 'visibility', visibility);
  }

  // Every in-view place result has a drawn marker during an explicit filter, so its ring needs no rendered-feature
  // lookup. Shared locations get one ring. An unchanged set touches neither source during panning.
  update(visibleResults) {
    const highlightKey = visibleResults.map(result => result.id).join('|');
    if (highlightKey === this.highlightKey) return;
    this.highlightKey = highlightKey;
    const ringsByMarkerKey = new Map();
    for (const result of visibleResults) {
      if (result.kind !== 'place') continue;
      ringsByMarkerKey.set(result.markerKey, {
        type: 'Feature',
        properties: {markerKey: result.markerKey},
        geometry: {type: 'Point', coordinates: [...result.coordinates]}
      });
    }
    this.map.getSource('search-place-highlights').setData(featureCollection([...ringsByMarkerKey.values()]));
    const streetEntityIds = [
      ...new Set(visibleResults.filter(result => result.kind === 'street').map(result => result.entityId))
    ];
    this.map.setFilter('search-street-outline', streetEntityFilter(streetEntityIds));
    const addressedEntityIds = [
      ...new Set(
        visibleResults
          .filter(result => ['building', 'address'].includes(result.kind))
          .map(result => result.entityId)
      )
    ];
    const filter = addressedEntityFilter(addressedEntityIds);
    this.map.setFilter('search-building-outline', filter);
    this.map.setFilter('search-address-outline', filter);
  }

  clear() {
    if (this.map.getLayoutProperty('search-result-places', 'visibility') !== 'none')
      this.map.setLayoutProperty('search-result-places', 'visibility', 'none');
    this.update([]);
  }
}
