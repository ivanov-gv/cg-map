import {mapBounds} from '@ivanov-gv/map-core';
import {DISCOVER_ZOOM, distanceOrigin as fixDistanceOrigin, hasUsablePosition} from '../shared/core.js';
import {elementById} from '../shared/dom.js';
import {PositionTracker, isPositionDrawn, positionFeatures} from './position.js';
import {PositionMotion} from './position-motion.js';
import {FollowCamera} from './follow-camera.js';
import {FOLLOW_MODE, followButtonLabel, followIconId, nextFollowMode} from './follow-mode.js';
import {
  BLOCKED_POSITION_STATES,
  FAILED_POSITION_STATES,
  positionIndicator,
  positionMessage,
  positionStatusText
} from '../shared/status-messages.js';

const firstFixCameraDurationMilliseconds = 600;
// The third-person camera moves for as long as the next fix takes to arrive, so its movement never pauses.
const minimumGlideMilliseconds = 300;
const maximumGlideMilliseconds = 1500;

// Owns the in-memory fix, explicit location requests, first-fix recentering, and location following.
// Map exploration belongs to the app; its getter prevents a later fix from overriding a camera the person already moved.
export class LocationControls {
  #context;
  #snapshot = {state: 'idle', fix: null, age: null};
  #tracker = null;
  #isLocationRequested = false;
  #hasCenteredOnFix = false;
  #lastFollowedCoordinates = null;
  // Tracks a pending foreign move so a synchronous resize can cancel it.
  #hasPendingForeignMove = false;
  // True from a press that brings the map back until the map is there, so a second press already counts as being there.
  #isReturning = false;
  // True while an untagged move not made by hand is under way.
  #isAppMoveUnderWay = false;
  #hasPendingNorthUpToggle = false;
  #camera;
  #motion = new PositionMotion({show: position => this.#drawPosition(position)});
  #lastFixTimestamp = null;

