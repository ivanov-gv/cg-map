import {LiveStream} from './live-stream.js';
import {vehicleFeatures} from './live-vehicles.js';

const liveViewIntervalMilliseconds = 100;
const empty = () => ({type: 'FeatureCollection', features: []});

export function installTransport(map) {
  map.addSource('transport-stops', {type: 'geojson', data: empty()});
  map.addLayer({
    id: 'transport-stops',
    type: 'circle',
    source: 'transport-stops',
    minzoom: 13,
    layout: {visibility: 'none'},
    paint: {
      'circle-color': '#ffffff',
      'circle-radius': 5,
      'circle-stroke-color': '#195c9e',
      'circle-stroke-width': 2
    }
  });
  map.addLayer({
    id: 'transport-stop-names',
    type: 'symbol',
    source: 'transport-stops',
    minzoom: 16,
    layout: {
      visibility: 'none',
      'text-field': ['get', 'name'],
      'text-font': ['Open Sans Semibold'],
      'text-size': 11,
      'text-anchor': 'top',
      'text-offset': [0, 0.8],
      'text-max-width': 14
    },
    paint: {'text-color': '#195c9e', 'text-halo-color': '#ffffff', 'text-halo-width': 2}
  });
  map.addSource('transport', {type: 'geojson', data: empty()});
  map.addLayer({
    id: 'transport-buses',
    type: 'circle',
    source: 'transport',
    layout: {visibility: 'none'},
    paint: {
      'circle-radius': 11,
      'circle-color': '#1769aa',
      'circle-stroke-width': 2,
      'circle-stroke-color': '#ffffff'
    }
  });
  map.addLayer({
    id: 'transport-routes',
    type: 'symbol',
    source: 'transport',
    layout: {
      visibility: 'none',
      'text-field': ['get', 'line'],
      'text-font': ['Open Sans Semibold'],
      'text-size': 10,
      'text-allow-overlap': true,
      'text-ignore-placement': true
    },
    paint: {'text-color': '#ffffff', 'text-halo-color': '#1769aa', 'text-halo-width': 3}
  });
  map.addLayer({
    id: 'transport-bus-directions',
    type: 'symbol',
    source: 'transport',
    filter: ['has', 'bearing'],
    layout: {
      visibility: 'none',
      'text-field': '▲',
      'text-font': ['Open Sans Semibold'],
      'text-size': 9,
      'text-offset': [0, -1.5],
      'text-rotate': ['get', 'bearing'],
      'text-rotation-alignment': 'map',
      'text-allow-overlap': true,
      'text-ignore-placement': true
    },
    paint: {'text-color': '#ffd166', 'text-halo-color': '#17212b', 'text-halo-width': 1}
  });
}

// Owns live bus updates while the optional transport layer is enabled and the page is active.
export class LiveTransport {
  constructor(
    map,
    {
      streamFactory = options => new LiveStream(options),
      schedule = (...argumentsList) => setInterval(...argumentsList),
      cancel = timer => clearInterval(timer),
      now = Date.now
    } = {}
  ) {
    Object.assign(this, {map, streamFactory, schedule, cancel, now});
    this.source = map.getSource('transport');
    this.isEnabled = false;
    this.isPaused = false;
    this.generation = 0;
    this.latestState = null;
    this.stream = null;
    this.timer = null;
  }

  // Enable/disable the transport layers and their live bus updates.
  setEnabled(isEnabled) {
    this.isEnabled = isEnabled;
    this.setLayerVisibility(isEnabled);
    if (isEnabled) {
      this.resume();
      return;
    }
    this.isPaused = false;
    this.stop();
  }

  // Stop live updates while leaving enabled layer visibility unchanged.
  pause() {
    if (!this.isEnabled || this.isPaused) return;
    this.isPaused = true;
    this.stop();
  }

  // Resume live updates only when transport remains enabled.
  resume() {
    if (!this.isEnabled) return;
    this.isPaused = false;
    this.start();
  }

  // Start one stream and one fixed-rate map update timer.
  start() {
    if (this.stream) return;
    this.latestState = null;
    const generation = ++this.generation;
    this.stream = this.streamFactory({
      onState: state => {
        if (generation === this.generation) this.latestState = state;
      }
    });
    this.stream.start();
    this.timer = this.schedule(() => this.update(), liveViewIntervalMilliseconds);
  }

  // Stop the stream and timer and discard every bus position.
  stop() {
    this.generation++;
    if (this.timer !== null) {
      this.cancel(this.timer);
      this.timer = null;
    }
    this.stream?.stop();
    this.stream = null;
    this.latestState = null;
    this.source.setData(empty());
  }

  // Render the state at device time so expiry occurs between stream messages.
  update() {
    if (!this.isEnabled || this.isPaused) return;
    const features = vehicleFeatures(this.latestState, this.now());
    const featureCollection = {type: 'FeatureCollection', features};
    this.source.setData(featureCollection);
  }

  // Show or hide bus and stop interaction layers together.
  setLayerVisibility(isVisible) {
    const visibility = isVisible ? 'visible' : 'none';
    for (const layerId of [
      'transport-stops',
      'transport-stop-names',
      'transport-buses',
      'transport-routes',
      'transport-bus-directions'
    ]) {
      this.map.setLayoutProperty(layerId, 'visibility', visibility);
    }
  }
}
