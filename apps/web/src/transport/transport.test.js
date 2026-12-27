import test from 'node:test';
import assert from 'node:assert/strict';
import {
  installTransport,
  LiveTransport,
  moveTransportLayersToTop,
  transportLayerIds
} from './transport.js';

const startTimeMilliseconds = 1000;
const emptyFeatureCollection = {type: 'FeatureCollection', features: []};

function evaluateStyleExpression(expression, properties, zoom) {
  if (!Array.isArray(expression)) return expression;
  const [operator, ...operands] = expression;
  switch (operator) {
    case 'get':
      return properties[operands[0]];
    case 'zoom':
      return zoom;
    case '==':
      return evaluateStyleExpression(operands[0], properties, zoom) === operands[1];
    case 'length':
      return evaluateStyleExpression(operands[0], properties, zoom).length;
    case '*': {
      const firstFactor = evaluateStyleExpression(operands[0], properties, zoom);
      const secondFactor = evaluateStyleExpression(operands[1], properties, zoom);
      return firstFactor * secondFactor;
    }
    case '>=':
      return evaluateStyleExpression(operands[0], properties, zoom) >= operands[1];
    case 'case':
      return evaluateStyleExpression(operands[0], properties, zoom)
        ? evaluateStyleExpression(operands[1], properties, zoom)
        : evaluateStyleExpression(operands[2], properties, zoom);
    case 'step': {
      const input = evaluateStyleExpression(operands[0], properties, zoom);
      let output = operands[1];
      for (let operandIndex = 2; operandIndex < operands.length; operandIndex += 2) {
        if (input < operands[operandIndex]) break;
        output = operands[operandIndex + 1];
      }
      return evaluateStyleExpression(output, properties, zoom);
    }
    case 'interpolate': {
      const input = evaluateStyleExpression(operands[1], properties, zoom);
      let lowerStop = operands[2];
      let lowerOutput = evaluateStyleExpression(operands[3], properties, zoom);
      if (input <= lowerStop) return lowerOutput;

      for (let operandIndex = 4; operandIndex < operands.length; operandIndex += 2) {
        const upperStop = operands[operandIndex];
        const upperOutput = evaluateStyleExpression(operands[operandIndex + 1], properties, zoom);
        if (input <= upperStop) {
          const interpolationFraction = (input - lowerStop) / (upperStop - lowerStop);
          return lowerOutput + (upperOutput - lowerOutput) * interpolationFraction;
        }
        lowerStop = upperStop;
        lowerOutput = upperOutput;
      }
      return lowerOutput;
    }
    default:
      throw new Error(`Unsupported style expression operator: ${operator}`);
  }
}

function vehicleState(trustedUntilMilliseconds = 5000) {
  return {
    serverClockOffsetMilliseconds: 0,
    vehicles: {
      startsAtMilliseconds: startTimeMilliseconds,
      trustedUntilMilliseconds,
      list: [
        {
          id: 'bus-1',
          line: '6A',
          positions: [{longitude: 19.26, latitude: 42.44, directionDegrees: 90}]
        }
      ]
    }
  };
}

function vehicle(id, line) {
  return {
    id,
    line,
    positions: [{longitude: 19.26, latitude: 42.44, directionDegrees: 90}]
  };
}

function vehicleStateWithVehicles(vehicles, trustedUntilMilliseconds = 5000) {
  return {
    serverClockOffsetMilliseconds: 0,
    vehicles: {
      startsAtMilliseconds: startTimeMilliseconds,
      trustedUntilMilliseconds,
      list: vehicles
    }
  };
}

