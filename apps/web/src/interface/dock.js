import {isActiveChipVisible, isClearButtonVisible, isQueryChipVisible} from '../search/search-state.js';
import {isDockFooterVisible} from './device-mapping.js';

export function openSearch(self) {
  self.trigger = self.search;
  if (self.isMobilePhone) {
    const hasViewChanged = self.view !== 'dock' && self.view !== 'search';
    if (self.view !== 'dock') self.setView('search');
    if (hasViewChanged) self.onSearch?.();
    else if (self.areResultsMinimized) {
      if (self.isResultsCompacted && self.card.hidden) self.restoreSearchBubble();
      else self.setCardState('peek');
    } else if (self.isResultsCompacted && self.card.hidden) {
      self.restoreSearchBubble();
    } else {
      self.reconcile();
    }
    return;
  }
  const wasOpen = self.areResultsVisible();
  self.showResults();
  // Desktop: focusing reveals the joined results panel even with no query. The dock's state stays as it was.
  self.setView(self.view);
  // Refreshing results is not a new search: a card chosen on the map must stay open.
  if (!wasOpen) self.onResultsRefreshed?.();
  self.reconcile();
}

export function showResults(self) {
  self.isResultsPanelOpen = true;
  self.isSearchAboveRoute = true;
  self.syncDesktopSearchUI();
  self.syncClearButton();
}

export function closeResults(self) {
  self.onResultsClosed?.();
  self.isResultsPanelOpen = false;
  self.trigger = self.menu;
  self.isResultsCompacted = false;
  self.areResultsMinimized = false;
  self.close(true);
}

export function close(self, shouldRestoreFocus = false) {
  self.isResultsCompacted = false;
  self.areResultsMinimized = false;
  self.flipDockScreen = null;
  self.cardFromDock = false;
  self.setView('closed');
  if (shouldRestoreFocus) self.restoreFocus(self.trigger);
}

export function setView(self, view, {flipDockScreen, preserveCardState = false} = {}) {
  const previousView = self.view;
  const wasClosed = previousView === 'closed';
  // Capture before hiding a container, which would clamp the hidden row's scroll position to zero.
  const categoryScrollLeft = document.getElementById('categories').scrollLeft;
  self.view = view;
  self.syncRouteCard();
  // Closing a dock or bubble is a return to the map; a desktop focus refresh with the same view is not.
  if (view === 'closed' && !wasClosed) self.isResultsPanelOpen = false;
  if (view !== 'search' && !preserveCardState) {
    self.isResultsCompacted = false;
    self.areResultsMinimized = false;
    // A place's peek only makes sense above open results.
    if (self.card.dataset.state === 'peek' && !self.card.hidden && !self.hasPeekStep) {
      self.setCardState('full', {notify: false, skipReconcile: true});
    }
  } else if (view === 'search' && previousView !== 'search') {
    self.isResultsCompacted = false;
  }
  if (view !== 'dock') self.flipDockScreen = null;
  else if (flipDockScreen !== undefined) self.flipDockScreen = flipDockScreen;
  else self.flipDockScreen ??= 'list';

  self.dock.hidden = view !== 'dock';
  self.syncResultsVisibility();
  self.syncDesktopSearchUI();
  self.movePanelTo(self._panelTargetFor(view), categoryScrollLeft);
  self.syncClearButton();
  self.syncCardHandle();
  document.body.dataset.view = view;
  self.menu.setAttribute('aria-expanded', String(view === 'dock'));
  self.syncSearchExpanded();
  self.syncStandaloneChips();
  self.syncDockContent();
  self.syncMenuIcon();
  self.syncLocateClearance();
  self.onChange?.();
  self.reconcile();
}

export function activateMenu(self) {
  self.trigger = self.menu;
  if (self.isPhoneLayout) self.search.blur();
  if (self.isFlip) {
    // A Flip card claims the Icon Button; without one it cycles the dock screens.
    if (self.doesFlipCardClaimMenu) self.stepBackOrCloseFlipCard();
    else self.cycleFlipMenu();
  } else if (self.view === 'dock') {
    self.setView('closed');
  } else {
    self.setView('dock');
  }
  self.notifyViewport();
}

export function cycleFlipMenu(self) {
  switch (self.flipDockScreen) {
    case null:
      self.setView('dock');
      break;
    case 'list':
      self.flipDockScreen = 'modes';
      self.syncDockContent();
      self.syncMenuIcon();
      self.reconcile();
      break;
    case 'modes':
      self.flipDockScreen = null;
      self.setView('closed');
      break;
    default:
      self.setView('dock');
      break;
  }
}

export function showFlipList(self) {
  if (self.flipDockScreen !== 'modes') return;
  self.flipDockScreen = 'list';
  self.syncDockContent();
  self.syncMenuIcon();
  self.reconcile();
}

export function syncDockContent(self) {
  const isFlip = self.isFlip;
  const isDockOpen = self.view === 'dock';
  const showResults = !(isFlip && isDockOpen) || self.flipDockScreen === 'list';
  // On the modes screen, hide only the results section so categories remain visible.
  self.dockMain.hidden = false;
  document.getElementById('results').hidden = !showResults;
  self.footer.hidden = !isDockFooterVisible({
    isFlipLayout: isFlip,
    isDockOpen,
    flipDockScreen: self.flipDockScreen,
    isKeyboardOpen: self.keyboardOpen()
  });
}

