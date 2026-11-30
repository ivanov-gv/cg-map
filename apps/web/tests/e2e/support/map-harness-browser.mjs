// Browser-side attribution harness. It mounts the real map and footer without starting app.js or full app startup.
import {renderAttributionWhenSourcesChange, renderMapAttribution} from '__APP_BASE__map/attribution.js';
import {createMap, setSatelliteVisible} from '__APP_BASE__map-core/index.js';
import {deviceClass, FLIP_MEDIA_QUERY, MOBILE_MEDIA_QUERY} from '__APP_BASE__shared/device-class.js';

const element = id => document.getElementById(id);

function syncDeviceClass() {
  document.body.dataset.device = deviceClass(matchMedia);
}

function trackDeviceClass() {
  syncDeviceClass();
  const flipQuery = matchMedia(FLIP_MEDIA_QUERY);
  const mobileQuery = matchMedia(MOBILE_MEDIA_QUERY);
  flipQuery.addEventListener('change', syncDeviceClass);
  mobileQuery.addEventListener('change', syncDeviceClass);
}

function trackFooterFit() {
  const container = document.getElementById('map-attribution');
  if (!container) return;
  if (typeof ResizeObserver === 'undefined') {
    window.addEventListener('resize', renderCurrentAttribution);
    return;
  }
  new ResizeObserver(renderCurrentAttribution).observe(container);
}

const mapState = {
  map: null,
  isSatelliteVisible: false,
  startupState: {build: {name: 'Kompas', version: '0.1.0', commit: 'test-commit'}},
  mapLoadPromise: null,
  mapLoadResolve: null
};

function renderCurrentAttribution() {
  if (!mapState.map) return;
  renderMapAttribution(mapState.map, mapState.startupState.build);
}

function installPositionBadge() {
  mapState.map.addControl(
    {
      onAdd() {
        const control = element('position-badge');
        control.classList.add('maplibregl-ctrl', 'maplibregl-ctrl-group');
        return control;
      },
      onRemove() {
        element('position-badge')?.remove();
      }
    },
    'bottom-right'
  );
}

export async function installMapHarness(options = {}) {
  // Setup device class tracking
  trackDeviceClass();
  trackFooterFit();

  // Create the map with minimal configuration
  mapState.startupState.build = options.build ?? mapState.startupState.build;
  mapState.isSatelliteVisible = options.satellite ?? false;

  // Fetch manifest to get archive path
  const manifestResponse = await fetch(new URL('data/manifest.json', location.href));
  const manifest = await manifestResponse.json();
  const archivePath = manifest.archive.path;
  const archiveURL = new URL(archivePath, location.href).href;

  // Register pmtiles protocol with the archive
  const archiveSource = {
    getKey: () => archiveURL,
    getBytes: async (offset, length) => {
      const response = await fetch(archiveURL, {
        headers: {Range: `bytes=${offset}-${offset + length - 1}`}
      });
      return {data: await response.arrayBuffer()};
    }
  };
  const protocol = new window.pmtiles.Protocol();
  protocol.add(new window.pmtiles.PMTiles(archiveSource));
  window.maplibregl.addProtocol('pmtiles', protocol.tile);

  // Initialize map with pmtiles basemap
  mapState.map = createMap({
    engine: window.maplibregl,
    container: 'map',
    basemapURL: 'pmtiles://' + archiveURL,
    assetBaseURL: location.href,
    options: {
      center: [19.2627, 42.4411],
      zoom: 16,
      attributionControl: false
    }
  });
  renderAttributionWhenSourcesChange(mapState.map, () => mapState.startupState.build);

  // Install position badge
  installPositionBadge();

  // Wait for map to load
  mapState.mapLoadPromise = new Promise(resolve => {
    mapState.mapLoadResolve = resolve;
  });
  mapState.map.on('load', () => {
    renderCurrentAttribution();
    // Enable layer toggles
    element('satellite-toggle').disabled = false;
    element('transport-toggle').disabled = false;
    if (mapState.mapLoadResolve) mapState.mapLoadResolve();
  });

  // Set up satellite toggle
  element('satellite-toggle')?.addEventListener('click', () => {
    if (!mapState.map) return;
    mapState.isSatelliteVisible = !mapState.isSatelliteVisible;
    setSatelliteVisible(mapState.map, mapState.isSatelliteVisible);
    element('satellite-toggle').setAttribute('aria-pressed', String(mapState.isSatelliteVisible));
    element('satellite-note').hidden = !mapState.isSatelliteVisible;
    renderCurrentAttribution();
  });

  // Set up transport toggle (no attribution change)
  element('transport-toggle')?.addEventListener('click', () => {
    const isEnabled = element('transport-toggle').getAttribute('aria-pressed') !== 'true';
    element('transport-toggle').setAttribute('aria-pressed', String(isEnabled));
    element('transport-info').hidden = !isEnabled;
    renderCurrentAttribution();
  });

  // Set up menu toggle to show dock footer
  element('menu-toggle')?.addEventListener('click', () => {
    const dockContent = element('dock-content');
    if (dockContent) {
      const shouldOpenDock = dockContent.hidden;
      dockContent.hidden = !shouldOpenDock;
      // The production interface uses this state to enable pointer input on the dock.
      document.body.dataset.view = shouldOpenDock ? 'dock' : 'closed';
    }
    // Force attribution re-render when menu toggles
    renderCurrentAttribution();
  });

  // Expose harness API
  window.mapHarness = {
    getMap: () => mapState.map,
    setBuild: build => {
      mapState.startupState.build = build;
      renderCurrentAttribution();
    },
    snapshot: () => {
      return {
        deviceClass: document.body.dataset.device,
        satellite: mapState.isSatelliteVisible,
        transport: element('transport-toggle')?.getAttribute('aria-pressed') === 'true'
      };
    },
    waitForMapLoad: () => mapState.mapLoadPromise
  };
}