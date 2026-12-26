// Follows one route with GPS fixes: how far along it the person is, what comes next, and whether that can be trusted.
// Pure: no DOM, storage or network.
import {POSITION_APPROXIMATE_METRES} from '../shared/core.js';
import {hasUsablePosition} from '../shared/status-messages.js';
import {distanceMetres} from '../shared/path-geometry.js';
import {distanceToRouteMetres, matchFirstPosition, matchNextPosition, routeBearing} from './route-matching.js';

export const NAVIGATION_PHASE = Object.freeze({
  WAITING: 'waiting',
  FOLLOWING: 'following',
  LOST: 'lost',
  OFF_ROUTE: 'off-route',
  ARRIVED: 'arrived'
});

// One wrong fix must neither send a person off the route nor end the journey.
const fixesToLeaveRoute = 3;
const fixesToArrive = 2;
const arrivalMetres = 30;
// An action stays on screen until the person is clearly past it. A bus is boarded only once it drives away.
const passedMetresByAction = {board: 40};
const defaultPassedMetres = 12;

export class NavigationSession {
  #guidance;
  #phase = NAVIGATION_PHASE.WAITING;
  #matched = null;
  #passedMetres = 0;
  #lastTimestamp = null;
  #offRouteFixes = 0;
  #arrivalFixes = 0;
  #routeDistanceMetres = null;

  constructor(guidance) {
    this.#guidance = guidance;
  }

  // Call for every position change, including one without a fix. A finished journey stays finished.
  update({state, fix}) {
    if (this.#phase === NAVIGATION_PHASE.ARRIVED) return;
    if (!hasUsablePosition(state) || !fix) {
      // Progress waits for the next usable fix instead of guessing.
      if (this.#phase !== NAVIGATION_PHASE.WAITING) this.#phase = NAVIGATION_PHASE.LOST;
      return;
    }
    if (fix.timestamp === this.#lastTimestamp && this.#phase !== NAVIGATION_PHASE.LOST) return;
    this.#lastTimestamp = fix.timestamp;
    this.#followFix(fix);
  }

  get status() {
    const alongMetres = this.#matched?.alongMetres ?? 0;
    const nextStep = this.#nextStep(alongMetres);
    return {
      phase: this.#phase,
      alongMetres,
      remainingMetres: this.#guidance.path.lengthMetres - alongMetres,
      remainingSeconds: this.#remainingSeconds(alongMetres),
      nextStepIndex: this.#guidance.steps.indexOf(nextStep),
      nextStep,
      nextStepMetres: Math.max(0, nextStep.atMetres - alongMetres),
      hasBusAhead: this.#guidance.steps.some(step => step.action === 'board' && step.atMetres >= alongMetres),
      legKind: this.#legAhead(alongMetres).kind,
      routeBearing: routeBearing(this.#guidance, alongMetres),
      hasJoinedRoute: this.#matched !== null,
      routeDistanceMetres: this.#routeDistanceMetres,
      destinationGapMetres: this.#guidance.destinationGapMetres
    };
  }

  // How much of the route lies behind the person, up to the fix before the latest one: the arrow is still on its way
  // from there, and the route ahead of it must not look passed.
  get passedMetres() {
    return this.#passedMetres;
  }

  #followFix(fix) {
    // Someone who left the route may join it again anywhere, so their last movement no longer limits the match.
    const canContinue = this.#matched && this.#phase !== NAVIGATION_PHASE.OFF_ROUTE;
    const match = canContinue
      ? matchNextPosition(this.#guidance, {
          coordinates: fix.coordinates,
          accuracyMetres: fix.accuracy,
          heading: fix.heading ?? null,
          previous: this.#matched
        })
      : this.#matchJoiningFix(fix);
    if (match) this.#continueAt(match, fix);
    else this.#countOffRouteFix(fix);
  }

  #matchJoiningFix(fix) {
    return matchFirstPosition(this.#guidance, {
      coordinates: fix.coordinates,
      accuracyMetres: fix.accuracy,
      passedMetres: this.#matched?.alongMetres
    });
  }

  #continueAt(match, fix) {
    const previousMetres = this.#matched?.alongMetres ?? match.alongMetres;
    this.#passedMetres = Math.min(previousMetres, match.alongMetres);
    this.#matched = {alongMetres: match.alongMetres, coordinates: fix.coordinates};
    this.#phase = NAVIGATION_PHASE.FOLLOWING;
    this.#offRouteFixes = 0;
    this.#routeDistanceMetres = null;
    this.#arrivalFixes = this.#isAtEnd(match, fix) ? this.#arrivalFixes + 1 : 0;
    if (this.#arrivalFixes >= fixesToArrive) this.#phase = NAVIGATION_PHASE.ARRIVED;
  }

  // The route position alone is not enough: it can lie at the end while the person is still far to the side of it. The
  // last turn or stop has to be reached too, because arriving ends the instructions.
  #isAtEnd({alongMetres}, {coordinates, accuracy}) {
    if (accuracy > POSITION_APPROXIMATE_METRES) return false;
    const {path, steps} = this.#guidance;
    const lastActionMetres = steps.at(-2)?.atMetres ?? 0;
    const endDistanceMetres = distanceMetres(coordinates, path.coordinates.at(-1));
    const isOnLastPart = path.lengthMetres - alongMetres <= arrivalMetres && alongMetres >= lastActionMetres;
    return isOnLastPart && endDistanceMetres <= arrivalMetres + accuracy;
  }

  #countOffRouteFix(fix) {
    // An uncertain fix far from the line may still belong to someone on it.
    if (fix.accuracy > POSITION_APPROXIMATE_METRES) return;
    this.#arrivalFixes = 0;
    this.#offRouteFixes += 1;
    // Someone who has not reached the route yet cannot leave it, so there is nothing to doubt.
    if (this.#matched && this.#offRouteFixes < fixesToLeaveRoute) return;
    const rejoined = this.#matchJoiningFix(fix);
    if (rejoined) {
      // A shortcut or a skipped loop: the person is on the route, only further along than the history allowed.
      this.#continueAt(rejoined, fix);
      return;
    }
    this.#phase = NAVIGATION_PHASE.OFF_ROUTE;
    this.#routeDistanceMetres = distanceToRouteMetres(this.#guidance, fix.coordinates);
  }

  #nextStep(alongMetres) {
    if (this.#phase === NAVIGATION_PHASE.ARRIVED) return this.#guidance.steps.at(-1);
    const isAhead = ({action, atMetres}) =>
      atMetres + (passedMetresByAction[action] ?? defaultPassedMetres) > alongMetres;
    return this.#guidance.steps.find(isAhead) ?? this.#guidance.steps.at(-1);
  }

  #legAhead(alongMetres) {
    return this.#guidance.legs.find(leg => leg.endMetres > alongMetres) ?? this.#guidance.legs.at(-1);
  }

  // Assumes an even pace within a leg; a bus and a walk each keep their own.
  #remainingSeconds(alongMetres) {
    return this.#guidance.legs.reduce((totalSeconds, leg) => {
      const legMetres = leg.endMetres - leg.startMetres;
      const remainingMetres = leg.endMetres - Math.max(leg.startMetres, alongMetres);
      const remainingShare = legMetres > 0 ? Math.max(0, remainingMetres / legMetres) : 0;
      return totalSeconds + leg.durationSeconds * remainingShare;
    }, 0);
  }
}
