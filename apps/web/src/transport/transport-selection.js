import {indexStopsByEntityId} from '../shared/transit-data.js';

// Owns the generation that lets a newer selection supersede a still-loading transport view, and the stop index built
// once when the stop view first loads. Callers pass the selection work that must be discarded: the stop card opening.
export function createTransportSelection({loadStopView, showStop}) {
  let generation = 0;
  let stopsByEntityIdPromise = null;

  function nextGeneration() {
    generation++;
    return generation;
  }

  function isCurrentGeneration(selectionGeneration) {
    return selectionGeneration === generation;
  }

  function loadStopsByEntityId() {
    if (!stopsByEntityIdPromise) {
      stopsByEntityIdPromise = loadStopView()
        .then(indexStopsByEntityId)
        .catch(error => {
          stopsByEntityIdPromise = null;
          throw error;
        });
    }
    return stopsByEntityIdPromise;
  }

  // A stop chosen before a newer selection must not open once its view finishes loading.
  async function showBusStop(entityId, options) {
    const selectionGeneration = nextGeneration();
    const stopsByEntityId = await loadStopsByEntityId();
    if (!isCurrentGeneration(selectionGeneration)) return;
    const stop = stopsByEntityId.get(String(entityId));
    if (!stop) return;
    await showStop(stop, options);
  }

  return {nextGeneration, isCurrentGeneration, showBusStop};
}