test('transport layers configure bus symbols, car-park badges and route number labels', () => {
  const originalDocumentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const drawingCalls = [];
  const imageData = {width: 22, height: 18, data: new Uint8ClampedArray(22 * 18 * 4)};
  const drawingContext = {
    scale: (x, y) => drawingCalls.push(['scale', x, y]),
    beginPath: () => drawingCalls.push(['beginPath']),
    moveTo: (x, y) => drawingCalls.push(['moveTo', x, y]),
    lineTo: (x, y) => drawingCalls.push(['lineTo', x, y]),
    closePath: () => drawingCalls.push(['closePath']),
    roundRect: (x, y, width, height, radius) => drawingCalls.push(['roundRect', x, y, width, height, radius]),
    fill: () => drawingCalls.push(['fill']),
    stroke: () => drawingCalls.push(['stroke']),
    getImageData: (x, y, width, height) => {
      drawingCalls.push(['getImageData', x, y, width, height]);
      return imageData;
    },
    createImageData: (width, height) => ({
      width,
      height,
      data: new Uint8ClampedArray(width * height * 4)
    })
  };
  const canvases = [];
  const images = new Map();
  const imageStyles = new Map();
  const sources = new Map();
  const sourceUpdates = new Map();
  const layers = new Map();
  const layerInsertions = [];
  const movedLayerIds = [];
  const map = {
    addSource: (sourceId, source) => sources.set(sourceId, source),
    getSource: sourceId => ({setData: data => sourceUpdates.set(sourceId, data)}),
    addLayer: (layer, layerBeforeId) => {
      layers.set(layer.id, layer);
      layerInsertions.push([layer.id, layerBeforeId]);
    },
    moveLayer: layerId => movedLayerIds.push(layerId),
    hasImage: imageId => images.has(imageId),
    addImage: (imageId, image, options) => {
      images.set(imageId, {image, options});
      imageStyles.set(imageId, {
        fillStyle: drawingContext.fillStyle,
        strokeStyle: drawingContext.strokeStyle,
        lineWidth: drawingContext.lineWidth
      });
    },
    setFilter: () => {},
    setPaintProperty: () => {},
    setLayoutProperty: () => {}
  };
  globalThis.document = {
    createElement: elementName => {
      assert.equal(elementName, 'canvas');
      const canvas = {
        width: 0,
        height: 0,
        getContext: contextType => {
          assert.equal(contextType, '2d');
          return drawingContext;
        }
      };
      canvases.push(canvas);
      return canvas;
    }
  };

  try {
    installTransport(map);
    moveTransportLayersToTop(map);

    const directionImage = images.get('bus-direction');
    assert.strictEqual(directionImage.image, imageData);
    assert.deepEqual(directionImage.options, {pixelRatio: 2});
    assert.equal(directionImage.image.width, 22);
    assert.equal(directionImage.image.height, 18);
    assert.equal(canvases[0].width, 22);
    assert.equal(canvases[0].height, 18);
    assert.deepEqual(drawingCalls.slice(0, 9), [
      ['scale', 2, 2],
      ['beginPath'],
      ['moveTo', 5.5, 0.6],
      ['lineTo', 10.3, 8.4],
      ['lineTo', 0.7, 8.4],
      ['closePath'],
      ['fill'],
      ['stroke'],
      ['getImageData', 0, 0, 22, 18]
    ]);
    assert.deepEqual(imageStyles.get('bus-direction'), {
      fillStyle: '#FFD166',
      strokeStyle: '#17212B',
      lineWidth: 1.2
    });

    const busLayer = layers.get('transport-buses');
    assert.equal(busLayer.paint['circle-radius'], 13);
    assert.equal(busLayer.paint['circle-color'], '#1769AA');
    assert.equal(busLayer.paint['circle-stroke-width'], 2);
    assert.equal(busLayer.paint['circle-stroke-color'], '#ffffff');

    const lineLayer = layers.get('transport-routes');
    const textSizeExpression = lineLayer.layout['text-size'];
    assert.equal(evaluateStyleExpression(textSizeExpression, {line: '8|53'}), 8);
    assert.equal(evaluateStyleExpression(textSizeExpression, {line: '19'}), 11);
    assert.equal(lineLayer.layout['text-font'][0], 'Open Sans Semibold');
    assert.equal(lineLayer.paint['text-color'], '#ffffff');
    assert.equal('text-halo-width' in lineLayer.paint, false);

    const directionLayer = layers.get('transport-bus-directions');
    assert.equal(directionLayer.layout['icon-image'], 'bus-direction');
    assert.deepEqual(directionLayer.layout['icon-rotate'], ['get', 'bearing']);
    assert.equal(directionLayer.layout['icon-rotation-alignment'], 'map');
    assert.deepEqual(directionLayer.layout['icon-offset'], [0, -17]);
    assert.equal(directionLayer.layout['icon-allow-overlap'], true);
    assert.equal(directionLayer.layout['icon-ignore-placement'], true);
    assert.equal('text-field' in directionLayer.layout, false);

    assert.deepEqual(sources.get('transport-car-parks'), {type: 'geojson', data: emptyFeatureCollection});
    assert.deepEqual(images.get('car-park-spots').options, {
      pixelRatio: 2,
      stretchX: [[19, 21]],
      content: [2, 2, 38, 34]
    });
    assert.deepEqual(images.get('car-park-full').options, images.get('car-park-spots').options);
    assert.equal(canvases[1].width, 40);
    assert.equal(canvases[1].height, 36);

    const carParkMarkerLayer = layers.get('transport-car-park-markers');
    assert.ok(carParkMarkerLayer, 'live car parks need a dedicated P-marker layer');
    assert.equal(carParkMarkerLayer.source, 'transport-car-parks');
    assert.equal(carParkMarkerLayer.layout['icon-image'], 'place-parking');
    assert.equal(carParkMarkerLayer.layout['icon-allow-overlap'], true);
    assert.equal(carParkMarkerLayer.layout['icon-ignore-placement'], true);
    assert.equal('minzoom' in carParkMarkerLayer, false);

    const carParkLayer = layers.get('transport-car-parks');
    assert.equal(carParkLayer.type, 'symbol');
    assert.equal(carParkLayer.source, 'transport-car-parks');
    assert.deepEqual(carParkLayer.layout['icon-image'], ['case', ['get', 'isFull'], 'car-park-full', 'car-park-spots']);
    assert.equal(carParkLayer.layout['icon-text-fit'], 'both');
    assert.deepEqual(carParkLayer.layout['text-offset'], [1, -1]);
    assert.equal(carParkLayer.layout['icon-allow-overlap'], true);
    assert.equal(carParkLayer.layout['text-allow-overlap'], true);
    assert.equal(carParkLayer.layout['text-font'][0], 'Open Sans Semibold');
    assert.equal(carParkLayer.layout['text-size'], 11);
    const layerIds = [...layers.keys()];
    assert.ok(layerIds.indexOf('transport-car-park-markers') < layerIds.indexOf('transport-car-parks'));
    assert.ok(layerIds.indexOf('transport-car-parks') < layerIds.indexOf('transport-buses'));
    assert.deepEqual(sources.get('transport-selected-line'), {type: 'geojson', data: emptyFeatureCollection});
    assert.deepEqual(sources.get('transport-selected-line-numbers'), {type: 'geojson', data: emptyFeatureCollection});
    assert.deepEqual(
      layerInsertions.filter(([layerId]) =>
        layerId === 'transport-selected-line-casing' ||
        layerId === 'transport-selected-line' ||
        layerId === 'transport-selected-line-numbers'
      ),
      [
        ['transport-selected-line-casing', 'transport-stops'],
        ['transport-selected-line', 'transport-stops'],
        ['transport-selected-line-numbers', 'transport-buses']
      ]
    );
    const selectedLineNumbersLayer = layers.get('transport-selected-line-numbers');
    assert.equal(selectedLineNumbersLayer.source, 'transport-selected-line-numbers');
    const textFieldExpression = selectedLineNumbersLayer.layout['text-field'];
    assert.deepEqual(textFieldExpression.slice(0, 2), ['step', ['zoom']]);
    assert.equal(evaluateStyleExpression(textFieldExpression, {number: '15', zoomBand: 15}, 15.5), '15');
    assert.equal(evaluateStyleExpression(textFieldExpression, {number: '15', zoomBand: 15}, 16.2), '');
    assert.equal('symbol-placement' in selectedLineNumbersLayer.layout, false);
    assert.deepEqual(selectedLineNumbersLayer.layout['symbol-sort-key'], ['get', 'lineNumberOrder']);
    assert.equal('text-offset' in selectedLineNumbersLayer.layout, false);
    assert.equal(selectedLineNumbersLayer.layout['text-rotation-alignment'], 'map');
    assert.deepEqual(selectedLineNumbersLayer.layout['text-rotate'], ['get', 'textRotationDegrees']);
    assert.equal(selectedLineNumbersLayer.layout['text-allow-overlap'], false);
    const selectedLineLayer = layers.get('transport-selected-line');
    const selectedLineCasingLayer = layers.get('transport-selected-line-casing');
    const strandProperties = {strandOffsetPixels: 14};
    const strandOffsetExpression = selectedLineLayer.paint['line-offset'];
    assert.deepEqual(selectedLineCasingLayer.paint['line-offset'], strandOffsetExpression);
    assert.equal(evaluateStyleExpression(strandOffsetExpression, strandProperties, 12), 0);
    assert.equal(evaluateStyleExpression(strandOffsetExpression, strandProperties, 14), 0);
    assert.equal(evaluateStyleExpression(strandOffsetExpression, strandProperties, 15), 7);
    assert.equal(evaluateStyleExpression(strandOffsetExpression, strandProperties, 16), 14);
    assert.equal(evaluateStyleExpression(selectedLineLayer.paint['line-width'], {}, 12), 2);
    assert.equal(evaluateStyleExpression(selectedLineLayer.paint['line-width'], {}, 14), 3);
    assert.equal(evaluateStyleExpression(selectedLineLayer.paint['line-width'], {}, 16), 5);
    assert.ok(Math.abs(evaluateStyleExpression(selectedLineCasingLayer.paint['line-width'], {}, 12) - 2.8) < 1e-10);
    assert.ok(Math.abs(evaluateStyleExpression(selectedLineCasingLayer.paint['line-width'], {}, 14) - 4.2) < 1e-10);
    assert.equal(evaluateStyleExpression(selectedLineCasingLayer.paint['line-width'], {}, 16), 7);
    for (const layerId of ['transport-selected-line-casing', 'transport-selected-line']) {
      assert.equal(layers.get(layerId).layout['line-cap'], 'round');
      assert.equal(layers.get(layerId).layout['line-join'], 'round');
    }
    assert.ok(layerIds.indexOf('transport-selected-bus') > layerIds.indexOf('transport-buses'));
    assert.ok(transportLayerIds.indexOf('transport-selected-line') <
      transportLayerIds.indexOf('transport-selected-line-numbers'));
    assert.ok(transportLayerIds.indexOf('transport-selected-line-numbers') <
      transportLayerIds.indexOf('transport-buses'));
    assert.ok(layerIds.includes('transport-selected-stop'));

    const selectedRouteFeature = {
      type: 'Feature',
      properties: {lineEntityId: 'line/5', colour: '#123456'},
      geometry: {type: 'LineString', coordinates: [[19, 42], [19.00005, 42]]}
    };
    const selectedLines = [{number: '5', route: {colour: '#123456', features: [selectedRouteFeature]}}];
    const transport = new LiveTransport(map);
    transport.selectLines({lines: selectedLines});

    const lineNumberFeatures = sourceUpdates.get('transport-selected-line-numbers').features;
    assert.deepEqual(lineNumberFeatures.map(({properties}) => properties.zoomBand), [12, 13, 14, 15, 16, 17, 18]);
    assert.deepEqual(lineNumberFeatures[0].properties, {
      number: '5',
      colour: '#123456',
      textRotationDegrees: 0,
      lineNumberOrder: 0,
      zoomBand: 12
    });
    assert.equal(lineNumberFeatures[0].geometry.type, 'Point');
    assert.ok(Math.abs(lineNumberFeatures[0].geometry.coordinates[0] - 19.000025) < 1e-8);
    assert.ok(Math.abs(lineNumberFeatures[0].geometry.coordinates[1] - 42) < 1e-8);
    const canvasCountAfterLineChipRegistration = canvases.length;
    transport.selectLines({lines: selectedLines});
    assert.equal(canvases.length, canvasCountAfterLineChipRegistration);

    const reversingRouteFeature = {
      ...selectedRouteFeature,
      geometry: {type: 'LineString', coordinates: [[19, 42], [19.01, 42], [19, 42]]}
    };
    transport.selectLines({
      lines: [{number: '5', route: {colour: '#123456', features: [reversingRouteFeature]}}]
    });
    assert.deepEqual(
      sourceUpdates.get('transport-selected-line').features.map(feature => feature.geometry.coordinates),
      [
        [[19, 42], [19.01, 42]],
        [[19, 42], [19.01, 42]]
      ]
    );

    const anchorAlignedRouteFeature = {
      ...selectedRouteFeature,
      geometry: {type: 'LineString', coordinates: [[19, 42], [19.005, 42], [19.01, 42]]}
    };
    transport.selectLines({
      lines: [{number: '5', route: {colour: '#123456', features: [anchorAlignedRouteFeature]}}],
      anchorCoordinate: [19.005, 42]
    });
    const anchorAlignedLineNumber = sourceUpdates.get('transport-selected-line-numbers').features[0];
    assert.ok(Math.abs(anchorAlignedLineNumber.geometry.coordinates[0] - 19.005) < 1e-8);
    assert.ok(Math.abs(anchorAlignedLineNumber.geometry.coordinates[1] - 42) < 1e-8);

    assert.deepEqual(movedLayerIds, transportLayerIds);
    assert.equal(transportLayerIds.length, layerIds.length);
    assert.deepEqual([...transportLayerIds].sort(), [...layerIds].sort());
  } finally {
    if (originalDocumentDescriptor) {
      Object.defineProperty(globalThis, 'document', originalDocumentDescriptor);
    } else {
      delete globalThis.document;
    }
  }
});

