import {mapBounds} from '@ivanov-gv/map-core';
import {DISCOVER_ZOOM, distanceOrigin as fixDistanceOrigin, hasUsablePosition} from '../shared/core.js';
import {elementById} from '../shared/dom.js';
import {PositionTracker, positionFeatures} from './position.js';
import {PositionMotion} from './position-motion.js';
import {
  BLOCKED_POSITION_STATES,
  FAILED_POSITION_STATES,
  positionActionLabel,
  positionIndicator,
  positionMessage,
  positionStatusText
} from '../shared/status-messages.js';

const firstFixCameraDurationMilliseconds = 600;
const followCameraDurationMilliseconds = 400;
// A guided camera moves for as long as the next fix takes to arrive, so its movement never pauses.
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
  #isFollowing = false;
  #lastFollowedCoordinates = null;
  // Tracks a pending foreign move so a synchronous resize can cancel it.
  #hasPendingForeignMove = false;
  // Navigation supplies its own framing for each fix; without one, following only keeps the fix centred.
  #guidedCamera = null;
  #motion = new PositionMotion({show: position => this.#drawPosition(position)});
  #lastFixTimestamp = null;

  constructor(context) {
    this.#context = context;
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
    return this.#isFollowing;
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
    if (this.#isFollowing && this.#shouldStopFollowingFor(snapshot)) {
      this.#stopFollowingWithMessage(snapshot);
    }
    elementById('position-status').textContent = positionStatusText(snapshot, this.#context.hasExploredMap());
    elementById('position-badge').dataset.state = state;
    this.#renderFollowing();
    const action = positionActionLabel(state);
    elementById('position-action').setAttribute(
      'aria-label',
      action + '. ' + elementById('position-status').textContent
    );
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
    const isGuided = Boolean(this.#guidedCamera) && this.#isFollowing && hasUsablePosition(state);
    const previousTimestamp = this.#lastFixTimestamp;
    this.#lastFixTimestamp = fix?.timestamp ?? null;
    // The tracker re-evaluates the same fix on a timer; that must not restart a glide already under way.
    if (isGuided && fix.timestamp === previousTimestamp) return;
    const glideMilliseconds = isGuided && previousTimestamp ? this.#glideDuration(fix.timestamp - previousTimestamp) : 0;
    if (fix) this.#motion.moveTo({coordinates: fix.coordinates, heading: fix.heading ?? null}, glideMilliseconds);
    else {
      this.#motion.reset();
      this.#map.getSource('position').setData(positionFeatures(snapshot));
    }
    // While following with a usable fix, keep the camera on every new fix.
    // Always return after this branch so the centre-once and requested branches never run during following.
    if (this.#isFollowing && hasUsablePosition(state) && fix) {
      this.#isLocationRequested = false;
      if (this.#isNewFollowFix(fix)) {
        this.#moveCameraToFix(fix, {glideMilliseconds});
      }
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

  // Only a guided camera glides with the position. Everywhere else a new fix is shown at once.
  #glideDuration(fixIntervalMilliseconds) {
    if (this.#context.prefersReducedMotion) return 0;
    return Math.min(maximumGlideMilliseconds, Math.max(minimumGlideMilliseconds, fixIntervalMilliseconds));
  }

  // Updates the data-following attribute on the badge and aria-pressed on the button.
  #renderFollowing() {
    elementById('position-badge').dataset.following = String(this.#isFollowing);
    elementById('position-action').setAttribute('aria-pressed', String(this.#isFollowing));
  }

  // Returns true when the snapshot indicates following should stop: terminal failure or dismissed prompt. Navigation
  // names a slow or lost position itself and has to follow the next fix, so only a blocked location stops it there.
  #shouldStopFollowingFor({state, isPromptDismissed}) {
    const terminalStates = this.#guidedCamera ? BLOCKED_POSITION_STATES : FAILED_POSITION_STATES;
    return terminalStates.includes(state) || isPromptDismissed;
  }

  // Stops following and notifies the user with the position message.
  #stopFollowingWithMessage(snapshot) {
    this.#isFollowing = false;
    this.#isLocationRequested = false;
    this.#context.notify(positionMessage(snapshot));
    this.#renderFollowing();
  }

  // Returns true when the fix is different from the last one the follower moved to.
  #isNewFollowFix(fix) {
    if (!this.#lastFollowedCoordinates || this.#guidedCamera) return true;
    return (
      fix.coordinates[0] !== this.#lastFollowedCoordinates[0] ||
      fix.coordinates[1] !== this.#lastFollowedCoordinates[1]
    );
  }

  // Moves the camera to keep the fix centered, preserving the current zoom and map offset, or as navigation frames it.
  // Tags the move so noteCameraMoveStart can distinguish it from other camera moves.
  #moveCameraToFix(fix, {zoom = this.#map.getZoom(), glideMilliseconds = 0} = {}) {
    this.#lastFollowedCoordinates = [...fix.coordinates];
    const framing = this.#guidedCamera?.(fix) ?? {zoom, offset: this.#interface.mapOffset()};
    // Constant speed joins one glide to the next; the default easing would slow down before every fix.
    const glide = glideMilliseconds ? {duration: glideMilliseconds, easing: progress => progress} : {};
    this.#easeFollowing({center: fix.coordinates, ...framing, ...glide});
  }

  #easeFollowing(camera) {
    const duration = this.#context.prefersReducedMotion ? 0 : (camera.duration ?? followCameraDurationMilliseconds);
    this.#map.easeTo({...camera, duration}, {isLocationFollowMove: true});
  }

  // Follows with navigation's framing until stopGuidedFollowing. Exploring the map suspends it like any following, and
  // the location button resumes it.
  startGuidedFollowing(guidedCamera) {
    this.#guidedCamera = guidedCamera;
    this.#startFollowing();
  }

  stopGuidedFollowing() {
    this.#guidedCamera = null;
    this.#stopFollowing();
  }

  // Turns or tilts the map in place. While following, the position stays where it is on the screen, and turning the map
  // never ends following, not even while the position is out of date.
  turnMap({bearing, pitch}) {
    const {fix, state} = this.#snapshot;
    if (this.#isFollowing && fix && hasUsablePosition(state)) {
      if (this.#guidedCamera) this.#moveCameraToFix(fix);
      else this.#easeFollowing({center: fix.coordinates, bearing, pitch, offset: this.#interface.mapOffset()});
      return;
    }
    this.#easeFollowing({bearing, pitch});
  }

  toggleFollowing() {
    if (this.#isFollowing) {
      this.#stopFollowing();
      return;
    }
    this.#startFollowing();
  }

  // Stops following and updates the UI.
  #stopFollowing() {
    this.#isFollowing = false;
    this.#isLocationRequested = false;
    this.#lastFollowedCoordinates = null;
    this.#renderFollowing();
  }

  // Starts following without a second camera path.
  // Sets hasCenteredOnFix so the one-time first-fix centring never runs after following starts.
  #startFollowing() {
    const {fix, state} = this.#snapshot;
    this.#isFollowing = true;
    this.#lastFollowedCoordinates = null;
    this.#hasCenteredOnFix = true;
    this.#renderFollowing();
    if (fix && hasUsablePosition(state)) {
      // With a usable fix: close the interface and selection, then move the camera.
      this.#interface.close();
      this.#context.closeSelection();
      this.#moveCameraToFix(fix, {zoom: Math.max(this.#map.getZoom(), DISCOVER_ZOOM)});
    } else {
      // No usable fix yet — request a new position (closes interface and selection).
      this.requestPosition();
    }
  }

  // Called on 'movestart'. If following and the move is not tagged by the follower,
  // remembers a pending foreign move and schedules a microtask to decide.
  // A synchronous resize event (which follows movestart) can cancel the pending move via noteMapResize().
  // The microtask is needed because the resize event comes after movestart in the same call stack.
  noteCameraMoveStart(event) {
    if (!this.#isFollowing || event.isLocationFollowMove) return;
    // Tagged moves are safe; untagged moves might be a resize.
    this.#hasPendingForeignMove = true;
    queueMicrotask(() => {
      if (this.#hasPendingForeignMove) {
        this.#hasPendingForeignMove = false;
        this.#stopFollowing();
      }
    });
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
