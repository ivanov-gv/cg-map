import {renderAttributionWhenSourcesChange} from './attribution.js';
import {installMapTaps} from './map-taps.js';

// Registers public movement, selection, attribution and failure handlers on the app's map.
export function registerPublicMapEvents(
  map,
  {mapState, locationControls, getBuild, onMoveEnd, onIdle, onMapTap, notify, hideError}
) {
  renderAttributionWhenSourcesChange(map, getBuild);
  map.on('movestart', event => {
    // noteCameraMoveStart must run before shouldIgnoreNextMove so the follower sees every movestart.
    locationControls.noteCameraMoveStart(event);
    if (mapState.shouldIgnoreNextMove) {
      mapState.shouldIgnoreNextMove = false;
      return;
    }
    if (event.originalEvent && !mapState.hasExploredMap) {
      mapState.hasExploredMap = true;
      locationControls.refresh();
    }
  });
  for (const eventType of ['rotatestart', 'pitchstart'])
    map.on(eventType, event => locationControls.noteMapTurnStart(event));
  // MapLibre stops a flight on pointer or wheel input and fires its untagged moveend before the gesture's movestart
  // arrives on a later frame, so drop a waiting orientation press at once.
  for (const eventType of ['touchstart', 'mousedown', 'wheel'])
    map.on(eventType, () => locationControls.noteHandOnMap());
  // MapLibre resize() fires synchronously: movestart, move, resize, moveend.
  // The resize event cancels the pending foreign move so following is not stopped by a viewport change.
  map.on('resize', () => locationControls.noteMapResize());
  map.on('moveend', event => locationControls.noteCameraMoveEnd(event));
  // The list keeps its order while any card is open, so the row just used does not jump.
  map.on('moveend', onMoveEnd);
  // Symbol placement can finish after moveend, so settle the rings once the final marker set is drawn.
  map.on('idle', onIdle);
  installMapTaps(map, onMapTap);
  map.on('mousemove', () => {
    if (mapState.isMapReady) map.getCanvas().style.cursor = 'crosshair';
  });
  registerMapFailures(map, {mapState, notify, hideError});
}

// A partly drawn map is not ready: errors name the affected data source.
function registerMapFailures(map, {mapState, notify, hideError}) {
  const failures = {
    basemap:
      'Streets, buildings and water could not load. Check your connection or save the map for offline use.',
    'satellite-preview': 'Satellite imagery could not load.',
    'satellite-tiles': 'Satellite imagery could not load.',
    places: 'Places could not be drawn.',
    'requested-place': 'Places could not be drawn.',
    'transport-stops': 'Bus stops could not load.'
  };
  // Tile bursts report many errors; wait for the last one so only one message appears.
  const mapErrorDelayMilliseconds = 1500;
  map.on('error', event => {
    console.error('Map error', event.error);
    const message =
      failures[event.sourceId] ??
      'Some map data could not load. Check your connection or download the map for offline use.';
    clearTimeout(mapState.errorTimer);
    mapState.errorTimer = setTimeout(() => notify(message), mapErrorDelayMilliseconds);
  });
  map.on('webglcontextlost', () => notify('The browser paused graphics rendering. Waiting for it to recover…'));
  map.on('webglcontextrestored', () => {
    hideError();
    map.triggerRepaint();
  });
}