test('selecting a line merges nearby variants for its strand and number anchors', () => {
  const environment = createEnvironment();
  const sharedRoadPath = [[19, 42], [19, 42.01]];
  const nearbyReversePath = [[19.00024, 42.01], [19.00024, 42]];
  const route = {
    colour: '#D64545',
    features: [sharedRoadPath, nearbyReversePath].map(coordinates => ({
      type: 'Feature',
      properties: {lineEntityId: 'line/19', colour: '#D64545'},
      geometry: {type: 'LineString', coordinates}
    }))
  };

  environment.transport.selectVehicle({vehicleId: 'vehicle-1', liveLine: '19', route});

  const drawnPaths = environment.selectedLineUpdates.at(-1).features;
  assert.deepEqual(drawnPaths.map(({geometry}) => geometry.coordinates), [sharedRoadPath]);
  const numberAnchors = environment.selectedLineNumberUpdates.at(-1).features;
  assert.ok(numberAnchors.length > 0);
  assert.ok(numberAnchors.every(({geometry}) => Math.abs(geometry.coordinates[0] - 19) < 1e-8));
});

function createEnvironment(requestLiveStreamURL = async () => 'https://live.example.com/Watch') {
  const updates = [];
  const carParkUpdates = [];
  const selectedLineUpdates = [];
  const selectedLineNumberUpdates = [];
  const visibility = new Map();
  const paintProperties = new Map();
  const filters = new Map();
  const scheduledTasks = new Map();
  const stateReceivers = [];
  let currentTimeMilliseconds = startTimeMilliseconds;
  let isPageActive = true;
  let streamStartCount = 0;
  let streamStopCount = 0;
  let nextTimerId = 0;
  const map = {
    getSource: sourceId => {
      const sourceUpdates = sourceId === 'transport-car-parks'
        ? carParkUpdates
        : sourceId === 'transport-selected-line'
          ? selectedLineUpdates
          : sourceId === 'transport-selected-line-numbers'
            ? selectedLineNumberUpdates
            : updates;
      return {setData: data => sourceUpdates.push(data)};
    },
    hasImage: () => true,
    setLayoutProperty: (layerId, property, value) => visibility.set(layerId, {property, value}),
    setPaintProperty: (layerId, property, value) => paintProperties.set(`${layerId}:${property}`, value),
    setFilter: (layerId, filter) => filters.set(layerId, filter)
  };
  const transport = new LiveTransport(map, {
    requestLiveStreamURL,
    streamFactory: ({onState}) => {
      stateReceivers.push(onState);
      return {
        start: () => streamStartCount++,
        stop: () => streamStopCount++
      };
    },
    schedule: (callback, delayMilliseconds) => {
      const timerId = ++nextTimerId;
      scheduledTasks.set(timerId, {callback, delayMilliseconds});
      return timerId;
    },
    cancel: timerId => scheduledTasks.delete(timerId),
    now: () => currentTimeMilliseconds,
    isPageActive: () => isPageActive
  });
  return {
    transport,
    updates,
    carParkUpdates,
    selectedLineUpdates,
    selectedLineNumberUpdates,
    visibility,
    paintProperties,
    filters,
    scheduledTasks,
    stateReceivers,
    setNow: nowMilliseconds => {
      currentTimeMilliseconds = nowMilliseconds;
    },
    setPageActive: isActive => {
      isPageActive = isActive;
    },
    get streamStartCount() {
      return streamStartCount;
    },
    get streamStopCount() {
      return streamStopCount;
    }
  };
}

