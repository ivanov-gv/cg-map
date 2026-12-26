// What the person changed in the third-person view. That view stays on while they drag, turn, tilt or zoom the map, so
// each change is kept relative to the person and carried along with every new fix.

// MapLibre turns a map that faces almost north fully north after a gesture (its bearingSnap option).
const bearingSnapDegrees = 7;
// Turning the map in place moves its centre by a rounding error only.
const sameCentreDegrees = 1e-6;

function isSameCentre(first, second) {
  return Math.abs(first.lng - second.lng) < sameCentreDegrees && Math.abs(first.lat - second.lat) < sameCentreDegrees;
}

export class ViewByHand {
  #map;
  #mapSize;
  // Only what the person changed: turn from the direction of travel, pitch, zoom, and the position's place on the map
  // as a share of its size, which survives turning the phone.
  #changes = {};
  #isBeingMoved = false;
  #isResting = false;
  #viewBeforeMove = null;

  constructor({map, mapSize}) {
    this.#map = map;
    this.#mapSize = mapSize;
  }

  // The map shows another place, so it stays there until the person asks for their position again.
  get isResting() {
    return this.#isResting;
  }
  get isBeingMoved() {
    return this.#isBeingMoved;
  }
  get isLeftAlone() {
    return this.#isBeingMoved || this.#isResting;
  }

  reset() {
    this.#changes = {};
    this.#isResting = false;
    this.forgetMove();
  }

  // Forgets where the position was put and how the map was turned, and keeps the zoom.
  resetFraming() {
    const {zoom} = this.#changes;
    this.reset();
    if (zoom !== undefined) this.#changes = {zoom};
  }

  noteMoveStart() {
    if (this.#isBeingMoved) return;
    this.#isBeingMoved = true;
    this.#viewBeforeMove = this.#currentView();
  }

  forgetMove() {
    this.#isBeingMoved = false;
    this.#viewBeforeMove = null;
  }

  // Keeps what the move changed, except the turn: only the caller knows from which direction it counts. Returns true when
  // there is a new one.
  noteMoveEnd({isByHand, coordinates, isInView}) {
    if (!this.#isBeingMoved) return false;
    const before = this.#viewBeforeMove;
    const view = this.#currentView();
    const wasResting = this.#isResting;
    this.forgetMove();
    // The app moves the map to show a place or a whole route, which has to stay readable.
    const isShowingSomethingElse = !isByHand && (wasResting || !isSameCentre(before.centre, view.centre));
    this.#isResting = isShowingSomethingElse || !isInView;
    const isSnappedToNorth = view.bearing === 0 && Math.abs(before.bearing) < bearingSnapDegrees;
    const isTurned = view.bearing !== before.bearing && !isSnappedToNorth;
    if (this.#isResting) return isTurned;
    // After a rest the map goes on from whatever it shows, even if this move changed only a part of that.
    this.#changes.place = this.#placeOnMap(coordinates);
    if (wasResting || view.pitch !== before.pitch) this.#changes.pitch = view.pitch;
    if (wasResting || view.zoom !== before.zoom) this.#changes.zoom = view.zoom;
    return wasResting || isTurned;
  }

  keepTurn(directionOfView) {
    this.#changes.turn = this.#map().getBearing() - directionOfView;
  }

  // Keeps a pitch the person saw but did not change by hand.
  keepPitch(pitch) {
    this.#changes.pitch ??= pitch;
  }

  // The standard view with the person's changes in it.
  applyTo({bearing, pitch, zoom, offset}) {
    const {turn = 0, place} = this.#changes;
    const {width, height} = this.#mapSize();
    return {
      bearing: bearing + turn,
      pitch: this.#changes.pitch ?? pitch,
      zoom: this.#changes.zoom ?? zoom,
      offset: place ? [place.x * width, place.y * height] : offset
    };
  }

  #currentView() {
    const map = this.#map();
    return {centre: map.getCenter(), bearing: map.getBearing(), pitch: map.getPitch(), zoom: map.getZoom()};
  }

  // Measured from the centre of the map, as MapLibre's offset is.
  #placeOnMap(coordinates) {
    const map = this.#map();
    const position = map.project(coordinates);
    const centre = map.project(map.getCenter());
    const {width, height} = this.#mapSize();
    return {x: (position.x - centre.x) / width, y: (position.y - centre.y) / height};
  }
}
