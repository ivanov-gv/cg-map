import {mapBounds} from '@ivanov-gv/map-core';
import {DISCOVER_ZOOM, distanceOrigin as fixDistanceOrigin, hasUsablePosition} from '../shared/core.js';
import {elementById} from '../shared/dom.js';
import {PositionTracker, positionFeatures} from './position.js';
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
  get #usableFix() {
    const {fix, state} = this.#snapshot;
    return fix && hasUsablePosition(state) ? fix : null;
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
    }
    elementById('position-status').textContent = positionStatusText(snapshot, this.#context.hasExploredMap());
    elementById('position-badge').dataset.state = state;
    this.#renderFollowing();
    elementById('position-action').title = elementById('position-status').textContent;
    elementById('position-indicator').textContent = positionIndicator(state);
    if (this.#isLocationRequested && FAILED_POSITION_STATES.includes(state)) {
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
    elementById('position-icon').setAttribute('href', `#${followIconId(mode)}`);
    const label = followButtonLabel(mode, this.#snapshot, this.#context.hasExploredMap());
    elementById('position-action').setAttribute('aria-label', label);
  }

  #followingChanged() {
    this.#renderFollowing();
    this.#context.onFollowingChanged?.();
  }

  // Returns true when the snapshot indicates following should stop: terminal failure or dismissed prompt. Navigation
  // names a slow or lost position itself and has to follow the next fix, so only a blocked location stops it there.
  #shouldStopFollowingFor({state, isPromptDismissed}) {
    const terminalStates = this.#camera.isFollowingRoute ? BLOCKED_POSITION_STATES : FAILED_POSITION_STATES;
    return terminalStates.includes(state) || isPromptDismissed;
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

  // A press on the location button: off, then the position centred, then the third-person view, then off again.
  cycleFollowing() {
    // Without a map there is no camera to move yet; the position is shown once both are there.
    if (!this.#map) {
      this.requestPosition();
      return;
    }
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
    this.#camera.stop(this.#usableFix);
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
  // while the position is out of date.
  toggleNorthUp() {
    this.#camera.toggleNorthUp(this.#usableFix);
    this.#followingChanged();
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

  // Called on 'movestart'. If following and the move is not tagged by the follower,
  // remembers a pending foreign move and schedules a microtask to decide.
  // A synchronous resize event (which follows movestart) can cancel the pending move via noteMapResize().
  // The microtask is needed because the resize event comes after movestart in the same call stack.
  noteCameraMoveStart(event) {
    if (!this.isFollowing || event.isLocationFollowMove) return;
    // Tagged moves are safe; untagged moves might be a resize.
    this.#hasPendingForeignMove = true;
    queueMicrotask(() => {
      if (this.#hasPendingForeignMove) {
        this.#hasPendingForeignMove = false;
        this.#pauseFollowing();
      }
    });
  }

  // The map belongs to whoever moved it, so following ends without another camera move.
  #pauseFollowing() {
    this.#forgetFollowedPosition();
    this.#camera.pause();
    this.#followingChanged();
  }

  // Called on 'resize'. Cancels a pending foreign move so following is not stopped by a resize.
  noteMapResize() {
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