  constructor(context) {
    this.#context = context;
    this.#camera = new FollowCamera({
      map: context.map,
      mapOffset: () => this.#interface.mapOffset(),
      mapArea: () => this.#interface.mapArea(),
      mapSize: context.mapSize,
      prefersReducedMotion: context.prefersReducedMotion
    });
  }
  get #map() {
    return this.#context.map();
  }
  get #interface() {
    return this.#context.interface();
  }
  get state() {
    return this.#snapshot.state;
  }
  get snapshot() {
    return this.#snapshot;
  }
  get distanceOrigin() {
    return fixDistanceOrigin(this.#snapshot);
  }
  get isFollowing() {
    return this.#camera.isFollowing;
  }
  // True also while the orientation button holds the third-person view north up.
  get isThirdPerson() {
    return this.#camera.isThirdPerson;
  }
  get isNorthUpHeld() {
    return this.#camera.isNorthUpHeld;
  }
  // False while the third-person view waits away from the position: the orientation button then turns the map in place.
  get isTurningWithPerson() {
    return this.#camera.isTurningWithPerson;
  }
  get #usableFix() {
    const {fix, state} = this.#snapshot;
    return fix && hasUsablePosition(state) ? fix : null;
  }
  // The fix drawn on the map. Unlike a usable one it can be old, for example in a tunnel.
  get #drawnFix() {
    return isPositionDrawn(this.#snapshot) ? this.#snapshot.fix : null;
  }
  // True when a press on the location button has to bring the map back before it changes anything. The centred view
  // cannot be away, because moving the map ends it.
  get #isMapAway() {
    const hasPlace = this.#drawnFix !== null && this.#motion.shown !== null;
    if (!hasPlace || this.#isReturning || this.#camera.mode === FOLLOW_MODE.CENTRED) return false;
    return this.#camera.isResting || !this.#isPositionInView();
  }
  // Turning without following names only bearing and pitch, which would cut an app flight or an unfollowed return
  // short; a follow move names the whole view and continues.
  get #shouldNorthUpWait() {
    return this.#isAppMoveUnderWay || (this.#isReturning && !this.isFollowing);
  }

  // Location starts independently of directory data and map loading, and cannot block either.
  start() {
    this.#tracker = new PositionTracker({bounds: mapBounds, onChange: snapshot => this.render(snapshot)});
    this.#tracker.start().catch(error => {
      console.error('Location setup failed', error);
      this.render({state: 'unavailable', fix: null, age: null});
    });
  }

  // Reapply the current fix after its map layers load or the default-view explanation changes.
  refresh() {
    this.render(this.#snapshot);
  }

  // D-06: every visible state names its location condition; no fix means the camera is a fallback view.
  render(snapshot) {
    const previousOrigin = this.distanceOrigin;
    const previousState = this.#snapshot.state;
    this.#snapshot = snapshot;
    const currentOrigin = this.distanceOrigin;
    const hasSameDistanceOrigin =
      previousOrigin === currentOrigin ||
      (Boolean(previousOrigin) &&
        Boolean(currentOrigin) &&
        previousOrigin[0] === currentOrigin[0] &&
        previousOrigin[1] === currentOrigin[1]);
    if (!hasSameDistanceOrigin) this.#context.onDistanceOriginChanged?.();
    this.#context.onPositionChanged?.(snapshot);
    const {state} = snapshot;
    // Stop following when the state makes it impossible to continue or the permission prompt was dismissed.
    if (this.isFollowing && this.#shouldStopFollowingFor(snapshot)) {
      this.#stopFollowingWithMessage(snapshot);
    } else if (this.isThirdPerson && !this.#camera.isFollowingRoute && this.#hasJustFailed(previousState, state)) {
      // The view stays on and waits. Navigation says so on its card; without a route nothing else would.
      this.#context.notify(positionMessage(snapshot));
      this.#isLocationRequested = false;
    }
    elementById('position-status').textContent = positionStatusText(snapshot, this.#context.hasExploredMap());
    elementById('position-badge').dataset.state = state;
    this.#renderFollowing();
    elementById('position-action').title = elementById('position-status').textContent;
    elementById('position-indicator').textContent = positionIndicator(state);
    if (this.#isLocationRequested && (FAILED_POSITION_STATES.includes(state) || snapshot.isPromptDismissed)) {
      this.#context.notify(positionMessage(snapshot));
      this.#isLocationRequested = false;
    }
    if (this.#isLocationRequested && state === 'stale' && snapshot.isUpdateFailing) {
      this.#context.notify('Location is not updating. Check device location settings and try again.');
      this.#isLocationRequested = false;
    }
    if (this.#map?.getSource('position')) this.#showOnMap(snapshot);
  }

  // Draws the position, then moves the camera when following, a request or the first fix calls for it.
  #showOnMap(snapshot) {
    const {state, fix} = snapshot;
    const isGliding = this.#camera.isThirdPerson && hasUsablePosition(state);
    const previousTimestamp = this.#lastFixTimestamp;
    this.#lastFixTimestamp = fix?.timestamp ?? null;
    // The tracker re-evaluates the same fix on a timer; that must not restart a glide already under way.
    if (isGliding && fix.timestamp === previousTimestamp) return;
    const glideMilliseconds = isGliding && previousTimestamp ? this.#glideDuration(fix.timestamp - previousTimestamp) : 0;
    if (fix) this.#motion.moveTo({coordinates: fix.coordinates, heading: fix.heading ?? null}, glideMilliseconds);
    else {
      this.#motion.reset();
      this.#map.getSource('position').setData(positionFeatures(snapshot));
    }
    // While following with a usable fix, keep the camera on every new fix.
    // Always return after this branch so the centre-once and requested branches never run during following.
    if (this.isFollowing && hasUsablePosition(state) && fix) {
      this.#isLocationRequested = false;
      if (this.#isNewFollowFix(fix)) this.#moveCameraToFix(fix, glideMilliseconds);
      return;
    }
    // Center once on the first usable fix, never after the person has started exploring.
    if (
      hasUsablePosition(state) &&
      ((!this.#hasCenteredOnFix && !this.#context.hasExploredMap()) || this.#isLocationRequested)
    ) {
      const offset = this.#isLocationRequested ? this.#interface.mapOffset() : [0, 0];
      this.#hasCenteredOnFix = true;
      this.#isLocationRequested = false;
      this.#context.onAutomaticCameraMove();
      this.#map.easeTo({
        center: fix.coordinates,
        zoom: Math.max(this.#map.getZoom(), DISCOVER_ZOOM),
        offset,
        duration: this.#context.prefersReducedMotion ? 0 : firstFixCameraDurationMilliseconds
      });
    }
  }

  // The motion supplies where the position is shown; its accuracy and state always come from the latest fix.
  #drawPosition({coordinates, heading}) {
    const {fix} = this.#snapshot;
    if (!fix) return;
    const shownSnapshot = {...this.#snapshot, fix: {...fix, coordinates, heading}};
    this.#map?.getSource('position')?.setData(positionFeatures(shownSnapshot));
  }

  // Only the third-person camera glides with the position. Everywhere else a new fix is shown at once.
  #glideDuration(fixIntervalMilliseconds) {
    if (this.#context.prefersReducedMotion) return 0;
    return Math.min(maximumGlideMilliseconds, Math.max(minimumGlideMilliseconds, fixIntervalMilliseconds));
  }

  // Shows the follow mode on the button: its fill and icon, and a label that also says what a press does.
  #renderFollowing() {
    const {mode} = this.#camera;
    elementById('position-badge').dataset.following = mode;
    const isMapAway = this.#isMapAway;
    elementById('position-icon').setAttribute('href', `#${followIconId(mode, isMapAway)}`);
    const label = followButtonLabel({
      mode,
      snapshot: this.#snapshot,
      hasExploredMap: this.#context.hasExploredMap(),
      isMapAway
    });
    elementById('position-action').setAttribute('aria-label', label);
  }

  #followingChanged() {
    this.#renderFollowing();
    this.#context.onFollowingChanged?.();
  }

  // Returns true when the snapshot indicates following should stop: terminal failure or dismissed prompt. The
  // third-person view and navigation stay on while the position is slow or lost and continue with the next fix, so only
  // a blocked location stops them.
  #shouldStopFollowingFor({state, isPromptDismissed}) {
    const isPersistent = this.isThirdPerson || this.#camera.isFollowingRoute;
    const terminalStates = isPersistent ? BLOCKED_POSITION_STATES : FAILED_POSITION_STATES;
    return terminalStates.includes(state) || isPromptDismissed;
  }

  #hasJustFailed(previousState, state) {
    return FAILED_POSITION_STATES.includes(state) && !FAILED_POSITION_STATES.includes(previousState);
  }

  // Stops following and notifies the user with the position message.
  #stopFollowingWithMessage(snapshot) {
    this.#context.notify(positionMessage(snapshot));
    this.stopFollowing();
  }

  // Returns true when the fix is different from the last one the follower moved to.
  #isNewFollowFix(fix) {
    if (!this.#lastFollowedCoordinates || this.#camera.isThirdPerson) return true;
    return (
      fix.coordinates[0] !== this.#lastFollowedCoordinates[0] ||
      fix.coordinates[1] !== this.#lastFollowedCoordinates[1]
    );
  }

  #moveCameraToFix(fix, glideMilliseconds = 0) {
    this.#lastFollowedCoordinates = [...fix.coordinates];
    this.#camera.showFix(fix, glideMilliseconds);
  }

  // A press on the location button. Away from the position it brings the map back and changes nothing else. There it
  // goes to the next state: off, then the position centred, then the third-person view, then off again.
  pressLocationButton() {
    // Without a map there is no camera to move yet; the position is shown once both are there.
    if (!this.#map) this.requestPosition();
    else if (this.#isMapAway) this.#returnToPosition();
    else this.#startNextMode();
  }

  #returnToPosition() {
    this.#interface.close();
    this.#context.closeSelection();
    this.#hasCenteredOnFix = true;
    this.#camera.returnTo(this.#drawnFix);
    this.#isReturning = this.#map.isMoving();
    this.#followingChanged();
    // An old position is the best place to go to for now, and the map moves on when a new one arrives.
    if (!this.#usableFix) this.requestPosition();
  }

  #startNextMode() {
    const mode = nextFollowMode(this.#camera.mode);
    if (mode === FOLLOW_MODE.NONE) {
      this.stopFollowing();
      return;
    }
    this.#camera.start(mode);
    this.#showFollowing();
  }

  // Ends following. A map that turned with the person gets its own direction back.
  stopFollowing() {
    this.#forgetFollowedPosition();
    this.#camera.stop(this.#drawnFix);
    this.#followingChanged();
  }

  // Follows a route in the third-person view. While it is in use, the location button changes only the view.
  startRouteFollowing(routeView) {
    this.#camera.startRoute(routeView);
    this.#showFollowing();
  }

  // Leaves the camera where it is and returns the direction the map had before, for the view that replaces this one.
  stopRouteFollowing() {
    this.#forgetFollowedPosition();
    const ownDirection = this.#camera.endRoute();
    this.#followingChanged();
    return ownDirection;
  }

  // Turns the map in place. The move does not end following.
  turnMap(direction) {
    this.#camera.ease(direction);
  }

  // A press on the orientation button: north up, then back to the direction the map had. Following continues, even
  // while the position is out of date. When turning at once would cut a flight short, the press waits for arrival.
  toggleNorthUp() {
    if (this.#shouldNorthUpWait || this.#hasPendingNorthUpToggle) {
      this.#hasPendingNorthUpToggle = !this.#hasPendingNorthUpToggle;
      return;
    }
    this.#camera.toggleNorthUp(this.#drawnFix);
    this.#followingChanged();
  }

  // MapLibre stops a flight on pointer or wheel input and fires its untagged moveend before the gesture's movestart
  // arrives on a later frame, so drop a waiting orientation press as soon as a hand touches the map.
  noteHandOnMap() {
    this.#hasPendingNorthUpToggle = false;
  }

  // Called on 'rotatestart' and 'pitchstart'. The follower's own turns are not news to it.
  noteMapTurnStart(event) {
    if (event.isLocationFollowMove) return;
    this.#camera.noteForeignTurn();
    this.#followingChanged();
  }

  #forgetFollowedPosition() {
    this.#isLocationRequested = false;
    this.#lastFollowedCoordinates = null;
  }

  // Shows the started follow mode without a second camera path.
  // Sets hasCenteredOnFix so the one-time first-fix centring never runs after following starts.
  #showFollowing() {
    this.#hasPendingNorthUpToggle = false;
    this.#lastFollowedCoordinates = null;
    this.#hasCenteredOnFix = true;
    this.#followingChanged();
    const fix = this.#usableFix;
    if (!fix) {
      // No usable fix yet — request a new position (closes interface and selection).
      this.requestPosition();
      return;
    }
    // With a usable fix: close the interface and selection, then move the camera.
    this.#interface.close();
    this.#context.closeSelection();
    this.#moveCameraToFix(fix);
  }

  // Called on 'movestart'. If the move is not tagged by the follower, remembers a pending foreign move and schedules a
  // microtask to decide. A synchronous resize event (which follows movestart) can cancel the pending move via
  // noteMapResize(). The microtask is needed because the resize event comes after movestart in the same call stack.
  noteCameraMoveStart(event) {
    const isByHand = Boolean(event.originalEvent);
    this.#isAppMoveUnderWay = !event.isLocationFollowMove && !isByHand;
    // Keyboard moves carry originalEvent without a preceding pointer or wheel event.
    if (isByHand) this.#hasPendingNorthUpToggle = false;
    if (event.isLocationFollowMove) return;
    // Tagged moves are safe; untagged moves might be a resize.
    this.#hasPendingForeignMove = true;
    this.#camera.noteForeignMoveStart();
    const modeAtStart = this.#camera.mode;
    queueMicrotask(() => {
      if (!this.#hasPendingForeignMove) return;
      this.#hasPendingForeignMove = false;
      // A press that came with the move wants what it asked for.
      if (this.#camera.mode === modeAtStart) this.#noteForeignMove();
    });
  }

  // The person looks at another place now, so a position they asked for before must not pull the map away from it.
  #noteForeignMove() {
    if (!this.isFollowing) this.#isLocationRequested = false;
    if (this.#camera.mode === FOLLOW_MODE.CENTRED) this.#endCentredFollowing();
  }

  // The map belongs to whoever moved it, so centred following ends without another camera move.
  #endCentredFollowing() {
    this.#forgetFollowedPosition();
    this.#camera.release();
    this.#followingChanged();
  }

  // Called on 'moveend'. The third-person view stays on and keeps what a hand changed. The label of the button depends on
  // whether the position is still in view.
  noteCameraMoveEnd(event) {
    this.#isAppMoveUnderWay = false;
    if (this.#isReturning) this.#noteReturnMoveEnd(event);
    // MapLibre ends an interrupted move before starting the next one, and #noteReturnMoveEnd settles #isReturning in a
    // microtask first, so queue after it to see whether a flight is still under way.
    if (this.#hasPendingNorthUpToggle) {
      queueMicrotask(() => {
        if (!this.#hasPendingNorthUpToggle || this.#shouldNorthUpWait) return;
        this.#hasPendingNorthUpToggle = false;
        this.toggleNorthUp();
      });
    }
    if (!this.isThirdPerson || event.isLocationFollowMove) {
      this.#renderFollowing();
      return;
    }
    this.#camera.noteForeignMoveEnd({
      isByHand: Boolean(event.originalEvent),
      coordinates: this.#motion.shown?.coordinates,
      isInView: this.#isPositionInView()
    });
    this.#followingChanged();
  }

  // A new fix replaces the move that brings the map back by one of its own, which starts right after this event. So the
  // way back is over only when the position is in view or the map stands still.
  #noteReturnMoveEnd(event) {
    this.#isReturning = Boolean(event.isLocationFollowMove) && !this.#isPositionInView();
    queueMicrotask(() => {
      if (!this.#isReturning || this.#map.isMoving()) return;
      this.#isReturning = false;
      this.#renderFollowing();
    });
  }

  #isPositionInView() {
    const position = this.#motion.shown;
    return position !== null && this.#interface.isPointOnFreeMap(this.#map.project(position.coordinates));
  }

  // Called on 'resize'. Cancels a pending foreign move so following is not stopped by a resize.
  noteMapResize() {
    if (this.#hasPendingForeignMove) {
      this.#camera.forgetForeignMove();
      this.#isAppMoveUnderWay = false;
    }
    this.#hasPendingForeignMove = false;
  }

  // Asks for a position without moving the camera or closing anything, for work that waits for one.
  ensurePosition() {
    const isSearching = ['idle', 'acquiring'].includes(this.#snapshot.state);
    if (!isSearching && !hasUsablePosition(this.#snapshot.state)) this.#tracker?.retry();
  }

  // An explicit request retries location or shows recovery advice when positioning fails.
  requestPosition() {
    this.#interface.close();
    this.#context.closeSelection();
    this.#isLocationRequested = true;
    if (BLOCKED_POSITION_STATES.includes(this.#snapshot.state)) {
      this.render(this.#snapshot);
      return;
    }
    this.#tracker?.retry();
  }
}
