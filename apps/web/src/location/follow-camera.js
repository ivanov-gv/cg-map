// Moves the camera with the position and decides which way the map faces. The third-person view and the orientation
// button turn the map only for a while, so this remembers the direction the map had without them, and gives it back.
import {DISCOVER_ZOOM, isNorthUpAndFlat} from '../shared/core.js';
import {FOLLOW_MODE} from './follow-mode.js';

const northUp = Object.freeze({bearing: 0, pitch: 0});
const thirdPersonTiltDegrees = 55;
// From behind and above, streets are readable only from close by.
const minimumThirdPersonZoom = 17;
// In the third-person view the position sits low on the free map, so most of the screen shows what is ahead.
const thirdPersonHeightRatio = 0.75;
const followDurationMilliseconds = 400;

// mapArea is the part of the map no panel covers, in map pixels; the offset is measured from the map's centre.
export function thirdPersonOffset({left, right, top, framingBottom}, {width, height}) {
  return [
    (left + right) / 2 - width / 2,
    top + (framingBottom - top) * thirdPersonHeightRatio - height / 2
  ];
}

export class FollowCamera {
  #context;
  #mode = FOLLOW_MODE.NONE;
  #isNorthUpHeld = false;
  // The direction the map has when neither the third-person view nor the orientation button turns it. Null while the
  // map simply stays as the person left it.
  #ownDirection = null;
  // False from the start of the third-person view until something else turns the map, even after the person moved it.
  #isShowingOwnDirection = true;
  // What the orientation button gives back while nothing is followed. It differs from the map's own direction when the
  // person moved the map away in the third-person view, which leaves it turned.
  #directionBeforeNorthUp = northUp;
  #zoom = DISCOVER_ZOOM;
  // The way ahead. It is kept while the direction of movement is unknown, for example at a traffic light.
  #heading = 0;
  // Navigation knows more than the position does: which way the route runs here, and how close to look.
  #routeView = null;

  constructor(context) {
    this.#context = context;
  }

