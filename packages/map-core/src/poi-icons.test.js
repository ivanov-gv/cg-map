import test from 'node:test';
import assert from 'node:assert/strict';
import {placeColors} from './palette.js';
import {installPlaceIcons, placeIconId} from './poi-icons.js';

test('returns category icon IDs and keeps the unknown-category fallback', () => {
  assert.equal(placeIconId('parking'), 'place-parking');
  assert.equal(placeIconId('bus_stop'), 'place-bus_stop');
  assert.equal(placeIconId('unknown'), 'place-other');
});

test('installs the bus stop icon', () => {
  const previousDocument = globalThis.document;
  const installedImageIds = new Set();
  const context = {
    scale() {},
    translate() {},
    beginPath() {},
    arc() {},
    fill() {},
    stroke() {},
    fillRect() {},
    moveTo() {},
    lineTo() {},
    bezierCurveTo() {},
    closePath() {},
    roundRect() {},
    getImageData() { return {}; }
  };
  globalThis.document = {
    createElement(elementName) {
      assert.equal(elementName, 'canvas');
      return {getContext: () => context, toDataURL: () => ''};
    }
  };

  try {
    installPlaceIcons({addImage(iconId) { installedImageIds.add(iconId); }}, placeColors);
    assert.ok(installedImageIds.has('place-parking'), 'parking icon was not installed');
    assert.ok(installedImageIds.has('place-bus_stop'), 'bus stop icon was not installed');
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});