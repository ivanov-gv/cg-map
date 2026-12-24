// Runs navigation along the planned route: it connects GPS fixes, the route card and the follow camera. Nothing it
// learns about the journey is stored, and it never asks for a new route on its own.
import {createElement, elementById} from '../shared/dom.js';
import {hasUsablePosition} from '../shared/status-messages.js';
import {NAVIGATION_PHASE, NavigationSession} from './navigation-session.js';
import {navigationText} from './navigation-text.js';
import {ScreenWakeLock} from './screen-wake-lock.js';

// A faster way to travel needs to see further ahead.
const zoomByLegKind = {walk: 18, car: 16.5, bus: 16};

// A live region is read again whenever it is written, even with the same text.
function writeLiveText(elementId, text) {
  const element = elementById(elementId);
  if (element.textContent !== text) element.textContent = text;
}

export class Navigation {
  #context;
  #session = null;
  #isReplanning = false;
  #replanMessage = '';
  #screenWakeLock = new ScreenWakeLock();

  constructor(context) {
    this.#context = context;
    elementById('start-navigation').addEventListener('click', () => this.start());
    elementById('end-navigation').addEventListener('click', () => this.#endOrFinish());
    elementById('replan-route').addEventListener('click', () => this.#replan());
  }

  get isActive() {
    return this.#session !== null;
  }

  // Requires a rendered route. The route stays exactly as planned until the person asks for another.
  start() {
    this.#context.planner().isRouteInUse = true;
    this.#followRoute();
    this.#showNavigation(true);
    this.#context.interface().setNavigating(true);
    this.#context.locationControls.startRouteFollowing(() => this.#routeView());
    this.#screenWakeLock.request();
    elementById('end-navigation').focus({preventScroll: true});
  }

  // Returns to the plan, with the same route still on the map.
  stop() {
    if (!this.isActive) return;
    const mapDirection = this.#leaveNavigation();
    this.#context.planner().frameRoute(undefined, mapDirection);
    elementById('start-navigation').focus({preventScroll: true});
  }

  positionChanged(snapshot) {
    if (!this.isActive) return;
    this.#session.update(snapshot);
    this.#context.planner().showPassedPart(this.#session.passedMetres);
    // An old failure must not greet someone who leaves the route again later.
    const isOffRoute = this.#session.status.phase === NAVIGATION_PHASE.OFF_ROUTE;
    if (!isOffRoute && !this.#isReplanning) this.#replanMessage = '';
    this.#render(snapshot);
  }

  #followRoute() {
    const guidance = this.#context.planner().guidance();
    this.#session = new NavigationSession(guidance);
    this.#replanMessage = '';
    elementById('navigation-steps').replaceChildren(
      ...guidance.steps.map(step => createElement('li', step.instruction))
    );
    this.positionChanged(this.#context.locationControls.snapshot);
  }

  // Returns the direction the map had before navigation turned it.
  #leaveNavigation() {
    this.#session = null;
    this.#isReplanning = false;
    this.#context.planner().cancelRequest();
    this.#context.planner().isRouteInUse = false;
    this.#context.planner().showPassedPart(0);
    this.#showNavigation(false);
    this.#screenWakeLock.release();
    // Following ends first: history counts it as a step of its own once the card is a plan again.
    const mapDirection = this.#context.locationControls.stopRouteFollowing();
    this.#context.interface().setNavigating(false);
    return mapDirection;
  }

  // Arrival is only a suggestion until the person confirms it, and then the finished route is closed.
  #endOrFinish() {
    if (this.#session.status.phase !== NAVIGATION_PHASE.ARRIVED) {
      this.stop();
      return;
    }
    const mapDirection = this.#leaveNavigation();
    this.#context.locationControls.turnMap(mapDirection);
    this.#context.onFinished();
  }

  // A new route starts from the current location and keeps the destination and the mode.
  async #replan() {
    const {state, fix} = this.#context.locationControls.snapshot;
    if (this.#isReplanning || !hasUsablePosition(state)) return;
    const session = this.#session;
    this.#isReplanning = true;
    this.#replanMessage = 'Finding a new route…';
    this.#render(this.#context.locationControls.snapshot);
    const start = this.#context.endpoints.locationEndpoint(fix.coordinates);
    const failureMessage = await this.#context.planner().replanFrom(start);
    // The person may have ended navigation while the request was running.
    if (this.#session !== session) return;
    this.#isReplanning = false;
    if (failureMessage) {
      this.#replanMessage = failureMessage;
      this.#render(this.#context.locationControls.snapshot);
      return;
    }
    this.#context.endpoints.replaceStart(start);
    this.#followRoute();
  }

  // Where the direction of movement is unknown, the view looks along the route.
  #routeView() {
    const {legKind, routeBearing} = this.#session.status;
    return {bearing: routeBearing, zoom: zoomByLegKind[legKind]};
  }

  #showNavigation(isNavigating) {
    for (const id of ['navigation', 'navigation-steps']) elementById(id).hidden = !isNavigating;
    for (const id of ['route-plan', 'route-modes', 'route-steps']) elementById(id).hidden = isNavigating;
    elementById('close-route').setAttribute('aria-label', isNavigating ? 'End navigation' : 'Close route');
  }

  #render(snapshot) {
    const {status} = this.#session;
    const {approach, instruction, progress} = navigationText(status, snapshot);
    const isOffRoute = status.phase === NAVIGATION_PHASE.OFF_ROUTE;
    elementById('navigation-distance').textContent = approach;
    writeLiveText('navigation-instruction', instruction);
    // Off the route this line says what to do and how a new route is going; otherwise it only counts down.
    elementById('navigation-progress').setAttribute('aria-live', isOffRoute ? 'polite' : 'off');
    writeLiveText('navigation-progress', (isOffRoute && this.#replanMessage) || progress);
    elementById('replan-route').hidden = !isOffRoute;
    elementById('replan-route').disabled = this.#isReplanning;
    elementById('end-navigation').textContent = status.phase === NAVIGATION_PHASE.ARRIVED ? 'Finish' : 'End';
    this.#renderSteps(status.nextStepIndex);
  }

  #renderSteps(nextStepIndex) {
    for (const [stepIndex, step] of [...elementById('navigation-steps').children].entries()) {
      step.classList.toggle('is-passed', stepIndex < nextStepIndex);
      if (stepIndex === nextStepIndex) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
    }
  }
}
