// Moves the shown position between two GPS fixes, so an arrow followed by the camera glides instead of jumping.
import {interpolateBearing} from '../shared/path-geometry.js';

function between(start, end, progress) {
  const [startLongitude, startLatitude] = start.coordinates;
  const [endLongitude, endLatitude] = end.coordinates;
  const hasBothHeadings = start.heading !== null && end.heading !== null;
  return {
    coordinates: [
      startLongitude + (endLongitude - startLongitude) * progress,
      startLatitude + (endLatitude - startLatitude) * progress
    ],
    heading: hasBothHeadings ? interpolateBearing(start.heading, end.heading, progress) : end.heading
  };
}

export class PositionMotion {
  #show;
  #requestFrame;
  #cancelFrame;
  #now;
  #shown = null;
  #frame = null;

  constructor({
    show,
    requestFrame = callback => requestAnimationFrame(callback),
    cancelFrame = frame => cancelAnimationFrame(frame),
    now = () => performance.now()
  }) {
    this.#show = show;
    this.#requestFrame = requestFrame;
    this.#cancelFrame = cancelFrame;
    this.#now = now;
  }

  // Where the position is drawn right now, or null without one.
  get shown() {
    return this.#shown;
  }

  // A zero duration shows the target at once. A new target starts from wherever the last one had reached.
  moveTo(target, durationMilliseconds) {
    this.#stop();
    const start = this.#shown;
    if (!start || durationMilliseconds <= 0) {
      this.#display(target);
      return;
    }
    const startedAtMilliseconds = this.#now();
    const advance = () => {
      const elapsedMilliseconds = this.#now() - startedAtMilliseconds;
      const progress = Math.min(1, elapsedMilliseconds / durationMilliseconds);
      this.#display(between(start, target, progress));
      this.#frame = progress < 1 ? this.#requestFrame(advance) : null;
    };
    this.#frame = this.#requestFrame(advance);
  }

  // The next target appears at once, for example after the position was lost.
  reset() {
    this.#stop();
    this.#shown = null;
  }

  #display(position) {
    this.#shown = position;
    this.#show(position);
  }

  #stop() {
    if (this.#frame !== null) this.#cancelFrame(this.#frame);
    this.#frame = null;
  }
}
