// Mounts LocationControls and PositionTracker against Web's real control markup and a deterministic map/provider fake.
import {LocationControls} from '__APP_BASE__location/location-controls.js';
import {installPositionLayers} from '__APP_BASE__location/position.js';

function createGeolocation() {
  const watchers = new Map();
  let nextWatchId = 0;

  return {
    api: {
      watchPosition(onSuccess, onError) {
        nextWatchId += 1;
        watchers.set(nextWatchId, {onSuccess, onError});
        return nextWatchId;
      },
      clearWatch(watchId) {
        watchers.delete(watchId);
      }
    },
    fail(error) {
      for (const watcher of [...watchers.values()]) watcher.onError(error);
    },
    setFix({latitude, longitude, accuracy, timestamp = Date.now()}) {
      const position = {coords: {latitude, longitude, accuracy}, timestamp};
      for (const watcher of [...watchers.values()]) watcher.onSuccess(position);
    }
  };
}

function createMap() {
  const sources = new Map();
  const camera = {center: [19.26, 42.437], zoom: 15, bearing: 0, pitch: 0};
  const cameraMoves = [];
  const map = {
    addSource(name, source) {
      sources.set(name, {
        data: source.data,
        setData(data) {
          this.data = data;
        }
      });
    },
    addLayer() {},
    addImage() {},
    getSource(name) {
      return sources.get(name) ?? null;
    },
    getZoom() {
      return camera.zoom;
    },
    getBearing() {
      return camera.bearing;
    },
    getPitch() {
      return camera.pitch;
    },
    getCenter() {
      const [lng, lat] = camera.center;
      return {lng, lat};
    },
    isMoving() {
      return false;
    },
    // Close enough to a real projection to tell a position on the screen from one far away.
    project([longitude, latitude]) {
      const pixelsPerDegree = (512 * 2 ** camera.zoom) / 360;
      const [centerLongitude, centerLatitude] = camera.center;
      return {
        x: innerWidth / 2 + (longitude - centerLongitude) * pixelsPerDegree,
        y: innerHeight / 2 - (latitude - centerLatitude) * pixelsPerDegree
      };
    },
    easeTo(options, metadata) {
      camera.center = [...options.center];
      camera.zoom = options.zoom;
      camera.bearing = options.bearing ?? camera.bearing;
      camera.pitch = options.pitch ?? camera.pitch;
      cameraMoves.push({center: [...options.center], metadata});
    }
  };

  return {map, camera, cameraMoves};
}

function installBrowserLocationApis(permissionStatus, geolocation) {
  const permissions = {
    async query({name}) {
      if (name !== 'geolocation') throw new Error(`Unexpected permission: ${name}`);
      return permissionStatus;
    }
  };
  Object.defineProperty(navigator, 'geolocation', {configurable: true, value: geolocation});
  Object.defineProperty(navigator, 'permissions', {configurable: true, value: permissions});
}

export function installLocationHarness({permission = 'granted', hasExploredMap = false} = {}) {
  const element = id => document.getElementById(id);
  const permissionStatus = {state: permission, addEventListener() {}};
  const geolocation = createGeolocation();
  const {map, camera, cameraMoves} = createMap();
  const state = {hasExploredMap, automaticCameraMoves: 0};
  // The fake sends fixes on demand; a real timer would replay the latest fix and mask a missing update.
  window.setInterval = () => 0;
  installBrowserLocationApis(permissionStatus, geolocation.api);

  const controls = new LocationControls({
    map: () => map,
    mapSize: () => ({width: innerWidth, height: innerHeight}),
    interface: () => ({
      close() {},
      mapOffset: () => [0, 0],
      mapArea: () => ({left: 0, right: innerWidth, top: 0, framingBottom: innerHeight}),
      isPointOnFreeMap: ({x, y}) => x >= 0 && x <= innerWidth && y >= 0 && y <= innerHeight
    }),
    hasExploredMap: () => state.hasExploredMap,
    onAutomaticCameraMove: () => {
      state.automaticCameraMoves += 1;
    },
    closeSelection() {},
    notify(message) {
      element('error-text').textContent = message;
      element('error').hidden = false;
    },
    prefersReducedMotion: true
  });

  element('position-action').addEventListener('click', () => controls.pressLocationButton());
  controls.start();
  installPositionLayers(map);
  controls.refresh();

  const harness = {
    isReady: () => controls.state !== 'idle',
    setFix: fix => geolocation.setFix(fix),
    fail: error => geolocation.fail(error),
    snapshot() {
      const positionSource = map.getSource('position');
      return {
        state: controls.state,
        isFollowing: controls.isFollowing,
        center: [...camera.center],
        isTilted: camera.pitch > 0,
        cameraMoves: structuredClone(cameraMoves),
        automaticCameraMoves: state.automaticCameraMoves,
        positionFeatures: positionSource.data.features.map(feature => ({
          part: feature.properties.part,
          state: feature.properties.state,
          geometryType: feature.geometry.type,
          coordinates: feature.geometry.type === 'Point' ? feature.geometry.coordinates : null
        }))
      };
    }
  };
  window.locationHarness = harness;
  return harness;
}