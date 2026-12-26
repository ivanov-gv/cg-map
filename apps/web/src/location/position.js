import {
  classifyFix,
  accuracyCircle,
  POSITION_FRESH_MILLISECONDS,
  POSITION_TIMEOUT_MILLISECONDS
} from '../shared/core.js';
import {HeadingTracker} from './heading.js';

const positionColour = '#1f6fd1';
const stalePositionColour = '#7d8790';

// Current position for Discover (docs/ui-ux/user-stories/discover.md D-06). Coordinates stay in memory: the app never
// stores, caches or logs them, and sends one only as the start of a route the person asked for. The browser/OS location
// provider may use its own services.
export class PositionTracker {
  constructor({
    bounds,
    onChange,
    geolocation = globalThis.navigator?.geolocation,
    permissions = globalThis.navigator?.permissions,
    secure = globalThis.isSecureContext,
    now = Date.now,
    every = (callback, milliseconds) => setInterval(callback, milliseconds)
  }) {
    Object.assign(this, {bounds, onChange, geolocation, permissions, secure, now, every});
    this.fix = null;
    this.headings = new HeadingTracker();
    this.watchId = null;
    this.permission = 'unknown';
    this.state = 'idle';
    this.error = null;
    this.isPromptDismissed = false;
  }
  async start() {
    if (!this.secure) return this.set('insecure');
    if (!this.geolocation) return this.set('unsupported');
    const reevaluationIntervalMilliseconds = 5000;
    this.every(() => this.evaluate(), reevaluationIntervalMilliseconds);
    try {
      const status = await this.permissions?.query({name: 'geolocation'});
      if (status) {
        this.permission = status.state;
        status.addEventListener?.('change', () => {
          this.permission = status.state;
          if (status.state === 'denied') {
            this.stop();
            this.set('denied');
          } else if (status.state === 'granted' && this.watchId === null) this.watch();
        });
      }
    } catch (error) {
      console.warn('Permissions API unavailable; asking for location directly', error);
    }
    if (this.permission === 'denied') return this.set('denied');
    // Granted: no extra click. Prompt: the browser asks now; if it suppresses the prompt the visible action retries.
    this.watch();
  }
  watch() {
    this.stop();
    this.error = null;
    this.isPromptDismissed = false;
    this.set(this.permission === 'prompt' ? 'prompt' : 'acquiring');
    this.watchId = this.geolocation.watchPosition(
      position => this.update(position),
      error => this.fail(error),
      {
        enableHighAccuracy: true,
        timeout: POSITION_TIMEOUT_MILLISECONDS,
        maximumAge: POSITION_FRESH_MILLISECONDS
      }
    );
  }
  stop() {
    if (this.watchId !== null) this.geolocation.clearWatch(this.watchId);
    this.watchId = null;
  }
  retry() {
    if (this.secure && this.geolocation) this.watch();
  }
  update({coords, timestamp}) {
    if (![coords?.longitude, coords?.latitude, coords?.accuracy].every(Number.isFinite))
      return this.fail({code: 2, message: 'Invalid position'});
    const fix = {
      coordinates: [coords.longitude, coords.latitude],
      accuracy: coords.accuracy,
      timestamp: timestamp ?? this.now()
    };
    const heading = this.headings.update({...fix, heading: coords.heading, speed: coords.speed});
    this.fix = {...fix, heading};
    this.error = null;
    this.evaluate();
  }
  fail(error) {
    // Code 1 also covers a dismissed prompt; only a recorded browser block counts as denied (and gets no retry).
    if (error.code === 1) {
      this.stop();
      this.fix = null;
      // Mark a dismissed prompt so the UI can distinguish it from a pending one.
      if (this.permission !== 'denied') {
        this.isPromptDismissed = true;
      }
      return this.set(this.permission === 'denied' ? 'denied' : 'prompt');
    }
    // Keep a previous fix visible but let evaluate() mark it stale; without one, name the condition.
    this.error = error.code === 3 ? 'timeout' : 'unavailable';
    this.evaluate();
  }
  evaluate() {
    if (this.fix) return this.set(classifyFix(this.fix, this.now(), this.bounds));
    if (this.error) this.set(this.error);
  }
  set(state) {
    this.state = state;
    this.onChange?.(this.snapshot());
  }
  snapshot() {
    return {
      state: this.state,
      fix: this.fix ? {...this.fix, coordinates: [...this.fix.coordinates]} : null,
      age: this.fix ? this.now() - this.fix.timestamp : null,
      isPromptDismissed: this.isPromptDismissed,
      // An old fix keeps its own state, so this is the only sign that no newer one is coming.
      isUpdateFailing: this.error !== null
    };
  }
}

