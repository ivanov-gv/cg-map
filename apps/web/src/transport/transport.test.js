import test from 'node:test';
import assert from 'node:assert/strict';
import {installTransport, LiveTransport} from './transport.js';

const startTimeMilliseconds = 1000;
const emptyFeatureCollection = {type: 'FeatureCollection', features: []};

function evaluateStyleExpression(expression, properties) {
  if (!Array.isArray(expression)) return expression;
  const [operator, ...operands] = expression;
  switch (operator) {
    case 'get':
      return properties[operands[0]];
    case 'length':
      return evaluateStyleExpression(operands[0], properties).length;
    case '>=':
      return evaluateStyleExpression(operands[0], properties) >= operands[1];
    case 'case':
      return evaluateStyleExpression(operands[0], properties)
        ? evaluateStyleExpression(operands[1], properties)
        : evaluateStyleExpression(operands[2], properties);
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

test('bus symbols use the approved disc, line labels and direction image', () => {
  const originalDocumentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const drawingCalls = [];
  const imageData = {width: 22, height: 18, data: new Uint8ClampedArray(22 * 18 * 4)};
  const drawingContext = {
    scale: (x, y) => drawingCalls.push(['scale', x, y]),
    beginPath: () => drawingCalls.push(['beginPath']),
    moveTo: (x, y) => drawingCalls.push(['moveTo', x, y]),
    lineTo: (x, y) => drawingCalls.push(['lineTo', x, y]),
    closePath: () => drawingCalls.push(['closePath']),
    fill: () => drawingCalls.push(['fill']),
    stroke: () => drawingCalls.push(['stroke']),
    getImageData: (x, y, width, height) => {
      drawingCalls.push(['getImageData', x, y, width, height]);
      return imageData;
    }
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext: contextType => {
      assert.equal(contextType, '2d');
      return drawingContext;
    }
  };
  const images = new Map();
  const layers = new Map();
  const map = {
    addSource: () => {},
    addLayer: layer => layers.set(layer.id, layer),
    addImage: (imageId, image, options) => images.set(imageId, {image, options})
  };
  globalThis.document = {
    createElement: elementName => {
      assert.equal(elementName, 'canvas');
      return canvas;
    }
  };

  try {
    installTransport(map);

    const directionImage = images.get('bus-direction');
    assert.strictEqual(directionImage.image, imageData);
    assert.deepEqual(directionImage.options, {pixelRatio: 2});
    assert.equal(directionImage.image.width, 22);
    assert.equal(directionImage.image.height, 18);
    assert.equal(canvas.width, 22);
    assert.equal(canvas.height, 18);
    assert.deepEqual(drawingCalls, [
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
    assert.equal(drawingContext.fillStyle, '#FFD166');
    assert.equal(drawingContext.strokeStyle, '#17212B');
    assert.equal(drawingContext.lineWidth, 1.2);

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
  } finally {
    if (originalDocumentDescriptor) {
      Object.defineProperty(globalThis, 'document', originalDocumentDescriptor);
    } else {
      delete globalThis.document;
    }
  }
});

function createEnvironment() {
  const updates = [];
  const visibility = new Map();
  const scheduledTasks = new Map();
  const stateReceivers = [];
  let currentTimeMilliseconds = startTimeMilliseconds;
  let streamStartCount = 0;
  let streamStopCount = 0;
  let nextTimerId = 0;
  const map = {
    getSource: () => ({setData: data => updates.push(data)}),
    setLayoutProperty: (layerId, property, value) => visibility.set(layerId, {property, value})
  };
  const transport = new LiveTransport(map, {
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
    now: () => currentTimeMilliseconds
  });
  return {
    transport,
    updates,
    visibility,
    scheduledTasks,
    stateReceivers,
    setNow: nowMilliseconds => {
      currentTimeMilliseconds = nowMilliseconds;
    },
    get streamStartCount() {
      return streamStartCount;
    },
    get streamStopCount() {
      return streamStopCount;
    }
  };
}

test('enabling starts the stream and a 100 ms tick publishes live vehicles', () => {
  const environment = createEnvironment();

  environment.transport.setEnabled(true);
  assert.equal(environment.streamStartCount, 1);
  assert.equal([...environment.scheduledTasks.values()][0].delayMilliseconds, 100);

  environment.stateReceivers[0](vehicleState());
  [...environment.scheduledTasks.values()][0].callback();
  assert.deepEqual(environment.updates.at(-1).features[0].properties, {id: 'bus-1', line: '6A', bearing: 90});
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

test('disabling clears buses and hides the bus and stop layers', () => {
  const environment = createEnvironment();
  environment.transport.setEnabled(true);
  environment.stateReceivers[0](vehicleState());
  [...environment.scheduledTasks.values()][0].callback();

  environment.transport.setEnabled(false);
  assert.equal(environment.streamStopCount, 1);
  assert.equal(environment.scheduledTasks.size, 0);
  assert.deepEqual(environment.updates.at(-1), emptyFeatureCollection);
  assert.deepEqual([...environment.visibility.entries()], [
    ['transport-stops', {property: 'visibility', value: 'none'}],
    ['transport-stop-names', {property: 'visibility', value: 'none'}],
    ['transport-buses', {property: 'visibility', value: 'none'}],
    ['transport-routes', {property: 'visibility', value: 'none'}],
    ['transport-bus-directions', {property: 'visibility', value: 'none'}]
  ]);
});