test('transport does not start a stream or timer for a host without a live stream', () => {
  const environment = createEnvironment(null);

  environment.transport.setEnabled(true);

  assert.equal(environment.streamStartCount, 0);
  assert.equal(environment.scheduledTasks.size, 0);
});

test('enabling starts the stream and a 100 ms tick publishes live vehicles', () => {
  const environment = createEnvironment();

  environment.transport.setEnabled(true);
  assert.equal(environment.streamStartCount, 1);
  assert.equal([...environment.scheduledTasks.values()][0].delayMilliseconds, 100);

  environment.stateReceivers[0](vehicleState());
  [...environment.scheduledTasks.values()][0].callback();
  assert.deepEqual(environment.updates.at(-1).features[0].properties, {id: 'bus-1', line: '6A', bearing: 90});
});

test('a selected stop publishes only its live line buses while Transport is off', () => {
  const environment = createEnvironment();
  const stopWatching = environment.transport.watchVehicleChanges({onChange: () => {}});
  const selectedLines = [
    {number: '6A', route: {colour: '#123456'}},
    {number: '19', route: {colour: '#abcdef'}}
  ];
  environment.transport.selectLines({lines: selectedLines, stopEntityId: 'stop/1'});
  environment.stateReceivers[0](vehicleStateWithVehicles([
    vehicle('bus-6a', '6A'),
    vehicle('bus-19', '19'),
    vehicle('bus-99', '99')
  ]));
  [...environment.scheduledTasks.values()][0].callback();

  assert.deepEqual(environment.updates.at(-1).features.map(({properties}) => properties.line), ['6A', '19']);
  const visibleLayerIds = [...environment.visibility]
    .filter(([, {value}]) => value === 'visible')
    .map(([layerId]) => layerId)
    .sort();
  assert.deepEqual(visibleLayerIds, [
    'transport-selected-line-casing',
    'transport-selected-line',
    'transport-selected-stop',
    'transport-selected-line-numbers',
    'transport-buses',
    'transport-selected-bus',
    'transport-routes',
    'transport-bus-directions'
  ].sort());

  environment.transport.selectLines({lines: [selectedLines[0]], stopEntityId: 'stop/1'});
  [...environment.scheduledTasks.values()][0].callback();
  assert.deepEqual(environment.updates.at(-1).features.map(({properties}) => properties.line), ['6A']);

  environment.transport.clearSelection();
  assert.deepEqual(environment.updates.at(-1), emptyFeatureCollection);
  assert.ok([...environment.visibility.values()].every(({value}) => value === 'none'));
  stopWatching();
});

