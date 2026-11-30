// Green search highlights live in the public app, not in shared cartography. Places use their own point source;
// buildings and addresses filter the original footprint tiles so whole outlines are drawn at any zoom.
import {buildPlaceMarkers} from '@ivanov-gv/map-core';
import {featureCollection, SEARCH_HIGHLIGHT_COLOR} from '../shared/core.js';

const noFootprints = ['in', ['id'], ['literal', []]];
const noStreetNames = ['in', ['get', 'name'], ['literal', []]];
const streetNameFilter = names => ['in', ['get', 'name'], ['literal', names]];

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

export class SearchHighlights {
  constructor(map) {
    this.map = map;
    this.highlightKey = null;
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
    map.addLayer(
      {
        id: 'search-building-outline',
        type: 'line',
        source: 'basemap',
        'source-layer': 'buildings',
        filter: noFootprints,
        paint: {
          'line-color': SEARCH_HIGHLIGHT_COLOR,
          'line-width': 3
        },
        layout: {'line-join': 'round', 'line-cap': 'round'}
      },
      'road-labels'
    );
    // A street row has no footprint; filter the road tiles by the street names currently in the visible result set.
    map.addLayer(
      {
        id: 'search-street-outline',
        type: 'line',
        source: 'basemap',
        'source-layer': 'roads',
        filter: noStreetNames,
        paint: {
          'line-color': SEARCH_HIGHLIGHT_COLOR,
          'line-width': 4
        },
        layout: {'line-join': 'round', 'line-cap': 'round'}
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
    const footprints = visibleResults
      .filter(result => result.kind === 'building' || result.kind === 'address')
      .map(result => result.footprintIndex);
    const streetNames = [
      ...new Set(visibleResults.filter(result => result.kind === 'street').map(result => result.streetName))
    ];
    this.map.setFilter('search-building-outline', ['in', ['id'], ['literal', footprints]]);
    this.map.setFilter('search-street-outline', streetNameFilter(streetNames));
  }

  clear() {
    if (this.map.getLayoutProperty('search-result-places', 'visibility') !== 'none')
      this.map.setLayoutProperty('search-result-places', 'visibility', 'none');
    this.update([]);
  }
}