  get #map() {
    return this.#context.map();
  }
  get mode() {
    return this.#mode;
  }
  get isFollowing() {
    return this.#mode !== FOLLOW_MODE.NONE;
  }
  get isThirdPerson() {
    return this.#mode === FOLLOW_MODE.THIRD_PERSON;
  }
  get isFollowingRoute() {
    return this.#routeView !== null;
  }
  // True after the orientation button turned the map north up, until it or the person turns the map again.
  get isNorthUpHeld() {
    return this.#isNorthUpHeld;
  }

  // Starts a follow mode. The caller then shows the current fix, or the next one when there is none yet.
  start(mode) {
    this.#ownDirection = this.#flatOwnDirection();
    this.#releaseEmptyHold();
    this.#mode = mode;
    if (this.isThirdPerson) this.#lookAhead();
    this.#isShowingOwnDirection = !this.isThirdPerson;
    const minimumZoom = this.isThirdPerson ? minimumThirdPersonZoom : DISCOVER_ZOOM;
    this.#zoom = Math.max(this.#map.getZoom(), minimumZoom);
  }

  // Follows a route in the third-person view. routeView() returns the route's bearing and the zoom that suits it here.
  startRoute(routeView) {
    this.#routeView = routeView;
    this.start(FOLLOW_MODE.THIRD_PERSON);
  }

  // Ends following a route without moving the camera, and returns the direction the map had before the route turned it.
  endRoute() {
    const ownDirection = this.#flatOwnDirection();
    this.#routeView = null;
    this.#isNorthUpHeld = false;
    this.#ownDirection = null;
    this.#isShowingOwnDirection = true;
    this.pause();
    return ownDirection;
  }

  // Ends following where the camera is, because the person moved the map themselves.
  pause() {
    this.#mode = FOLLOW_MODE.NONE;
    if (!this.#isNorthUpHeld) return;
    // The direction of travel is no longer on screen, so only the map's own direction is left to give back.
    this.#isShowingOwnDirection = true;
    this.#directionBeforeNorthUp = this.#ownDirection;
    this.#releaseEmptyHold();
  }

  // Ends following. The third-person view gives the map its own direction back, with the position in the middle.
  stop(fix) {
    const wasThirdPerson = this.isThirdPerson;
    this.pause();
    this.#isShowingOwnDirection = true;
    if (!wasThirdPerson) return;
    const position = fix ? {center: fix.coordinates, offset: this.#context.mapOffset()} : {};
    this.ease({...position, ...(this.#isNorthUpHeld ? northUp : this.#ownDirection)});
  }

  // Shows a fix as the current mode frames it. A glide lasts until the next fix; without one the camera moves briskly.
  showFix(fix, glideMilliseconds = 0) {
    // Constant speed joins one glide to the next; the default easing would slow down before every fix.
    const glide = glideMilliseconds ? {duration: glideMilliseconds, easing: progress => progress} : {};
    this.ease({center: fix.coordinates, ...this.#framing(fix), ...glide});
  }

  // Turns the map north up, or back to the direction it had before. fix is null without a usable position.
  toggleNorthUp(fix) {
    if (this.#isNorthUpHeld) {
      this.#isNorthUpHeld = false;
      this.#showDirection(fix);
      return;
    }
    const direction = this.#shownDirection();
    if (!this.isThirdPerson && isNorthUpAndFlat(direction)) return;
    if (this.#isShowingOwnDirection) this.#ownDirection = direction;
    this.#directionBeforeNorthUp = direction;
    this.#isNorthUpHeld = true;
    this.#showDirection(fix);
  }

  // Anyone else's turn, by hand or to show a search result, makes the new direction the map's own, so there is nothing
  // to give back. Turning a map that the third-person view left turned does not: a pinch easily turns it a little, and
  // the direction before it still counts.
  noteForeignTurn() {
    this.#isNorthUpHeld = false;
    if (this.#isShowingOwnDirection) this.#ownDirection = null;
  }

  // Tags the move, so the location controls can tell it from a move that ends following.
  ease(camera) {
    const duration = this.#context.prefersReducedMotion ? 0 : (camera.duration ?? followDurationMilliseconds);
    this.#map.easeTo({...camera, duration}, {isLocationFollowMove: true});
  }

  // The third-person view shows the way ahead, whatever the map showed before. Leaving it returns to what was on screen,
  // and that is north up when the orientation button held it.
  #lookAhead() {
    if (this.#isNorthUpHeld) this.#ownDirection = northUp;
    this.#isNorthUpHeld = false;
    this.#heading = this.#map.getBearing();
  }

  #currentDirection() {
    return {bearing: this.#map.getBearing(), pitch: this.#map.getPitch()};
  }

  // A map whose own direction is north up has nothing to give back, so the orientation button does not stay filled.
  #releaseEmptyHold() {
    if (isNorthUpAndFlat(this.#ownDirection)) this.#isNorthUpHeld = false;
  }

  // The direction on screen, or the one the map is still turning to.
  #shownDirection() {
    const isTurningToOwnDirection = this.#isShowingOwnDirection && (this.isFollowing || this.#map.isMoving());
    return (isTurningToOwnDirection ? this.#ownDirection : null) ?? this.#currentDirection();
  }

  // Following and the route plan are flat, whatever tilt the map had before.
  #flatOwnDirection() {
    const {bearing} = this.#ownDirection ?? this.#currentDirection();
    return {bearing, pitch: 0};
  }

  // Without following, the map turns where it is: the position may be far from what the person looks at.
  #showDirection(fix) {
    if (fix && this.isFollowing) this.showFix(fix);
    else this.ease(this.#direction());
  }

  #direction() {
    if (this.#isNorthUpHeld) return northUp;
    if (this.isThirdPerson) return {bearing: this.#heading, pitch: thirdPersonTiltDegrees};
    return this.isFollowing ? this.#ownDirection : this.#directionBeforeNorthUp;
  }

  // Every follow move names the whole view. A move without a direction or zoom would stop a turn that is under way.
  #framing(fix) {
    const routeView = this.isThirdPerson ? this.#routeView?.() : null;
    this.#heading = fix.heading ?? routeView?.bearing ?? this.#heading;
    const isLookingAhead = this.isThirdPerson && !this.#isNorthUpHeld;
    return {
      ...this.#direction(),
      zoom: routeView?.zoom ?? this.#zoom,
      offset: isLookingAhead
        ? thirdPersonOffset(this.#context.mapArea(), this.#context.mapSize())
        : this.#context.mapOffset()
    };
  }
}
