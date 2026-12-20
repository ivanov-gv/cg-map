import {isInFocusZone} from '../interface/geometry.js';
import {requestedPlaceMarker} from '@ivanov-gv/map-core';
import {featureCollection, placesExcludingCategory, selectNearestPlaces} from '../shared/core.js';
import {elementById} from '../shared/dom.js';
import {
  buildObjectCard,
  buildPlaceCard,
  freeSpotsView,
  maximumNearbyPlaces,
  renderFreeSpots,
  renderCardContent
} from './place-details.js';

const selectionCameraDurationMilliseconds = 450;

// Transport owns stop markers, so selection highlights never add a second bus-stop symbol while it is on.
export function symbolPlacesFor(directory, isTransportEnabled) {
  return isTransportEnabled
    ? placesExcludingCategory(directory.filteredPlaces, 'bus_stop')
    : directory.filteredPlaces;
}

// Desktop scrolls the card frame's inner layout; other layouts scroll the card itself.
function resetCardScroll() {
  elementById('place-card').scrollTop = 0;
  elementById('card-layout').scrollTop = 0;
}

// Owns one selection transaction: listing/point, map highlights, deferred camera framing and focus.
// Directory and map getters always read current state, including data that arrives after construction.
export class PlaceSelection {
  #context;
  #stopCarParkNumberWatcher = null;
  #state = {
    selectedPlace: null,
    selectedPoint: null,
    returnFocusElement: null,
    requestedPlace: null,
    pendingReveal: null,
    revealOnlyWhenNeeded: false,
    holdCameraAfterDeviceChange: false,
    holdCameraAfterCardResize: false,
    requestedMarkerKey: null,
  };

  constructor(context) {
    this.#context = context;
    // These actions cross the map/DOM callback boundary and must retain their owning controller.
    for (const action of ['showPlace', 'showSearchResult', 'showPoint', 'close'])
      this[action] = this[action].bind(this);
  }

  get #map() {
    return this.#context.map();
  }
  get #interface() {
    return this.#context.interface();
  }
  get #directory() {
    return this.#context.directory();
  }
  get #isTransportEnabled() {
    return this.#context.isTransportEnabled();
  }
  get selectedPlace() {
    return this.#state.selectedPlace;
  }
  get point() {
    return this.#state.selectedPoint;
  }
  // Only an explicit choice is current; the leading search match is not selected and stays green.
  get currentResultId() {
    return this.#state.selectedPlace?.properties.entityId ?? this.#state.selectedPoint?.entityId ?? null;
  }
  get hasOpenCard() {
    return Boolean(this.#state.selectedPlace || this.#state.selectedPoint);
  }

  #renderPlaceCard(feature, entity, relatedStreetName) {
    const nearbyPlaces = selectNearestPlaces(
      this.#directory.allPlaces.filter(
        place => place.properties.entityId !== feature.properties.entityId
      ),
      feature.geometry.coordinates,
      maximumNearbyPlaces
    );
    renderCardContent(
      buildPlaceCard(feature, {
        sourceDate: this.#directory.sourceDate,
        facts: entity.facts,
        links: entity.links,
        relatedStreetName,
        nearbyPlaces
      })
    );
  }

  #stopWatchingCarParkNumbers() {
    this.#stopCarParkNumberWatcher?.();
    this.#stopCarParkNumberWatcher = null;
  }

  #watchCarParkNumbers(carParkRef) {
    if (typeof carParkRef !== 'string' || !carParkRef) return;
    this.#stopCarParkNumberWatcher = this.#context.watchCarParkNumbers(numbers => {
      renderFreeSpots(freeSpotsView(numbers.get(carParkRef)));
    });
  }

  // Keep a chosen place visible with as little camera movement as possible: pan only when it leaves the focus zone.
  revealCoordinates(coordinates, {zoom = 15, duration: durationMilliseconds = selectionCameraDurationMilliseconds} = {}) {
    if (!this.#map) return;
    this.#context.onExploreMap();
    const needsZoom = this.#map.getZoom() < zoom;
    if (!needsZoom && isInFocusZone(this.#map.project(coordinates), this.#interface.mapArea())) return;
    this.#map.easeTo({
      center: coordinates,
      zoom: Math.max(this.#map.getZoom(), zoom),
      offset: this.#interface.mapOffset(),
      duration: this.#context.prefersReducedMotion ? 0 : durationMilliseconds
    });
  }

  // The camera stays still while the keyboard is up; a pending reveal waits for the layout it leaves behind.
  flushPendingReveal() {
    const coordinates = this.#state.pendingReveal?.coordinates ?? this.#state.selectedPoint?.coordinates;
    if (!this.#state.pendingReveal || !coordinates || this.#interface.keyboardOpen()) return;
    const options = this.#state.pendingReveal;
    this.#state.pendingReveal = null;
    if (options.focus?.bounds) {
      this.#context.onExploreMap();
      const bounds = options.focus.bounds;
      const padding = options.focus.padding;
      const camera = this.#map.cameraForBounds(bounds, {padding, maxZoom: options.focus.maxZoom});
      const container = this.#map.getContainer();
      const cameraCenterPixels = this.#map.project(camera.center);
      const cameraScale = 2 ** (camera.zoom - this.#map.getZoom());
      const [[westLongitude, southLatitude], [eastLongitude, northLatitude]] = bounds;
      const boundsPixels = [
        this.#map.project([westLongitude, southLatitude]),
        this.#map.project([westLongitude, northLatitude]),
        this.#map.project([eastLongitude, southLatitude]),
        this.#map.project([eastLongitude, northLatitude])
      ];
      const boundsOnScreen = boundsPixels.map(point => ({
        x: container.clientWidth / 2 + (point.x - cameraCenterPixels.x) * cameraScale,
        y: container.clientHeight / 2 + (point.y - cameraCenterPixels.y) * cameraScale
      }));
      const left = Math.min(...boundsOnScreen.map(point => point.x));
      const right = Math.max(...boundsOnScreen.map(point => point.x));
      const top = Math.min(...boundsOnScreen.map(point => point.y));
      const bottom = Math.max(...boundsOnScreen.map(point => point.y));
      const requestedOffset = this.#interface.mapOffset();
      const clampedOffset = [
        Math.max(padding - left, Math.min(requestedOffset[0], container.clientWidth - padding - right)),
        Math.max(padding - top, Math.min(requestedOffset[1], container.clientHeight - padding - bottom))
      ];
      // fitBounds applies its offset during camera calculation and again during the transition.
      const offset = clampedOffset.map(value => value / 2);
      this.#map.fitBounds(options.focus.bounds, {
        padding,
        maxZoom: options.focus.maxZoom,
        offset,
        duration: this.#context.prefersReducedMotion ? 0 : selectionCameraDurationMilliseconds
      });
      return;
    }
    this.revealCoordinates(options.focus?.center ?? coordinates, {
      zoom: options.focus?.zoom ?? options.zoom,
      duration: options.duration
    });
  }

  // Admission is fixed by each band's zoom range. The chosen listing, or otherwise the leading search match, may also
  // appear below its own threshold. Search highlights are green, so this icon never looks like a chosen result.
  updatePlaceLayers() {
    if (!this.#context.isMapReady() || this.#directory.loadingError) return;
    const {features, maxzoom} = requestedPlaceMarker(
      this.#state.selectedPlace ?? this.#state.requestedPlace,
      symbolPlacesFor(this.#directory, this.#isTransportEnabled),
      this.#directory.markerKeysByEntityId,
      this.#directory.visibilityConfig
    );
    const key = `${features[0]?.properties.activeIds}@${maxzoom}`;
    if (key === this.#state.requestedMarkerKey) return;
    this.#state.requestedMarkerKey = key;
    this.#map.getSource('requested-place').setData(featureCollection(features));
    this.#map.setLayerZoomRange('search-place', 0, maxzoom);
  }

  // The below-threshold icon exception follows the leading search match only while results are open and layers are ready.
  updateRequestedPlace() {
    if (
      !this.#context.isMapReady() ||
      this.#directory.loadingError ||
      !this.hasExplicitFilter() ||
      !this.#interface.areResultsVisible()
    )
      return;
    const symbolPlaces = symbolPlacesFor(this.#directory, this.#isTransportEnabled);
    this.#state.requestedPlace =
      selectNearestPlaces(symbolPlaces, this.#map.getCenter().toArray(), 1)[0]?.feature ?? null;
    this.updatePlaceLayers();
    this.#context.onResultsChanged();
  }

  // Clear the card and map selection together, then restore the originating control when requested.
  // A replacement Flip selection keeps the dock origin and return row that were captured on first open.
  close(shouldRestoreFocus = true, {preserveFlipCardOrigin = false} = {}) {
    this.#stopWatchingCarParkNumbers();
    this.#context.clearTransportSelection?.();
    this.#state.holdCameraAfterCardResize = false;
    const hadPoint = !!this.#state.selectedPoint;
    this.#state.selectedPoint = null;
    this.#state.selectedPlace = null;
    this.#state.pendingReveal = null;
    this.#state.revealOnlyWhenNeeded = false;
    elementById('place-card').hidden = true;
    this.#interface?.resetCardState({preserveFlipCardOrigin});
    this.#context.entityHighlight?.()?.clear();
    this.updatePlaceLayers();
    this.markCurrentResult();
    if (shouldRestoreFocus && this.#state.returnFocusElement)
      this.#interface?.restoreFocus(
        this.#state.returnFocusElement.isConnected && this.#state.returnFocusElement.getClientRects().length
          ? this.#state.returnFocusElement
          : elementById('search')
      );
    else if (shouldRestoreFocus && hadPoint) this.#map?.getCanvas().focus({preventScroll: true});
    this.#state.returnFocusElement = null;
    this.#context.onSelectionChanged();
  }

  // The current listing remains discoverable in the result list without changing its order.
  markCurrentResult() {
    const currentId = String(this.currentResultId);
    for (const row of elementById('results').querySelectorAll('.result')) {
      if (row.dataset.id === currentId) {
        row.setAttribute('aria-current', 'true');
        row.scrollIntoView({block: 'nearest'});
      } else row.removeAttribute('aria-current');
    }
  }

  // Requires a ready map and initialized selection layers; opens a known listing and defers camera
  // framing until the keyboard is closed, preserving the originating control for focus restoration.
  showPlace(placeId, trigger) {
    this.clearDeviceChangeCameraHold();
    this.#state.holdCameraAfterCardResize = false;
    const feature = this.#directory.placesByEntityId.get(String(placeId));
    if (!feature) return;
    if (feature.properties.category === 'bus_stop') {
      this.#context.showBusStop?.(feature.properties.entityId, {trigger, reveal: true});
      return;
    }
    this.#context.clearTransportSelection?.();
    const entity = this.#context.canonicalEntity?.(feature.properties.entityId);
    const carParkRef = entity?.facts?.['ref:epodgorica'];
    const streetEntityId = entity?.links?.['addr:streetEntityId'];
    const relatedStreet = streetEntityId ? this.#context.canonicalEntity?.(streetEntityId) : null;
    const card = elementById('place-card');
    const wasCardHidden = card.hidden;
    elementById('point-actions').hidden = false;
    this.#stopWatchingCarParkNumbers();
    this.#state.selectedPlace = feature;
    this.#state.selectedPoint = {
      id: feature.properties.entityId,
      entityId: feature.properties.entityId,
      name: entity?.facts.name ?? feature.properties.entityId,
      coordinates: [...feature.geometry.coordinates],
      kind: entity?.kind ?? 'place',
      facts: entity?.facts ?? feature.properties,
      links: entity?.links ?? {}
    };
    this.#state.returnFocusElement = trigger ?? null;
    this.#renderPlaceCard(feature, entity ?? {facts: feature.properties, links: {}}, relatedStreet?.facts.name);
    this.#watchCarParkNumbers(carParkRef);
    this.#state.requestedPlace = null;
    this.updatePlaceLayers();
    elementById('search').blur();
    card.hidden = false;
    this.#interface.placeCardOpened({
      returnFocusElement: trigger,
      isCardReplacingSelection: !wasCardHidden
    });
    resetCardScroll();
    this.#context.onSelectionChanged();
    this.markCurrentResult();
    this.#context.entityHighlight?.()?.show(feature.properties.entityId);
    this.#interface.focusCardControl();
    this.#state.pendingReveal = {zoom: 15};
    this.flushPendingReveal();
  }

  // A building/address row opens the same point card as tapping its house number. It reveals the result only when it
  // leaves the focus zone, exactly as choosing a place does.
  showSearchResult(result, trigger) {
    if (result.kind === 'place') {
      this.showPlace(result.feature.properties.entityId, trigger);
      return;
    }
    const properties = result.feature?.properties ?? {};
    const point = {
      id: result.entityId ?? properties.entityId ?? result.id,
      entityId: result.entityId ?? properties.entityId,
      name: result.label ?? properties.name ?? result.name ?? result.id,
      kind: result.kind,
      coordinates: [...result.coordinates],
      facts: result.facts ?? properties,
      links: result.links,
      focus: result.focus,
      relatedStreetName: result.relatedStreetName
    };
    elementById('search').blur();
    this.showPoint(point, {trigger, reveal: true});
  }


  // Search results pass reveal: true so they follow the focus-zone rule instead of recentring on every choice.
  showPoint(point, {trigger = null, reveal = false} = {}) {
    this.clearDeviceChangeCameraHold();
    const card = elementById('place-card');
    const wasCardHidden = card.hidden;
    this.close(false, {preserveFlipCardOrigin: !wasCardHidden});
    this.#state.selectedPoint = point;
    this.#state.returnFocusElement = trigger;
    renderCardContent(point.card ?? buildObjectCard(point, {sourceDate: this.#directory.sourceDate}));
    elementById('point-actions').hidden = point.hasRouteActions === false;
    if (point.entityId) this.#context.entityHighlight?.()?.show(point.entityId);
    card.hidden = false;
    this.#state.requestedPlace = null;
    this.updatePlaceLayers();
    // A map tap leaves search; choosing a row keeps the results beside the card.
    if (!reveal) this.#interface.close();
    this.#interface.placeCardOpened({
      returnFocusElement: trigger,
      isCardReplacingSelection: !wasCardHidden
    });
    resetCardScroll();
    this.#context.onSelectionChanged();
    this.markCurrentResult();
    this.#state.revealOnlyWhenNeeded = reveal;
    const needsReveal =
      reveal &&
      (point.focus?.bounds ||
        this.#map.getZoom() < (point.focus?.zoom ?? 15) ||
        !isInFocusZone(this.#map.project(point.coordinates), this.#interface.mapArea()));
    if (needsReveal) this.#state.pendingReveal = {zoom: 15, focus: point.focus};
    if (needsReveal) this.flushPendingReveal();
    else if (!reveal) this.revealCoordinates(point.coordinates, {zoom: this.#map.getZoom()});
    this.#interface.focusCardControl();
  }

  // A new explicit selection resumes the normal reframing after a fold held the camera still.
  clearDeviceChangeCameraHold() {
    this.#state.holdCameraAfterDeviceChange = false;
  }

  holdCameraForCardResize() {
    this.#state.holdCameraAfterCardResize = true;
  }

  // Reframe only after keyboard and camera changes settle. A device-class change only reshapes panels.
  viewportChanged({isDeviceClassChange = false, isCardResize = false} = {}) {
    if (isDeviceClassChange) {
      // Resize callbacks can keep arriving after the fold; only a new selection resumes reframing.
      this.#state.holdCameraAfterDeviceChange = true;
      this.#state.pendingReveal = null;
      return;
    }
    if (this.#state.holdCameraAfterDeviceChange) return;
    if (isCardResize && this.#state.holdCameraAfterCardResize) return;
    const hasSelection = Boolean(this.#state.selectedPoint || this.#state.pendingReveal);
    if (!this.#context.isMapReady() || !hasSelection || this.#interface.keyboardOpen()) return;
    if (this.#state.revealOnlyWhenNeeded && !this.#state.pendingReveal) return;
    if (this.#map.isMoving()) {
      this.#state.pendingReveal ??= {zoom: this.#map.getZoom()};
      return;
    }
    if (this.#state.pendingReveal) {
      this.flushPendingReveal();
      return;
    }
    this.revealCoordinates(this.#state.selectedPoint.coordinates, {
      zoom: this.#map.getZoom(),
      duration: 0
    });
  }

  // A changed filter can invalidate a selected listing, but never silently select a different one.
  onFilterChanged() {
    const isSelectedPlaceExcluded =
      this.#state.selectedPlace &&
      !this.#directory.filteredPlaces.some(
        feature => feature.properties.entityId === this.#state.selectedPlace.properties.entityId
      );
    if (isSelectedPlaceExcluded) this.close(false);
    this.clearRequestedPlace();
  }

  // Drop the below-threshold icon exception; an explicitly selected listing keeps its own marker.
  clearRequestedPlace() {
    this.#state.requestedPlace = null;
    this.updatePlaceLayers();
  }

  hasExplicitFilter() {
    return Boolean(elementById('search').value.trim()) || this.#directory.activeCategory !== null;
  }
}