export function syncMenuIcon(self) {
  const iconUse = self.menu.querySelector('use');
  if (self.isFlip) {
    if (self.doesFlipCardClaimMenu) {
      // The label names the × action, which changes when the card is in Fullscreen.
      iconUse.setAttribute('href', '#i-close');
      self.menu.setAttribute(
        'aria-label',
        self.card.dataset.state === 'fullscreen' ? 'Back to summary' : 'Close details'
      );
    } else if (self.view !== 'dock') {
      iconUse.setAttribute('href', '#i-menu');
      self.menu.setAttribute('aria-label', 'Open menu');
    } else if (self.flipDockScreen === 'list') {
      iconUse.setAttribute('href', '#i-modes');
      self.menu.setAttribute('aria-label', 'Show map modes');
    } else {
      iconUse.setAttribute('href', '#i-close');
      self.menu.setAttribute('aria-label', 'Close menu');
    }
  } else {
    iconUse.setAttribute('href', '#i-menu');
    self.menu.setAttribute('aria-label', self.view === 'dock' ? 'Close menu' : 'Open menu');
  }
}

export function syncResultsVisibility(self) {
  const isSearching = self.view === 'search';
  const isFullscreen = self.card.dataset.state === 'fullscreen';
  self.bubble.hidden = !isSearching || self.areResultsMinimized || isFullscreen;
  self.strip.hidden = !isSearching || !self.areResultsMinimized || isFullscreen;
  if (!self.strip.hidden) {
    document.getElementById('results-strip-label').textContent = self.resultsLabel?.() ?? '';
  }
}

export function syncDesktopSearchUI(self) {
  if (self.isPhoneLayout) {
    self.desktopSearchPanel.hidden = true;
    return;
  }
  self.desktopSearchPanel.hidden = self.view === 'dock';
  self.desktopSearchPanel.dataset.state = self.state;
  self.syncSearchExpanded();
}

export function syncSearchExpanded(self) {
  self.search.setAttribute('aria-expanded', String(self.areResultsVisible()));
}

export function hasQuery(self) {
  return self.search.value.trim().length > 0;
}

export function areResultsVisible(self) {
  if (self.view === 'search' || self.view === 'dock') return true;
  return self.isDesktop && (self.isResultsPanelOpen || self.hasQuery());
}

export function syncClearButton(self) {
  // The slot stays in layout; only visibility and keyboard/a11y access change.
  const isVisible = isClearButtonVisible({
    state: self.state,
    isFlipLayout: self.isFlip
  });
  self.clearButton.dataset.clearVisible = String(isVisible);
  self.clearButton.setAttribute('aria-hidden', String(!isVisible));
  self.clearButton.tabIndex = isVisible ? 0 : -1;
}

// A chip tap opens the control that owns categories on this device: bubble on Phone, dock on Flip.
export function openChipTarget(self) {
  if (self.isFlip) {
    // Reuse the menu button's toggle so focus and viewport bookkeeping stay in one place.
    self.menu.click();
    return;
  }
  self.openSearch();
}

// Both standalone chips follow the same state changes, even when only one is visible.
export function syncStandaloneChips(self) {
  self.syncActiveChip();
  self.syncQueryChip();
}

// The chip mirrors the active category and only shows where the category row is off screen.
export function syncActiveChip(self) {
  const label = self.activeCategoryLabel?.() ?? '';
  self.activeChipLabel.textContent = label;
  self.activeChipRemove.setAttribute('aria-label', label ? `Remove category ${label}` : 'Remove category');
  self.activeChip.hidden = !isActiveChipVisible({
    hasCategory: Boolean(label),
    view: self.view,
    cardState: self.card.dataset.state,
    cardHidden: self.card.hidden,
    isDesktopLayout: self.isDesktop,
    isFlipLayout: self.isFlip
  });
}

// The query chip mirrors the trimmed query; its label keeps the quotes and its names stay quote-free.
export function syncQueryChip(self) {
  const query = self.search.value.trim();
  self.queryChipLabel.textContent = query ? `“${query}”` : '';
  self.queryChipLabel.setAttribute('aria-label', query ? `Search: ${query}` : 'Search');
  self.queryChipRemove.setAttribute('aria-label', query ? `Clear search ${query}` : 'Clear search');
  self.queryChip.hidden = !isQueryChipVisible({
    hasQuery: Boolean(query),
    view: self.view,
    cardHidden: self.card.hidden,
    isFlipLayout: self.isFlip
  });
}

export function clearQueryOrCloseResults(self) {
  if (self.state === 'filled') {
    self.clearQuery();
    self.restoreFocus(self.search);
    return;
  }
  if (self.isFlip) return;
  self.closeResults();
}

export function clearQuery(self) {
  self.search.value = '';
  self.syncClearButton();
  self.syncDesktopSearchUI();
  self.syncSearchExpanded();
  self.syncStandaloneChips();
  self.onResultsRefreshed?.();
  self.reconcile();
}

export function handleEmptyMapTap(self) {
  if (self.isDesktop) return false;
  if (self.view !== 'search') return false;
  if (self.isResultsCompacted || self.areResultsMinimized) return false;
  if (!self.card.hidden) return false;
  self.isResultsCompacted = true;
  self.areResultsMinimized = true;
  self.syncResultsVisibility();
  self.syncStandaloneChips();
  self.syncLocateClearance();
  self.reconcile();
  return true;
}

export function restoreSearchBubble(self) {
  if (!self.isResultsCompacted) return false;
  self.isResultsCompacted = false;
  self.areResultsMinimized = false;
  self.syncResultsVisibility();
  self.syncStandaloneChips();
  self.syncLocateClearance();
  self.reconcile();
  return true;
}

export function syncPanelPosition(self) {
  self.movePanelTo(self._panelTargetFor(self.view));
}

export function movePanelTo(self, target, scrollLeft = document.getElementById('categories').scrollLeft) {
  const categories = document.getElementById('categories');
  if (self.panel.parentElement !== target) target.append(self.panel);
  categories.scrollLeft = scrollLeft;
}
