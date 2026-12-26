// Moves the camera with the position and decides which way the map faces. The third-person view and the orientation
// button turn the map only for a while, so this remembers the direction the map had without them, and gives it back.
import {DISCOVER_ZOOM, isNorthUpAndFlat} from '../shared/core.js';
import {FOLLOW_MODE} from './follow-mode.js';
import {ViewByHand} from './view-by-hand.js';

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
  #zoom = DISCOVER_ZOOM;
  // The way ahead. It is kept while the direction of movement is unknown, for example at a traffic light.
  #heading = 0;
  // Navigation knows more than the position does: which way the route runs here, and how close to look.
  #routeView = null;
  // Used in the third-person view only. Moving the map by hand ends centred following instead.
  #viewByHand;
  // What the orientation button gives back while the third-person view rests on another place.
  #restingDirection = null;

  constructor(context) {
    this.#context = context;
    this.#viewByHand = new ViewByHand(context);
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
  // True while the third-person view is on, but the map shows another place.
  get isResting() {
    return this.#viewByHand.isResting;
  }
  get isTurningWithPerson() {
    return this.isThirdPerson && !this.isResting;
  }

  // Starts a follow mode. The caller then shows the current fix, or the next one when there is none yet.
  start(mode) {
    this.#forgetViewByHand();
    this.#ownDirection = this.#flatOwnDirection();
    this.#releaseEmptyHold();
    this.#mode = mode;
    if (this.isThirdPerson) this.#lookAhead();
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
    this.release();
    return ownDirection;
  }

  // Ends following where the camera is, for example because the person moved the centred map themselves.
  release() {
    this.#mode = FOLLOW_MODE.NONE;
    this.#forgetViewByHand();
    this.#releaseEmptyHold();
  }

  // Ends following. The third-person view gives the map its own direction back, with the position in the middle unless
  // the person was looking at another place.
  stop(fix) {
    const {isThirdPerson, isResting} = this;
    this.release();
    if (!isThirdPerson) return;
    const position = fix && !isResting ? {center: fix.coordinates, offset: this.#context.mapOffset()} : {};
    this.ease({...position, ...(this.#isNorthUpHeld ? northUp : this.#ownDirection)});
  }

  // Shows a fix as the current mode frames it, unless the person is looking around. A glide lasts until the next fix;
  // without one the camera moves briskly.
  showFix(fix, glideMilliseconds = 0) {
    this.#noteHeading(fix);
    if (this.#viewByHand.isLeftAlone) return;
    // Constant speed joins one glide to the next; the default easing would slow down before every fix.
    const glide = glideMilliseconds ? {duration: glideMilliseconds, easing: progress => progress} : {};
    this.ease({center: fix.coordinates, ...this.#framing(), ...glide});
  }

  // Brings the map back to the position. The third-person view starts again as it looks when it is switched on, with
  // north up if the orientation button holds it.
  returnTo(fix) {
    this.#forgetViewByHand();
    if (this.isFollowing) {
      this.showFix(fix);
      return;
    }
    const zoom = Math.max(this.#map.getZoom(), DISCOVER_ZOOM);
    this.ease({center: fix.coordinates, zoom, offset: this.#context.mapOffset()});
  }

  // Turns the map north up, or back to the direction it had before. fix can be old, and is null when none is drawn.
  toggleNorthUp(fix) {
    // A map that still glides on from a fling has not told yet what it ends up showing, so it stops here.
    if (this.#viewByHand.isBeingMoved) this.#map.stop();
    if (this.isTurningWithPerson) {
      this.#toggleThirdPersonNorthUp(fix);
      return;
    }
    if (!this.#isNorthUpHeld) {
      const direction = this.#shownDirection();
      if (isNorthUpAndFlat(direction)) return;
      if (this.isResting) this.#restingDirection = direction;
      else this.#ownDirection = direction;
    }
    this.#isNorthUpHeld = !this.#isNorthUpHeld;
    this.#showDirection(fix);
  }

  // Anyone else's turn, by hand or to show a search result, makes the new direction the map's own, so there is nothing
  // to give back. The third-person view keeps a turn as part of its view, once the move is over.
  noteForeignTurn() {
    if (this.isTurningWithPerson) return;
    this.#isNorthUpHeld = false;
    if (this.isResting) this.#restingDirection = null;
    else this.#ownDirection = null;
  }

  // The third-person view stays on while someone else moves the map, by hand or to show a place.
  noteForeignMoveStart() {
    if (this.isThirdPerson) this.#viewByHand.noteMoveStart();
  }

  // The move was not one after all, only a resize.
  forgetForeignMove() {
    this.#viewByHand.forgetMove();
  }

  // move tells whether a hand moved the map, where the position is drawn, and whether it is still in view.
  noteForeignMoveEnd(move) {
    const isTurned = this.#viewByHand.noteMoveEnd(move);
    // Back at the position the map turns with the person again.
    if (!this.isResting) this.#restingDirection = null;
    if (!isTurned) return;
    const isHoldOver = this.#isNorthUpHeld && this.#map.getBearing() !== 0;
    if (isHoldOver) this.#isNorthUpHeld = false;
    if (this.isResting) return;
    // North up is flat, and a hand that only turns such a map does not ask for a tilt.
    if (isHoldOver) this.#viewByHand.keepPitch(northUp.pitch);
    this.#viewByHand.keepTurn(this.#direction().bearing);
  }

  // Tags the move, so the location controls can tell it from a move that someone else made.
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

  // North up is for an overview, so it keeps the zoom. Turning back shows the view as it looks when it is switched on.
  #toggleThirdPersonNorthUp(fix) {
    this.#isNorthUpHeld = !this.#isNorthUpHeld;
    if (this.#isNorthUpHeld) this.#viewByHand.resetFraming();
    else this.#viewByHand.reset();
    this.#showDirection(fix);
  }

  #forgetViewByHand() {
    this.#viewByHand.reset();
    this.#restingDirection = null;
  }

  #currentDirection() {
    return {bearing: this.#map.getBearing(), pitch: this.#map.getPitch()};
  }

  // A map whose own direction is north up has nothing to give back.
  #releaseEmptyHold() {
    if (this.#ownDirection && isNorthUpAndFlat(this.#ownDirection)) this.#isNorthUpHeld = false;
  }

  // The direction on screen, or the one the map is still turning to.
  #shownDirection() {
    const givenBack = this.isResting ? this.#restingDirection : this.#ownDirection;
    const isTurningToIt = this.#mode === FOLLOW_MODE.CENTRED || this.#map.isMoving();
    return (isTurningToIt ? givenBack : null) ?? this.#currentDirection();
  }

  // Following and the route plan are flat, whatever tilt the map had before.
  #flatOwnDirection() {
    const {bearing} = this.#ownDirection ?? this.#currentDirection();
    return {bearing, pitch: 0};
  }

  // Without following, or while it rests, the map turns where it is: the position may be far from what the person looks at.
  #showDirection(fix) {
    if (fix && this.isFollowing && !this.isResting) this.showFix(fix);
    else this.ease(this.#direction());
  }

  #direction() {
    if (this.#isNorthUpHeld) return northUp;
    if (!this.isThirdPerson) return this.#ownDirection;
    return this.#restingDirection ?? {bearing: this.#heading, pitch: thirdPersonTiltDegrees};
  }

  #noteHeading(fix) {
    this.#heading = fix.heading ?? this.#routeView?.().bearing ?? this.#heading;
  }

  // Every follow move names the whole view. A move without a direction or zoom would stop a turn that is under way.
  #framing() {
    const isLookingAhead = this.isThirdPerson && !this.#isNorthUpHeld;
    const routeZoom = this.isThirdPerson ? this.#routeView?.().zoom : undefined;
    return this.#viewByHand.applyTo({
      ...this.#direction(),
      zoom: routeZoom ?? this.#zoom,
      offset: isLookingAhead
        ? thirdPersonOffset(this.#context.mapArea(), this.#context.mapSize())
        : this.#context.mapOffset()
    });
  }
}
