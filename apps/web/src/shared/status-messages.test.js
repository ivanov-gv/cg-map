import test from 'node:test';
import assert from 'node:assert/strict';
import {
  positionActionLabel,
  positionIndicator,
  positionMessage,
  positionStatusText
} from './status-messages.js';

const fix = {coordinates: [19.26, 42.44], accuracy: 12.4, timestamp: 1};

test('position status names the fallback view only until the person explores or a fix is shown', () => {
  const searching = {state: 'acquiring', fix: null, age: null};
  assert.equal(positionStatusText(searching, false), 'Finding your location… · default view: Podgorica');
  assert.equal(positionStatusText(searching, true), 'Finding your location…');
  assert.equal(positionStatusText({state: 'live', fix, age: 0}, false), 'You are here · ±12 m');
  const outside = {state: 'outside', fix, age: 0};
  assert.equal(
    positionStatusText(outside, false),
    'You are outside the map (Montenegro) · default view: Podgorica'
  );
});

test('position messages, symbols and actions follow the state', () => {
  assert.equal(
    positionMessage({state: 'stale', fix, age: 120_000}),
    'Location not updating · last fix 2 min ago'
  );
  assert.equal(
    positionMessage({state: 'unknown', fix: null, age: null}),
    'Location unavailable · check device settings'
  );
  assert.equal(positionIndicator('live'), '');
  assert.equal(positionIndicator('denied'), '!');
  assert.equal(positionActionLabel('approximate'), 'Follow your location');
  assert.equal(positionActionLabel('stale'), 'Locate me');
  assert.equal(positionActionLabel('live'), 'Follow your location');
  assert.equal(positionActionLabel('denied'), 'Locate me');
});
