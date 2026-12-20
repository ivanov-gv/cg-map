import test from 'node:test';
import assert from 'node:assert/strict';
import {expression} from '@maplibre/maplibre-gl-style-spec';
import {addSummitIconIfMissing, summitIconId, summitText} from './hill-layers.js';

// Without the icon MapLibre draws no summit triangle; other missing images belong to their own resolvers.
test('the summit icon is added once, only when requested', () => {
  const images = new Map();
  let addImageCount = 0;
  const map = {
    hasImage: id => images.has(id),
    addImage: (id, image, options) => {
      addImageCount += 1;
      images.set(id, {image, options});
    }
  };
  addSummitIconIfMissing(map, 'some-other-icon');
  assert.equal(images.size, 0);
  addSummitIconIfMissing(map, summitIconId);
  addSummitIconIfMissing(map, summitIconId);
  assert.equal(addImageCount, 1);
  const {image, options} = images.get(summitIconId);
  assert.equal(image.data.length, image.width * image.height * 4);
  assert.equal(options.pixelRatio, 2);
});

function summitLabel(properties) {
  const parsed = expression.createExpression(summitText, 'layers[0].layout.text-field');
  assert.equal(parsed.result, 'success', JSON.stringify(parsed.value));
  return parsed.value.evaluate({zoom: 16}, {type: 'Point', properties});
}

// The printed height is rounded from the summit's own stored elevation, with or without a name.
test('a summit with an elevation shows the rounded height', () => {
  assert.equal(summitLabel({name: 'Gorica', ele: 130.04}), 'Gorica · 130 m');
  assert.equal(summitLabel({ele: 129.6}), '130 m');
});

// A terrain-model height is not the summit's own fact, so it leaves no height, separator or unit behind.
test('a summit without an elevation shows no height', () => {
  assert.equal(summitLabel({name: 'Ilijina Glavica', demElevation: 887.36}), 'Ilijina Glavica');
  assert.equal(summitLabel({name: 'Gorica', ele: null}), 'Gorica');
  assert.equal(summitLabel({demElevation: 101.6}), '');
});
