import {createMap} from '@ivanov-gv/map-core';
import {DEFAULT_CENTER, DISCOVER_ZOOM} from '../shared/core.js';

const buildingNumberSourceId = 'building-number-labels';

// Creates the single public map with the default camera and no built-in attribution control.
export function createPublicMap({engine, basemapURL, assetBaseURL}) {
  const mapEngine = {
    ...engine,
    Map: class extends engine.Map {
      constructor(options) {
        const style = {
          ...options.style,
          sources: {
            ...options.style.sources,
            [buildingNumberSourceId]: {...options.style.sources.basemap}
          },
          layers: options.style.layers.map(layer =>
            layer.id === 'building-numbers' ? {...layer, source: buildingNumberSourceId} : layer
          )
        };
        super({...options, style});
      }
    }
  };
  return createMap({
    engine: mapEngine,
    container: 'map',
    basemapURL,
    assetBaseURL,
    options: {
      center: DEFAULT_CENTER,
      zoom: DISCOVER_ZOOM,
      attributionControl: false
    }
  });
}

// Exposes live app state to browser QA without copying or replacing the map instance.
// deviceClass is the shared cached class; flipDockScreen reports the Flip dock screen ('list', 'modes', or null).
export function installPublicMapDebug({
  debugTarget,
  mapState,
  getEndpoints,
  isOffline,
  getSelectedPlace,
  getPlaceCount,
  getSelectableLayers,
  isTransportEnabled,
  getDataMode,
  getPosition,
  getFocusZone
}) {
  debugTarget.kompasDebug = {
    get map() {
      return mapState.map;
    },
    get endpoints() {
      return structuredClone(getEndpoints());
    },
    get offline() {
      return isOffline();
    },
    get selected() {
      return getSelectedPlace();
    },
    get placeCount() {
      return getPlaceCount();
    },
    get selectableLayers() {
      return getSelectableLayers();
    },
    get satellite() {
      return mapState.isSatelliteVisible;
    },
    get transport() {
      return isTransportEnabled();
    },
    get dataMode() {
      return getDataMode();
    },
    get position() {
      return getPosition();
    },
    get focusZone() {
      return getFocusZone();
    },
    get explored() {
      return mapState.hasExploredMap;
    },
    get flipDockScreen() {
      return mapState.interface?.flipDockScreen ?? null;
    },
    get deviceClass() {
      return mapState.interface?.deviceClass ?? null;
    }
  };
}

// Adds the OSM credit below the scale bar because MapLibre inserts controls before existing controls.
export function installOsmCredit(map, documentObject) {
  map.addControl(
    {
      onAdd() {
        const wrapper = documentObject.createElement('div');
        wrapper.className = 'osm-credit-line';
        const link = documentObject.createElement('a');
        link.href = 'https://www.openstreetmap.org/copyright';
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'OpenStreetMap';
        wrapper.appendChild(link);
        return wrapper;
      },
      onRemove() {}
    },
    'bottom-left'
  );
}

// Installs the existing position badge as MapLibre's bottom-right control.
export function installPositionBadge(map, elementById) {
  map.addControl(
    {
      onAdd() {
        const control = elementById('position-badge');
        control.classList.add('maplibregl-ctrl', 'maplibregl-ctrl-group');
        return control;
      },
      onRemove() {
        elementById('position-badge')?.remove();
      }
    },
    'bottom-right'
  );
}

// App overlays need the local style, not a successful response from the optional server basemap.
export function registerMapStyleLoaded(map, installLayers, renderAttribution) {
  map.on('style.load', () => {
    installLayers();
    renderAttribution();
  });
}

// Replaces the loading indicator with a visible notice if the map is still not ready after 20 seconds.
export function warnAboutSlowStartup({mapState, elementById, notify}) {
  const startupTimeoutMilliseconds = 20000;
  setTimeout(() => {
    if (mapState.isMapReady) return;
    elementById('loading').hidden = true;
    notify('Map startup is taking longer than expected. Check your connection and try again.');
  }, startupTimeoutMilliseconds);
}