test('a selected bus publishes only its live line buses while Transport is off', () => {
  const environment = createEnvironment();
  const stopWatching = environment.transport.watchVehicleChanges({vehicleId: 'bus-6a', onChange: () => {}});
  environment.transport.selectLines({
    lines: [{number: '6A', route: {colour: '#123456'}}],
    vehicleId: 'bus-6a'
  });
  environment.stateReceivers[0](vehicleStateWithVehicles([
    vehicle('bus-6a', '6A'),
    vehicle('bus-6a-2', '6A'),
    vehicle('bus-99', '99')
  ]));
  [...environment.scheduledTasks.values()][0].callback();

  assert.deepEqual(
    environment.updates.at(-1)?.features.map(({properties}) => properties.line),
    ['6A', '6A'],
    'a selected bus should keep every live bus from its line visible'
  );
  assert.deepEqual(environment.filters.get('transport-selected-bus'), ['==', ['get', 'id'], 'bus-6a']);
  const visibleLayerIds = [...environment.visibility]
    .filter(([, {value}]) => value === 'visible')
    .map(([layerId]) => layerId)
    .sort();
  assert.deepEqual(visibleLayerIds, [
    'transport-selected-line-casing',
    'transport-selected-line',
    'transport-selected-stop',
    'transport-selected-line-numbers',
    'transport-buses',
    'transport-selected-bus',
    'transport-routes',
    'transport-bus-directions'
  ].sort());
  stopWatching();
});

test('selected-stop buses disappear when their live data expires while Transport is off', () => {
  const environment = createEnvironment();
  environment.transport.selectLines({
    lines: [{number: '6A', route: {colour: '#123456'}}],
    stopEntityId: 'stop/1'
  });
  const stopWatching = environment.transport.watchVehicleChanges({onChange: () => {}});
  environment.stateReceivers[0](vehicleState());
  [...environment.scheduledTasks.values()][0].callback();

  environment.setNow(5000);
  [...environment.scheduledTasks.values()][0].callback();

  assert.deepEqual(environment.updates.at(-1), emptyFeatureCollection);
  stopWatching();
});

test('a bus is removed when its trusted-until time passes', () => {
  const environment = createEnvironment();
  environment.transport.setEnabled(true);
  environment.stateReceivers[0](vehicleState());
  [...environment.scheduledTasks.values()][0].callback();

  environment.setNow(5000);
  [...environment.scheduledTasks.values()][0].callback();
  assert.deepEqual(environment.updates.at(-1), emptyFeatureCollection);
});

test('live vehicle counts include every bus in the stream, not just buses in a viewport', () => {
  const environment = createEnvironment();
  environment.transport.setEnabled(true);
  environment.stateReceivers[0](vehicleStateWithVehicles([
    vehicle('bus-1', '19'),
    vehicle('bus-2', '19'),
    vehicle('bus-3', '6A')
  ]));
  [...environment.scheduledTasks.values()][0].callback();

  assert.deepEqual([...environment.transport.vehicleCountsByLine()], [['19', 2], ['6A', 1]]);
  assert.equal(environment.transport.hasVehicle('bus-2'), true);
  assert.equal(environment.transport.hasVehicle('bus-off-screen'), false);
});

test('vehicle watchers report count and picked-vehicle changes once, including absence and return', () => {
  const environment = createEnvironment();
  const updates = [];
  const stopWatching = environment.transport.watchVehicleChanges({
    vehicleId: 'bus-1',
    onChange: ({vehicleCountsByLine, hasVehicle}) => updates.push({
      counts: [...vehicleCountsByLine],
      hasVehicle
    })
  });

  environment.stateReceivers[0](vehicleStateWithVehicles([
    vehicle('bus-1', '19'),
    vehicle('bus-2', '19')
  ]));
  [...environment.scheduledTasks.values()][0].callback();
  [...environment.scheduledTasks.values()][0].callback();
  assert.equal(updates.length, 1, 'an unchanged view tick must not notify the watcher');

  environment.stateReceivers[0](vehicleStateWithVehicles([
    vehicle('bus-2', '19'),
    vehicle('bus-3', '19')
  ]));
  [...environment.scheduledTasks.values()][0].callback();
  assert.deepEqual(updates.at(-1), {counts: [['19', 2]], hasVehicle: false});
  [...environment.scheduledTasks.values()][0].callback();
  assert.equal(updates.length, 2, 'a repeated absent view tick must not notify the watcher');

  environment.stateReceivers[0](vehicleStateWithVehicles([
    vehicle('bus-1', '19'),
    vehicle('bus-2', '19'),
    vehicle('bus-3', '19')
  ]));
  [...environment.scheduledTasks.values()][0].callback();
  assert.deepEqual(updates.at(-1), {counts: [['19', 3]], hasVehicle: true});
  assert.equal(updates.length, 3);

  environment.setNow(5000);
  [...environment.scheduledTasks.values()][0].callback();
  assert.deepEqual(updates.at(-1), {counts: [], hasVehicle: false});
  assert.equal(updates.length, 4, 'vehicle expiry must report the changed state');
  assert.deepEqual(environment.updates, [], 'a card-only watcher must not publish hidden map features');
  stopWatching();
  assert.equal(environment.streamStopCount, 1, 'unsubscribing the last card watcher must stop the stream');
});

