// Where the basemap comes from.
// server: the Kompas Go server's layer API (services/backend), which serves config.json {"api":"server"}.
// mock: the current static archive, for hosts without the server (GitHub Pages, make -C apps/web dev-mock).
//       The artifact ships config.json {"api":"mock"}; a host-provided "backendDomain" enables live buses.
// A ?api=server or ?api=mock query parameter overrides the host's choice.
export const DATA_MODES = ['server', 'mock'];

export function resolveDataMode(search, config) {
  const requested = new URLSearchParams(search).get('api');
  if (requested !== null) {
    if (!DATA_MODES.includes(requested))
      throw new Error(`Unknown data mode ?api=${requested}. Use ?api=server or ?api=mock.`);
    return requested;
  }
  // No config means a static host without one, or offline startup: use the bundled data.
  if (config === null) return 'mock';
  if (!DATA_MODES.includes(config?.api))
    throw new Error('Invalid config.json: "api" must be "server" or "mock".');
  return config.api;
}

const LIVE_STREAM_PATH = '/cgmap.live.v1.LiveService/Watch';

// Returns the HTTPS Watch URL for a bare hostname (case ignored), or null when the host config is absent or its
// domain is not a bare hostname.
export function resolveLiveStreamURL(config) {
  const backendDomain = config?.backendDomain;
  if (typeof backendDomain !== 'string') return null;

  try {
    const backendURL = new URL('https://' + backendDomain);
    const normalizedBackendDomain = backendDomain.toLowerCase();
    const isBareHostname = backendURL.host === normalizedBackendDomain && backendURL.port === '';
    if (!isBareHostname) return null;

    const liveStreamURL = new URL(LIVE_STREAM_PATH, backendURL);
    return liveStreamURL.href;
  } catch {
    return null;
  }
}

// base is the app's own URL; server API paths are relative so the app also works under a path prefix.
export function dataEndpoints(mode, base) {
  if (mode === 'server')
    return {layers: new URL('api/v1/layers', base).href};
  return {layers: null};
}

// MapLibre source URL for the basemap. A verified offline download always wins, so offline use
// never depends on the server.
export function basemapURL(endpoints, archiveURL, offline) {
  return endpoints.layers && !offline ? endpoints.layers : 'pmtiles://' + archiveURL;
}
