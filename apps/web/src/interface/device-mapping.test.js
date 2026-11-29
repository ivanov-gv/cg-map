import test from 'node:test';
import assert from 'node:assert/strict';
import {cardStateForDeviceClass, isDockFooterVisible, viewForDeviceClass} from './device-mapping.js';

test('the Flip list screen never shows the dock footer, whatever the keyboard does', () => {
  for (const isKeyboardOpen of [false, true]) {
    assert.equal(
      isDockFooterVisible({isFlipLayout: true, isDockOpen: true, flipDockScreen: 'list', isKeyboardOpen}),
      false
    );
  }
  assert.equal(
    isDockFooterVisible({isFlipLayout: true, isDockOpen: true, flipDockScreen: 'modes', isKeyboardOpen: false}),
    true
  );
});

test('other layouts keep the footer unless a keyboard covers it', () => {
  assert.equal(
    isDockFooterVisible({isFlipLayout: false, isDockOpen: true, flipDockScreen: null, isKeyboardOpen: false}),
    true
  );
  assert.equal(
    isDockFooterVisible({isFlipLayout: false, isDockOpen: false, flipDockScreen: null, isKeyboardOpen: true}),
    false
  );
  assert.equal(
    isDockFooterVisible({isFlipLayout: true, isDockOpen: false, flipDockScreen: null, isKeyboardOpen: false}),
    true
  );
});

test('folding maps panels to the other device and leaves an open card owning the Flip screen', () => {
  for (const view of ['search', 'dock']) {
    assert.deepEqual(viewForDeviceClass({view, flipDockScreen: null, hasCard: false, from: 'mobile', to: 'flip'}), {
      view: 'dock',
      flipDockScreen: 'list'
    });
    assert.deepEqual(viewForDeviceClass({view, flipDockScreen: null, hasCard: true, from: 'mobile', to: 'flip'}), {
      view: 'closed',
      flipDockScreen: null
    });
  }
  assert.deepEqual(
    viewForDeviceClass({view: 'closed', flipDockScreen: null, hasCard: false, from: 'mobile', to: 'flip'}),
    {view: 'closed', flipDockScreen: null}
  );
  for (const flipDockScreen of ['list', 'modes']) {
    assert.deepEqual(
      viewForDeviceClass({view: 'dock', flipDockScreen, hasCard: false, from: 'flip', to: 'mobile'}),
      {view: 'dock', flipDockScreen: null}
    );
  }
  assert.deepEqual(
    viewForDeviceClass({view: 'closed', flipDockScreen: null, hasCard: false, from: 'flip', to: 'mobile'}),
    {view: 'closed', flipDockScreen: null}
  );
  assert.deepEqual(
    viewForDeviceClass({
      view: 'closed',
      flipDockScreen: null,
      flipCardOrigin: 'dock',
      hasCard: true,
      from: 'flip',
      to: 'mobile'
    }),
    {view: 'search', flipDockScreen: null}
  );
  assert.deepEqual(
    viewForDeviceClass({
      view: 'closed',
      flipDockScreen: null,
      flipCardOrigin: 'map',
      hasCard: true,
      from: 'flip',
      to: 'mobile'
    }),
    {view: 'closed', flipDockScreen: null}
  );
  assert.deepEqual(
    viewForDeviceClass({view: 'search', flipDockScreen: null, hasCard: false, from: 'mobile', to: 'mobile'}),
    {view: 'search', flipDockScreen: null}
  );
});

test('the card keeps its step across a fold except Full, which becomes Peek', () => {
  assert.equal(cardStateForDeviceClass({state: 'peek', to: 'flip'}), 'peek');
  assert.equal(cardStateForDeviceClass({state: 'full', to: 'flip'}), 'peek');
  assert.equal(cardStateForDeviceClass({state: 'fullscreen', to: 'flip'}), 'fullscreen');
  assert.equal(cardStateForDeviceClass({state: undefined, to: 'flip'}), 'peek');
  assert.equal(cardStateForDeviceClass({state: 'peek', to: 'mobile', from: 'flip'}), 'peek');
  assert.equal(cardStateForDeviceClass({state: 'full', to: 'mobile', from: 'flip'}), 'peek');
  assert.equal(cardStateForDeviceClass({state: 'fullscreen', to: 'mobile', from: 'flip'}), 'fullscreen');
  assert.equal(cardStateForDeviceClass({state: undefined, to: 'mobile', from: 'desktop', view: 'search'}), 'peek');
  assert.equal(cardStateForDeviceClass({state: undefined, to: 'mobile', from: 'desktop', view: 'dock'}), 'full');
  assert.equal(cardStateForDeviceClass({state: 'peek', to: 'desktop'}), null);
});
