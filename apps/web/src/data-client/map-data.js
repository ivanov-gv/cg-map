import {archiveFilenamePattern} from '@ivanov-gv/map-core';

const dataDirectory = 'data/';
const catalogFilename = `${dataDirectory}map-catalog.json`;
const locateViewFilename = `${dataDirectory}locate-view.json`;
const mapMetadataFilename = `${dataDirectory}map.json`;
const visibilityConfigFilename = `${dataDirectory}place-visibility.json`;
const visibilityPolicyFilename = `${dataDirectory}place-visibility-policy.json`;
const transitRoutesFilename = `${dataDirectory}transit-routes.json`;
const transportStopsFilename = `${dataDirectory}transport-stops.geojson`;
const transitFailureMessage = 'Bus route data could not load. Download the map before using bus suggestions offline.';
const focusPaddingPixels = 48;
const maximumFocusZoom = 17;
let locationsByEntityId = new Map();
let stopsPromise;

function defaultBaseURL() {
  return globalThis.location?.href ?? 'http://localhost/';
}

// Fetches one pinned view with consistent status and JSON errors for its runtime caller.
async function loadJSON(filename, label, options = {}) {
  const {baseURL = defaultBaseURL(), request = fetch, signal, unavailableMessage} = options;
  const response = await request(new URL(filename, baseURL), {signal});
  if (!response.ok) throw new Error(unavailableMessage ?? `${label}: HTTP ${response.status}`);
  try {
    return await response.json();
  } catch (error) {
    throw new Error(`${label}: invalid JSON`, {cause: error});
  }
}

export function loadCatalog(options) {
  return loadJSON(catalogFilename, 'Map catalog', options);
}

export async function loadLocateView(options) {
  const view = await loadJSON(locateViewFilename, 'Locate view', options);
  locationsByEntityId = new Map(Object.entries(view.entities ?? {}));
  return view;
}

// Returns the pinned search position for an entity, or null when it has none.
export function locate(entityId) {
  return locationsByEntityId.get(String(entityId)) ?? null;
}

// Returns a MapLibre camera target, fitting owner bounds or zooming to a stored point.
export function focusFor(entityId) {
  const location = locate(entityId);
  if (!location) return null;
  if (location.bounds) return {bounds: location.bounds, padding: focusPaddingPixels, maxZoom: maximumFocusZoom};
  return {center: location.point, zoom: maximumFocusZoom};
}

export function visibilityConfig(options) {
  return loadJSON(visibilityConfigFilename, 'Place levels', options);
}

export function visibilityPolicy(options) {
  return loadJSON(visibilityPolicyFilename, 'Place visibility policy', options);
}

export async function mapAssets(options = {}) {
  const metadata = await loadJSON(mapMetadataFilename, 'Map metadata', options);
  const archive = metadata?.archive;
  const isCompleteArchive =
    archive &&
    archiveFilenamePattern.test(archive.file) &&
    Number.isSafeInteger(archive.bytes) &&
    /^[a-f0-9]{64}$/.test(archive.sha256);
  if (!isCompleteArchive) throw new Error('Map metadata is incomplete');
  const baseURL = options.baseURL ?? defaultBaseURL();
  return {archive, archiveURL: new URL(`${dataDirectory}${archive.file}`, baseURL).href};
}

export function stopsView(options) {
  if (!stopsPromise) {
    stopsPromise = loadJSON(transportStopsFilename, 'Bus stops', options).catch(error => {
      stopsPromise = null;
      throw error;
    });
  }
  return stopsPromise;
}

export async function transitView(options = {}) {
  const viewOptions = {...options, unavailableMessage: transitFailureMessage};
  const [routes, stops] = await Promise.all([
    loadJSON(transitRoutesFilename, 'Bus route data', viewOptions),
    stopsView(viewOptions)
  ]);
  return {routes, stops};
}