test('pausing stops the stream and clears buses without hiding the stops', () => {
  const environment = createEnvironment();
  environment.transport.setEnabled(true);
  environment.stateReceivers[0](vehicleState());
  [...environment.scheduledTasks.values()][0].callback();

  environment.transport.pause();
  environment.transport.pause();
  assert.equal(environment.streamStopCount, 1);
  assert.equal(environment.scheduledTasks.size, 0);
  assert.deepEqual(environment.updates.at(-1), emptyFeatureCollection);
  assert.equal(environment.visibility.get('transport-stops').value, 'visible');
});

test('car-park badges and watchers update only when numbers change', () => {
  const environment = createEnvironment();
  const watcherUpdates = [];
  environment.transport.setCarParks([{entityId: 'way/parking-5', ref: '5', coordinates: [19.26, 42.44]}]);
  const stopWatching = environment.transport.watchCarParkNumbers(numbers => watcherUpdates.push(numbers));
  environment.transport.setEnabled(true);
  environment.stateReceivers[0]({
    ...vehicleState(),
    carParks: {
      trustedUntilMilliseconds: 5000,
      list: [{id: '5', freeSpots: 118}]
    }
  });
  [...environment.scheduledTasks.values()][0].callback();
  [...environment.scheduledTasks.values()][0].callback();

  assert.deepEqual(environment.carParkUpdates.at(-1), {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {entityId: 'way/parking-5', label: '118', isFull: false},
        geometry: {type: 'Point', coordinates: [19.26, 42.44]}
      }
    ]
  });
  assert.equal(environment.carParkUpdates.length, 1);
  assert.equal(watcherUpdates.length, 1);

  const lateWatcherUpdates = [];
  const stopLateWatching = environment.transport.watchCarParkNumbers(numbers => lateWatcherUpdates.push(numbers));
  [...environment.scheduledTasks.values()][0].callback();
  assert.equal(environment.carParkUpdates.length, 1);
  assert.equal(watcherUpdates.length, 1);
  assert.equal(lateWatcherUpdates.length, 1);
  assert.deepEqual([...lateWatcherUpdates[0]], [['5', 118]]);

  environment.stateReceivers[0]({
    ...vehicleState(),
    carParks: {
      trustedUntilMilliseconds: 5000,
      list: [{id: '5', freeSpots: 117}]
    }
  });
  [...environment.scheduledTasks.values()][0].callback();
  assert.equal(environment.carParkUpdates.length, 2);
  assert.equal(watcherUpdates.length, 2);
  assert.equal(lateWatcherUpdates.length, 2);
  assert.deepEqual([...watcherUpdates.at(-1)], [['5', 117]]);

  environment.transport.pause();
  assert.deepEqual(environment.carParkUpdates.at(-1), emptyFeatureCollection);
  stopLateWatching();
  stopWatching();
});

test('car-park watchers run the stream with Transport off until the last watcher stops', () => {
  const environment = createEnvironment();
  const firstUpdates = [];
  const secondUpdates = [];
  const stopFirstWatcher = environment.transport.watchCarParkNumbers(numbers => firstUpdates.push(numbers));
  const stopSecondWatcher = environment.transport.watchCarParkNumbers(numbers => secondUpdates.push(numbers));

  assert.equal(environment.streamStartCount, 1);
  environment.stateReceivers[0]({
    ...vehicleState(),
    carParks: {
      trustedUntilMilliseconds: 5000,
      list: [{id: '5', freeSpots: 118}]
    }
  });
  [...environment.scheduledTasks.values()][0].callback();

  assert.deepEqual([...firstUpdates[0]], [['5', 118]]);
  assert.deepEqual([...secondUpdates[0]], [['5', 118]]);
  assert.deepEqual(environment.updates, []);
  assert.deepEqual(environment.carParkUpdates, []);
  assert.equal(environment.visibility.size, 0);

  environment.setNow(5000);
  [...environment.scheduledTasks.values()][0].callback();
  assert.deepEqual([...firstUpdates.at(-1)], []);
  assert.deepEqual([...secondUpdates.at(-1)], []);

  stopFirstWatcher();
  assert.equal(environment.streamStopCount, 0);
  stopSecondWatcher();
  assert.equal(environment.streamStopCount, 1);
  assert.equal(environment.scheduledTasks.size, 0);
});

test('car-park watchers wait for an active page and resume when it becomes active', () => {
  const environment = createEnvironment();
  environment.setPageActive(false);
  const stopWatching = environment.transport.watchCarParkNumbers(() => {});

  assert.equal(environment.streamStartCount, 0);
  environment.transport.resume();
  assert.equal(environment.streamStartCount, 0);

  environment.setPageActive(true);
  environment.transport.resume();
  assert.equal(environment.streamStartCount, 1);

  environment.setPageActive(false);
  environment.transport.pause();
  assert.equal(environment.streamStopCount, 1);
  stopWatching();
});

test('resuming starts the stream again without duplicating its timer', () => {
  const environment = createEnvironment();
  environment.transport.setEnabled(true);
  environment.transport.pause();
  environment.transport.resume();
  environment.transport.resume();
  assert.equal(environment.streamStartCount, 2);
  assert.equal(environment.scheduledTasks.size, 1);
  environment.stateReceivers[1](vehicleState());
  [...environment.scheduledTasks.values()][0].callback();
  assert.equal(environment.updates.at(-1).features.length, 1);
});

