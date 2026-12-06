import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hasActiveSearchFilter,
  isActiveChipVisible,
  isClearButtonVisible,
  isQueryChipVisible,
  searchBarState,
  searchBounds
} from './search-state.js';

test('search bar state follows the query and whether results are open', () => {
  assert.equal(searchBarState({hasQuery: false, resultsVisible: false}), 'empty');
  assert.equal(searchBarState({hasQuery: false, resultsVisible: true}), 'open');
  assert.equal(searchBarState({hasQuery: true, resultsVisible: true}), 'filled');
  // A query still shown after leaving a dock stays Filled until it is cleared.
  assert.equal(searchBarState({hasQuery: true, resultsVisible: false}), 'filled');
});

test('the clear button is Filled-only on Flip and Open as well as Filled elsewhere', () => {
  assert.equal(isClearButtonVisible({state: 'empty', isFlipLayout: false}), false);
  assert.equal(isClearButtonVisible({state: 'open', isFlipLayout: false}), true);
  assert.equal(isClearButtonVisible({state: 'filled', isFlipLayout: false}), true);
  assert.equal(isClearButtonVisible({state: 'open', isFlipLayout: true}), false);
  assert.equal(isClearButtonVisible({state: 'filled', isFlipLayout: true}), true);
});

test('the map chip replaces the category row only where search and the dock are closed', () => {
  const onMap = {hasCategory: true, view: 'closed', cardState: undefined, cardHidden: true};
  assert.equal(isActiveChipVisible({...onMap, isDesktopLayout: false}), true);
  assert.equal(isActiveChipVisible({...onMap, isDesktopLayout: true}), false, 'desktop row stays visible');
  assert.equal(isActiveChipVisible({...onMap, hasCategory: false}), false, 'All has no chip');
  assert.equal(isActiveChipVisible({...onMap, view: 'dock'}), false, 'dock row shows it');
  assert.equal(isActiveChipVisible({...onMap, view: 'search'}), false, 'bubble row shows it');
  assert.equal(
    isActiveChipVisible({...onMap, cardHidden: false, cardState: 'full'}),
    true,
    'a phone full card leaves the chip above it'
  );
  assert.equal(
    isActiveChipVisible({...onMap, cardHidden: false, cardState: 'fullscreen'}),
    false,
    'a fullscreen card hides it with the header'
  );
  assert.equal(
    isActiveChipVisible({...onMap, cardHidden: false, cardState: 'peek'}),
    true,
    'a phone peek leaves it available'
  );
  assert.equal(
    isActiveChipVisible({...onMap, cardHidden: false, cardState: 'peek', isFlipLayout: true}),
    false,
    'a Flip peek covers it too'
  );
});

test('the Flip query chip only stands in for the search row beside an unobstructed map', () => {
  const onCoverScreen = {hasQuery: true, view: 'closed', cardHidden: true, isFlipLayout: true};
  assert.equal(isQueryChipVisible(onCoverScreen), true);
  assert.equal(isQueryChipVisible({...onCoverScreen, hasQuery: false}), false, 'no query, no chip');
  assert.equal(isQueryChipVisible({...onCoverScreen, view: 'dock'}), false, 'dock has its own row');
  assert.equal(isQueryChipVisible({...onCoverScreen, view: 'search'}), false, 'bubble has its own row');
  assert.equal(isQueryChipVisible({...onCoverScreen, cardHidden: false}), false, 'a card covers it');
  assert.equal(isQueryChipVisible({...onCoverScreen, isFlipLayout: false}), false, 'Mobile is unchanged');
});

test('hasActiveSearchFilter reports a query, a category, or both', () => {
  for (const filter of [{hasQuery: true, hasCategory: false}, {hasQuery: false, hasCategory: true}]) {
    assert.equal(hasActiveSearchFilter(filter), true);
  }
  assert.equal(hasActiveSearchFilter({hasQuery: true, hasCategory: true}), true);
  assert.equal(hasActiveSearchFilter({hasQuery: false, hasCategory: false}), false);
});

test('search bubble stays within half the visible viewport, including keyboard and scroll offsets', () => {
  for (const height of [840, 500, 420, 240, 100]) {
    const bounds = searchBounds({height, top: 25});
    assert.equal(bounds.top, 107);
    assert.ok(bounds.maxHeight <= height / 2);
    assert.ok(bounds.maxHeight >= 0);
    if (height >= 164) assert.equal(bounds.top + bounds.maxHeight, 25 + height / 2);
  }
});

test('search bounds uses barHeight to position the bubble', () => {
  // Default barHeight is 54; with inset 12 and gapBelowBar 16, headerBottom = 82.
  const defaultBounds = searchBounds({height: 840, top: 0});
  assert.equal(defaultBounds.top, 82);
  // Mobile bar is 44 px tall; headerBottom = 12 + 44 + 16 = 72.
  const mobileBounds = searchBounds({height: 840, top: 0, barHeight: 44});
  assert.equal(mobileBounds.top, 72);
  // Desktop bar is 60 px tall; headerBottom = 12 + 60 + 16 = 88.
  const desktopBounds = searchBounds({height: 840, top: 0, barHeight: 60});
  assert.equal(desktopBounds.top, 88);
});
