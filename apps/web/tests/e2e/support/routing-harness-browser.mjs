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
    getBearing: () => 0,
    fitBounds() {}
  };
}

export function installRoutingHarness({transitRoutes, transitStops}) {
  const map = createMap();
  const transitRequests = [];
  const fetchImpl = async (_url, options) => {
    transitRequests.push(true);
    options.signal?.throwIfAborted();
    const data = transitRequests.length === 1 ? transitRoutes : transitStops;
    return {ok: true, json: async () => structuredClone(data)};
  };
  const planner = new RoutePlanner(map, {fetchImpl, framePadding: () => 0});
  document.getElementById('route-card').hidden = false;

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