test('disabling clears buses and hides transport layers', () => {
  const environment = createEnvironment();
  environment.transport.setEnabled(true);
  environment.stateReceivers[0](vehicleState());
  [...environment.scheduledTasks.values()][0].callback();

  environment.transport.setEnabled(false);
  assert.equal(environment.streamStopCount, 1);
  assert.equal(environment.scheduledTasks.size, 0);
  assert.deepEqual(environment.updates.at(-1), emptyFeatureCollection);
  assert.deepEqual([...environment.visibility.entries()], transportLayerIds.map(layerId => [
    layerId,
    {property: 'visibility', value: 'none'}
  ]));
});

test('selecting a vehicle emphasizes its line and clearing selection restores transport paint', () => {
  const environment = createEnvironment();
  const routeFeature = {
    type: 'Feature',
    properties: {lineEntityId: 'line/19', colour: '#D64545'},
    geometry: {type: 'LineString', coordinates: [[19, 42], [19.01, 42]]}
  };
  const route = {colour: '#D64545', features: [routeFeature], stopIds: new Set(['stop/1'])};

  environment.transport.selectVehicle({vehicleId: 'vehicle-1', liveLine: '19', route});

  assert.deepEqual(environment.selectedLineUpdates.at(-1), {
    type: 'FeatureCollection',
    features: [{
      ...routeFeature,
      properties: {
        ...routeFeature.properties,
        number: '19',
        strandOffsetPixels: 0
      }
    }]
  });
  const selectedLineNumberFeature = environment.selectedLineNumberUpdates.at(-1).features[0];
  assert.deepEqual(selectedLineNumberFeature.properties, {
    number: '19',
    colour: '#D64545',
    textRotationDegrees: 0,
    lineNumberOrder: 0,
    zoomBand: 12
  });
  assert.equal(selectedLineNumberFeature.geometry.type, 'Point');
  assert.deepEqual(selectedLineNumberFeature.geometry.coordinates, [19, 42]);
  assert.deepEqual(routeFeature.properties, {lineEntityId: 'line/19', colour: '#D64545'});
  assert.deepEqual(environment.filters.get('transport-selected-bus'), ['==', ['get', 'id'], 'vehicle-1']);
  assert.deepEqual(environment.paintProperties.get('transport-buses:circle-color'), [
    'match', ['get', 'line'], '19', '#D64545', '#1769AA'
  ]);
  assert.deepEqual(environment.paintProperties.get('transport-buses:circle-opacity'), [
    'case', ['in', ['get', 'line'], ['literal', ['19']]], 1, 0.33
  ]);
  assert.deepEqual(environment.paintProperties.get('transport-stops:circle-opacity'), [
    'case', ['in', ['get', 'entityId'], ['literal', ['stop/1']]], 1, 0.33
  ]);
  assert.equal(environment.paintProperties.get('transport-car-parks:icon-opacity'), 0.33);

  environment.transport.clearSelection();

  assert.deepEqual(environment.selectedLineUpdates.at(-1), emptyFeatureCollection);
  assert.deepEqual(environment.selectedLineNumberUpdates.at(-1), emptyFeatureCollection);
  assert.deepEqual(environment.filters.get('transport-selected-bus'), ['==', ['get', 'id'], '']);
  assert.equal(environment.paintProperties.get('transport-buses:circle-color'), '#1769AA');
  assert.equal(environment.paintProperties.get('transport-buses:circle-opacity'), 1);
  assert.equal(environment.paintProperties.get('transport-stops:circle-radius'), 5);
  assert.equal(environment.paintProperties.get('transport-stops:circle-stroke-width'), 2);
  assert.equal(environment.paintProperties.get('transport-stops:circle-opacity'), 1);
  assert.equal(environment.paintProperties.get('transport-car-parks:icon-opacity'), 1);
});