// An old position stays on the map, also while the browser looks for a new one.
export function isPositionDrawn({state, fix}) {
  return Boolean(fix) && state !== 'outside';
}

export function positionFeatures({state, fix}) {
  if (!isPositionDrawn({state, fix})) return {type: 'FeatureCollection', features: []};
  const displayState = ['live', 'approximate', 'stale'].includes(state) ? state : 'stale';
  const hasHeading = Number.isFinite(fix.heading) && displayState !== 'stale';
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: accuracyCircle(fix.coordinates, fix.accuracy),
        properties: {part: 'accuracy', state: displayState}
      },
      {
        type: 'Feature',
        geometry: {type: 'Point', coordinates: [...fix.coordinates]},
        properties: {part: 'position', state: displayState, ...(hasHeading ? {heading: fix.heading} : {})}
      }
    ]
  };
}

// Draws the arrow at twice its size for sharp edges on dense screens. The notch at its tail shows which end leads.
function registerPositionArrow(map) {
  const sizePixels = 88;
  const canvas = document.createElement('canvas');
  canvas.width = sizePixels;
  canvas.height = sizePixels;
  const context = canvas.getContext('2d');
  context.beginPath();
  context.moveTo(44, 8);
  context.lineTo(74, 76);
  context.lineTo(44, 62);
  context.lineTo(14, 76);
  context.closePath();
  context.lineJoin = 'round';
  context.lineWidth = 10;
  context.strokeStyle = '#ffffff';
  context.stroke();
  context.fillStyle = positionColour;
  context.fill();
  map.addImage('position-arrow', context.getImageData(0, 0, sizePixels, sizePixels), {pixelRatio: 2});
}

export function installPositionLayers(map) {
  map.addSource('position', {type: 'geojson', data: positionFeatures({})});
  registerPositionArrow(map);
  const stale = ['==', ['get', 'state'], 'stale'];
  map.addLayer({
    id: 'position-accuracy',
    type: 'fill',
    source: 'position',
    filter: ['==', ['get', 'part'], 'accuracy'],
    paint: {'fill-color': ['case', stale, stalePositionColour, positionColour], 'fill-opacity': 0.1}
  });
  map.addLayer({
    id: 'position-accuracy-edge',
    type: 'line',
    source: 'position',
    filter: ['==', ['get', 'part'], 'accuracy'],
    paint: {'line-color': ['case', stale, stalePositionColour, positionColour], 'line-width': 1.5, 'line-opacity': 0.7}
  });
  map.addLayer({
    id: 'position-dot',
    type: 'circle',
    source: 'position',
    filter: ['all', ['==', ['get', 'part'], 'position'], ['!', ['has', 'heading']]],
    paint: {
      'circle-radius': 8,
      'circle-color': ['case', stale, stalePositionColour, positionColour],
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 3
    }
  });
  // Lies flat on the ground and turns with the map, so it points along the street in every camera angle.
  map.addLayer({
    id: 'position-arrow',
    type: 'symbol',
    source: 'position',
    filter: ['has', 'heading'],
    layout: {
      'icon-image': 'position-arrow',
      'icon-rotate': ['get', 'heading'],
      'icon-rotation-alignment': 'map',
      'icon-pitch-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true
    }
  });
}
