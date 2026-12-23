// The direction a person moves in, taken from GPS fixes. A stationary or uncertain fix has no direction: an arrow that
// points nowhere real is worse than a dot.
import {POSITION_APPROXIMATE_METRES} from '../shared/core.js';
import {bearingDegrees, distanceMetres} from '../shared/path-geometry.js';

// Below this speed the reported direction is noise.
const minimumMovingSpeedMetresPerSecond = 0.5;
// Two fixes closer than this, or than their accuracy, may be the same place.
const minimumMovementMetres = 8;
// A traffic light or a crossing keeps the last direction; a longer stop does not.
const headingLifetimeMilliseconds = 60000;
// The first fixes are often coarse. Movement is measured from a new place once a fix is this many times more accurate.
const betterStartRatio = 2;

export class HeadingTracker {
  #heading = null;
  #confirmedAtMilliseconds = 0;
  #movementStart = null;

  // Returns degrees clockwise from north, or null while the direction is not known.
  update({coordinates, accuracy, heading, speed, timestamp}) {
    const isStandingStill = Number.isFinite(speed) && speed < minimumMovingSpeedMetresPerSecond;
    const isReportedHeadingUsable =
      Number.isFinite(heading) && !isStandingStill && accuracy <= POSITION_APPROXIMATE_METRES;
    const place = {coordinates, accuracy};
    if (isReportedHeadingUsable) this.#confirm(heading, place, timestamp);
    else this.#updateFromMovement(place, timestamp);
    const isExpired = timestamp - this.#confirmedAtMilliseconds > headingLifetimeMilliseconds;
    if (isExpired) this.#heading = null;
    return this.#heading;
  }

  // Many devices report no direction, so it follows from the last place that was clearly somewhere else.
  #updateFromMovement(place, timestamp) {
    const start = this.#movementStart ?? place;
    const movementMetres = distanceMetres(start.coordinates, place.coordinates);
    const hasMoved = movementMetres >= Math.max(minimumMovementMetres, start.accuracy, place.accuracy);
    if (hasMoved) this.#confirm(bearingDegrees(start.coordinates, place.coordinates), place, timestamp);
    else this.#movementStart = place.accuracy * betterStartRatio <= start.accuracy ? place : start;
  }

  #confirm(heading, place, timestamp) {
    this.#heading = heading;
    this.#confirmedAtMilliseconds = timestamp;
    this.#movementStart = place;
  }
}
