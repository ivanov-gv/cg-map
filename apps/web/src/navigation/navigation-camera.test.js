import test from 'node:test';
import assert from 'node:assert/strict';
import {navigationCamera} from './navigation-camera.js';

// A phone whose bottom 200 px are covered by the card and whose top 60 px by the search bar.
const phone = {
  legKind: 'walk',
  heading: 90,
  mapSize: {width: 400, height: 800},
  mapArea: {left: 0, right: 400, top: 60, framingBottom: 600}
};

test('heading up looks ahead: tilted, turned and with the person low on the free map', () => {
  const {bearing, pitch, offset} = navigationCamera({...phone, isHeadingUp: true});
  assert.equal(bearing, 90);
  assert.ok(pitch > 0);
  const personY = phone.mapSize.height / 2 + offset[1];
  const freeMapMiddle = (phone.mapArea.top + phone.mapArea.framingBottom) / 2;
  assert.ok(personY > freeMapMiddle && personY < phone.mapArea.framingBottom);
});

test('north up is a flat map with the person in the middle of the free map', () => {
  const {bearing, pitch, offset} = navigationCamera({...phone, isHeadingUp: false});
  assert.deepEqual({bearing, pitch, offset}, {bearing: 0, pitch: 0, offset: [0, -70]});
});