test('selecting multiple lines gives routes numbered centered strands and clears the stop selection', () => {
  const environment = createEnvironment();
  const firstLineFeature = {
    type: 'Feature',
    properties: {lineEntityId: 'line/2', colour: '#123456'},
    geometry: {type: 'LineString', coordinates: [[19, 42], [19.01, 42.01]]}
  };
  const secondLineFeature = {
    type: 'Feature',
    properties: {lineEntityId: 'line/19', colour: '#abcdef'},
    geometry: {type: 'LineString', coordinates: [[19, 42], [19.01, 42.01]]}
  };
  const thirdLineFeature = {
    type: 'Feature',
    properties: {lineEntityId: 'line/20', colour: '#fedcba'},
    geometry: {type: 'LineString', coordinates: [[19, 42], [19.01, 42.01]]}
  };
  const lines = [
    {
      number: '2',
      route: {colour: '#123456', features: [firstLineFeature], stopIds: new Set(['stop/2', 'stop/shared'])}
    },
    {
      number: '19',
      route: {colour: '#abcdef', features: [secondLineFeature], stopIds: new Set(['stop/19', 'stop/shared'])}
    },
    {
      number: '20',
      route: {colour: '#fedcba', features: [thirdLineFeature], stopIds: new Set(['stop/20'])}
    }
  ];

  environment.transport.selectLines({lines, stopEntityId: 'stop/picked'});

  assert.deepEqual(environment.selectedLineUpdates.at(-1), {
    type: 'FeatureCollection',
    features: [
      {
        ...firstLineFeature,
        properties: {
          ...firstLineFeature.properties,
          number: '2',
          strandOffsetPixels: -5
        }
      },
      {
        ...secondLineFeature,
        properties: {
          ...secondLineFeature.properties,
          number: '19',
          strandOffsetPixels: 0
        }
      },
      {
        ...thirdLineFeature,
        properties: {
          ...thirdLineFeature.properties,
          number: '20',
          strandOffsetPixels: 5
        }
      }
    ]
  });
  const selectedLineNumberFeatures = environment.selectedLineNumberUpdates.at(-1).features;
  const firstAnchorByLineNumber = new Map();
  for (const feature of selectedLineNumberFeatures) {
    if (!firstAnchorByLineNumber.has(feature.properties.number)) {
      firstAnchorByLineNumber.set(feature.properties.number, feature);
    }
  }
  assert.deepEqual([...firstAnchorByLineNumber.keys()], ['2', '19', '20']);
  assert.ok(firstAnchorByLineNumber.get('2').geometry.coordinates[1] <
    firstAnchorByLineNumber.get('19').geometry.coordinates[1]);
  assert.ok(firstAnchorByLineNumber.get('19').geometry.coordinates[1] <
    firstAnchorByLineNumber.get('20').geometry.coordinates[1]);
  assert.deepEqual([...firstAnchorByLineNumber.values()].map(({properties}) => properties.colour), [
    '#123456', '#abcdef', '#fedcba'
  ]);
  assert.deepEqual([...firstAnchorByLineNumber.values()].map(({properties}) => properties.lineNumberOrder), [0, 1, 2]);
  assert.deepEqual(environment.filters.get('transport-selected-bus'), ['==', ['get', 'id'], '']);
  assert.deepEqual(environment.filters.get('transport-selected-stop'), ['==', ['get', 'entityId'], 'stop/picked']);
  assert.deepEqual(environment.paintProperties.get('transport-buses:circle-color'), [
    'match', ['get', 'line'], '2', '#123456', '19', '#abcdef', '20', '#fedcba', '#1769AA'
  ]);
  assert.deepEqual(environment.paintProperties.get('transport-buses:circle-opacity'), [
    'case', ['in', ['get', 'line'], ['literal', ['2', '19', '20']]], 1, 0.33
  ]);
  assert.deepEqual(environment.paintProperties.get('transport-stops:circle-opacity'), [
    'case', ['in', ['get', 'entityId'], ['literal', ['stop/picked', 'stop/2', 'stop/shared', 'stop/19', 'stop/20']]], 1, 0.33
  ]);
  assert.deepEqual(environment.paintProperties.get('transport-stops:circle-radius'), [
    'case', ['==', ['get', 'entityId'], 'stop/picked'], 7,
    ['case', ['in', ['get', 'entityId'], ['literal', ['stop/picked', 'stop/2', 'stop/shared', 'stop/19', 'stop/20']]], 6, 5]
  ]);

  environment.transport.clearSelection();

  assert.deepEqual(environment.selectedLineUpdates.at(-1), emptyFeatureCollection);
  assert.deepEqual(environment.selectedLineNumberUpdates.at(-1), emptyFeatureCollection);
  assert.deepEqual(environment.filters.get('transport-selected-bus'), ['==', ['get', 'id'], '']);
  assert.deepEqual(environment.filters.get('transport-selected-stop'), ['==', ['get', 'entityId'], '']);
  assert.equal(environment.paintProperties.get('transport-buses:circle-color'), '#1769AA');
  assert.equal(environment.paintProperties.get('transport-stops:circle-radius'), 5);
  assert.equal(environment.paintProperties.get('transport-stops:circle-stroke-color'), '#195c9e');
  assert.equal(environment.paintProperties.get('transport-stops:circle-stroke-width'), 2);
});

test('selecting 15 lines keeps the centred strand bundle within 30 pixels', () => {
  const environment = createEnvironment();
  const routeFeature = {
    type: 'Feature',
    properties: {lineEntityId: 'line/shared', colour: '#123456'},
    geometry: {type: 'LineString', coordinates: [[19, 42], [19.01, 42]]}
  };
  const lines = Array.from({length: 15}, (_, lineIndex) => ({
    number: String(lineIndex + 1),
    route: {colour: '#123456', features: [routeFeature]}
  }));

  environment.transport.selectLines({lines});

  const selectedLineFeatures = environment.selectedLineUpdates.at(-1).features;
  const strandOffsetsPixels = selectedLineFeatures.map(({properties}) => properties.strandOffsetPixels);
  assert.deepEqual(strandOffsetsPixels, Array.from({length: 15}, (_, lineIndex) => (lineIndex - 7) * 2));
  const bundleWidthPixels = strandOffsetsPixels.at(-1) - strandOffsetsPixels[0];
  assert.equal(bundleWidthPixels, 28);
  assert.ok(bundleWidthPixels <= 30);
});

test('selecting a stop with no matching routes leaves only its ring emphasized', () => {
  const environment = createEnvironment();
  environment.transport.selectLines({lines: [], stopEntityId: 'stop/no-lines'});

  assert.deepEqual(environment.selectedLineUpdates.at(-1), emptyFeatureCollection);
  assert.deepEqual(environment.selectedLineNumberUpdates.at(-1), emptyFeatureCollection);
  assert.deepEqual(environment.filters.get('transport-selected-stop'), [
    '==', ['get', 'entityId'], 'stop/no-lines'
  ]);
  assert.equal(environment.paintProperties.get('transport-buses:circle-color'), '#1769AA');
  assert.deepEqual(environment.paintProperties.get('transport-buses:circle-opacity'), [
    'case', ['in', ['get', 'line'], ['literal', []]], 1, 0.33
  ]);
  assert.deepEqual(environment.paintProperties.get('transport-stops:circle-radius'), [
    'case', ['==', ['get', 'entityId'], 'stop/no-lines'], 7,
    ['case', ['in', ['get', 'entityId'], ['literal', ['stop/no-lines']]], 6, 5]
  ]);
  assert.deepEqual(environment.paintProperties.get('transport-stops:circle-stroke-color'), [
    'case', ['==', ['get', 'entityId'], 'stop/no-lines'], '#243F37', '#195c9e'
  ]);
});
