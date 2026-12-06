import {RoutePlanner} from '__APP_BASE__routing/route-planner.js';

function createMap() {
  const sources = new Map();

  return {
    addSource(name, source) {
      sources.set(name, {
        data: source.data,
        setData(data) {
          this.data = structuredClone(data);
        }
      });
    },
    addLayer() {},
    getSource(name) {
      return sources.get(name);
    },
    resize() {},
    fitBounds() {}
  };
}

export function installRoutingHarness({transitRoutes, transitStops}) {
  const map = createMap();
  const transitRequests = [];
  const fetchImpl = async (url, options) => {
    if (!['data/transit-routes.json', 'data/transport-stops.geojson'].includes(url))
      throw new Error(`Unexpected transit request: ${url}`);
    transitRequests.push(url);
    options.signal?.throwIfAborted();
    return {ok: true, json: async () => structuredClone(url.endsWith('routes.json') ? transitRoutes : transitStops)};
  };
  const planner = new RoutePlanner(map, {fetchImpl});
  document.getElementById('route-endpoints').hidden = false;

  window.routingHarness = {
    setEndpoints(endpoints) {
      planner.setEndpoints(endpoints);
    },
    snapshot() {
      return {
        mode: planner.mode,
        endpoints: structuredClone(planner.endpoints),
        route: structuredClone(map.getSource('planned-route').data),
        transitRequests: [...transitRequests]
      };
    }
  };
}
