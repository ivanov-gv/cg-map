import test from 'node:test';
import assert from 'node:assert/strict';
import {placeColors} from './palette.js';
import {installPlaceIcons, placeIconId} from './poi-icons.js';

test('returns the parking icon ID and keeps the unknown-category fallback', () => {
  assert.equal(placeIconId('parking'), 'place-parking');
  assert.equal(placeIconId('unknown'), 'place-other');
});

test('installs a parking icon with its shared circle, border, category colour, and P glyph', () => {
  const previousDocument = globalThis.document;
  const canvases = [];
  const installedIcons = new Map();
  globalThis.document = {
    createElement(elementName) {
      assert.equal(elementName, 'canvas');
      const operations = [];
      const context = {
        fillStyle: null,
        strokeStyle: null,
        lineWidth: 0,
        scale(...drawArguments) { operations.push({name: 'scale', drawArguments}); },
        translate(...drawArguments) { operations.push({name: 'translate', drawArguments}); },
        beginPath() { operations.push({name: 'beginPath'}); },
        arc(...drawArguments) { operations.push({name: 'arc', drawArguments}); },
        fill(...drawArguments) { operations.push({name: 'fill', drawArguments, fillStyle: this.fillStyle}); },
        stroke() {
          operations.push({name: 'stroke', strokeStyle: this.strokeStyle, lineWidth: this.lineWidth});
        },
        fillRect(...drawArguments) {
          operations.push({name: 'fillRect', drawArguments, fillStyle: this.fillStyle});
        },
        moveTo(...drawArguments) { operations.push({name: 'moveTo', drawArguments}); },
        lineTo(...drawArguments) { operations.push({name: 'lineTo', drawArguments}); },
        bezierCurveTo(...drawArguments) { operations.push({name: 'bezierCurveTo', drawArguments}); },
        closePath() { operations.push({name: 'closePath'}); },
        fillText(...drawArguments) { operations.push({name: 'fillText', drawArguments}); },
        getImageData() { return {}; }
      };
      const canvas = {width: 0, height: 0, getContext: () => context, toDataURL: () => ''};
      canvases.push({canvas, operations});
      return canvas;
    }
  };

  try {
    const map = {
      addImage(iconId, _imageData, options) {
        const {canvas, operations} = canvases.at(-1);
        installedIcons.set(iconId, {canvas, operations, options});
      }
    };
    installPlaceIcons(map, placeColors);

    const parkingIcon = installedIcons.get('place-parking');
    assert.ok(parkingIcon, 'parking icon was not installed');
    assert.deepEqual([parkingIcon.canvas.width, parkingIcon.canvas.height], [44, 44]);
    assert.deepEqual(parkingIcon.options, {pixelRatio: 2});
    assert.equal(placeColors.parking, '#2f5fa8');
    const circlePath = parkingIcon.operations.find(operation => operation.name === 'arc');
    assert.deepEqual(circlePath?.drawArguments.slice(0, 3), [0, 0, 9.5], 'parking icon has a round shape');
    assert.ok(parkingIcon.operations.some(operation =>
      operation.name === 'fill' && operation.fillStyle === placeColors.parking
    ), 'parking icon does not use the parking category colour');
    assert.ok(parkingIcon.operations.some(operation =>
      operation.name === 'stroke' && operation.strokeStyle === '#ffffff' && operation.lineWidth === 2
    ), 'parking icon does not use the shared white border');
    assert.ok(parkingIcon.operations.some(operation =>
      operation.name === 'fillRect' && operation.fillStyle === '#ffffff' && operation.drawArguments[3] === 10
    ), 'parking P stem was not drawn with a white canvas rectangle');
    assert.ok(parkingIcon.operations.some(operation =>
      operation.name === 'fill' && operation.fillStyle === '#ffffff' && operation.drawArguments[0] === 'evenodd'
    ), 'parking P bowl was not drawn as a white canvas path');
    assert.ok(parkingIcon.operations.some(operation =>
      operation.name === 'stroke' && operation.strokeStyle === '#ffffff' && operation.lineWidth === 1.6
    ), 'parking P path does not use the shared glyph stroke width');
    assert.equal(parkingIcon.operations.some(operation => operation.name === 'fillText'), false);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});