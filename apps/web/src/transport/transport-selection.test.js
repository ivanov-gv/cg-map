import test from 'node:test';
import assert from 'node:assert/strict';
import {createTransportSelection} from './transport-selection.js';

test('a newer selection supersedes a stop whose view loads late', async () => {
  let resolveStopView;
  const stopView = new Promise(resolve => {
    resolveStopView = resolve;
  });
  const shownStops = [];
  const selection = createTransportSelection({
    loadStopView: () => stopView,
    showStop: (stop, options) => shownStops.push({stop, options})
  });
  const options = {trigger: null, reveal: true};

  const opening = selection.showBusStop('stop/1', options);
  selection.nextGeneration();
  resolveStopView({
    features: [
      {
        properties: {entityId: 'stop/1', name: 'Pozorište'},
        geometry: {coordinates: [19.259703, 42.441434]}
      }
    ]
  });
  await opening;

  assert.deepEqual(shownStops, []);
});
