// Owns where a route starts and ends. A destination chosen first starts from the current location, which may still have
// to be found. Coordinates of the person stay in memory here and are never stored.
import {elementById} from '../shared/dom.js';
import {BLOCKED_POSITION_STATES, FAILED_POSITION_STATES, hasUsablePosition} from '../shared/status-messages.js';

const currentLocationName = 'Your location';

export class RouteEndpoints {
  #context;
  #from = null;
  #to = null;
  #isWaitingForLocation = false;
  // The start is where the person was, not a place they chose, so the next destination starts from a newer location.
  #isFromLocation = false;

  constructor(context) {
    this.#context = context;
  }

  get endpoints() {
    return {from: this.#from, to: this.#to};
  }

  get isEmpty() {
    return !this.#from && !this.#to;
  }

  set(role, {name, coordinates}) {
    const endpoint = {name, coordinates: [...coordinates]};
    this.#isWaitingForLocation = false;
    if (role === 'from') {
      this.#from = endpoint;
      this.#isFromLocation = false;
    } else {
      this.#to = endpoint;
      if (!this.#from || this.#isFromLocation) this.#startFromCurrentLocation();
    }
    this.#publish();
  }

  #startFromCurrentLocation() {
    this.#from = null;
    const snapshot = this.#context.position();
    this.#useLocation(snapshot);
    if (this.#from || BLOCKED_POSITION_STATES.includes(snapshot.state)) return;
    this.#isWaitingForLocation = true;
    this.#context.requestPosition();
  }

  // Shows the current location as the start of a route that was already planned from it, without another calculation.
  replaceStart(locationEndpoint) {
    this.#from = structuredClone(locationEndpoint);
    this.#isFromLocation = true;
    this.#render();
  }

  locationEndpoint(coordinates) {
    return {name: currentLocationName, coordinates: [...coordinates]};
  }

  clear() {
    this.#from = null;
    this.#to = null;
    this.#isWaitingForLocation = false;
    this.#publish();
  }

  // Location updates arrive all the time; only a destination that still waits for its start uses one.
  positionChanged(snapshot) {
    if (!this.#isWaitingForLocation) return;
    this.#useLocation(snapshot);
    const {state, isPromptDismissed, isUpdateFailing} = snapshot;
    const hasFailed = FAILED_POSITION_STATES.includes(state) || isPromptDismissed || isUpdateFailing;
    if (!this.#from && !hasFailed) return;
    this.#isWaitingForLocation = false;
    this.#publish();
  }

  #useLocation({state, fix}) {
    if (!hasUsablePosition(state) || !fix) return;
    this.#from = this.locationEndpoint(fix.coordinates);
    this.#isFromLocation = true;
  }

  #publish() {
    this.#render();
    this.#context.onChange(this.endpoints, this.#missingEndpointMessage());
  }

  #missingEndpointMessage() {
    if (this.#isWaitingForLocation) return 'Finding your location…';
    if (this.#to && !this.#from) return 'Choose a starting point';
    if (this.#from && !this.#to) return 'Choose a destination';
    return '';
  }

  #render() {
    const missingStart = this.#isWaitingForLocation ? 'Finding your location…' : 'Not chosen yet';
    elementById('route-from').textContent = this.#from?.name ?? missingStart;
    elementById('route-to').textContent = this.#to?.name ?? 'Not chosen yet';
    this.#context.showMarkers(this.endpoints);
  }
}
