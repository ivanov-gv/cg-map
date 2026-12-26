import {depthOf, historyMarker, openSteps, stateAfterBack} from './history-steps.js';

export function installHistory(self) {
  if (!self.canUseHistory()) return;
  const initialDepth = depthOf(history.state) ?? 0;
  history.replaceState(historyMarker(0), '');
  window.addEventListener('popstate', event => self.handlePopstate(event));
  if (initialDepth > 0) {
    self.pendingHistoryBacks = 1;
    history.go(-initialDepth);
  }
}

export function canUseHistory() {
  return typeof history !== 'undefined' && typeof history.pushState === 'function';
}

export function stepBackOrCloseFlipCard(self) {
  if (self.isRouteCardVisible) {
    self.stepBackRouteCard();
    return;
  }
  const current = self.currentUIState();
  // The same pure step Back uses decides whether this closes to Peek or ends the card.
  const nextCardState = stateAfterBack(current).card?.state ?? 'closed';
  if (nextCardState === 'peek') {
    self.setCardState('peek');
    self.restoreFocus(self.menu);
    return;
  }
  const shouldRestoreDock = !!current.card?.fromDock;
  const savedReturnFocus = self.flipReturnFocusElement;
  const returnResultId = self.flipReturnResultId;
  self.onFlipCardClosed?.({restoreDock: shouldRestoreDock});
  self.syncFlipCardPresentation();
  self.flipCardOrigin = null;
  self.flipReturnFocusElement = null;
  self.flipReturnResultId = null;
  self.restoreFocus(self._visibleFlipReturnFocus(savedReturnFocus, returnResultId) ?? self.menu);
}

export function currentHistoryDepth() {
  return depthOf(history.state) ?? 0;
}

export function currentUIState(self) {
  const {hasBackSteps} = self;
  const placeCard = self.placeCard.element;
  const cardState = placeCard.hidden ? null : cardStep(self, placeCard);
  const routeState = self.isRouteOpen ? cardStep(self, self.routeCard.element) : null;
  return {
    view: self.view,
    isFlip: self.isFlip,
    isDesktop: self.isDesktop,
    flipDockScreen: self.view === 'dock' ? self.flipDockScreen : null,
    resultsCompacted: !!self.isResultsCompacted && self.view === 'search' && placeCard.hidden,
    card: cardState ? {state: cardState, fromDock: self.isPhoneLayout && !!self.cardFromDock} : null,
    routeCard: routeState ? {state: routeState, isNavigating: self.isNavigating} : null,
    isSearchAboveRoute: self.isDesktop && self.isSearchAboveRoute,
    hasResultsPanel: hasBackSteps && self.isDesktop && self.isResultsPanelOpen,
    hasCategory: hasBackSteps && Boolean(self.activeCategoryLabel?.()),
    hasQuery: hasBackSteps && self.hasQuery(),
    isFollowing: hasBackSteps && Boolean(self.isFollowing?.())
  };
}

// The Desktop card has one size, so on a wide touch screen it is a single step that closes it, like Peek.
function cardStep(self, card) {
  return card.dataset.state || (self.hasBackSteps ? 'peek' : null);
}

export function desiredDepth(self) {
  return openSteps(self.currentUIState()).length;
}

export function reconcile(self) {
  if (!self.canUseHistory()) return;
  if (self.pendingHistoryBacks > 0) {
    self.queuedReconcile = true;
    return;
  }
  const desired = self.desiredDepth();
  const current = self.currentHistoryDepth();
  if (desired === current) {
    if (!self.isApplyingHistory) history.replaceState(historyMarker(desired), '');
    return;
  }
  if (desired > current) {
    if (self.isApplyingHistory) return;
    for (let depth = current + 1; depth <= desired; depth += 1) {
      history.pushState(historyMarker(depth), '');
    }
    return;
  }
  self.pendingHistoryBacks = 1;
  history.go(desired - current);
}

export function handlePopstate(self, event) {
  if (self.pendingHistoryBacks > 0) {
    self.pendingHistoryBacks -= 1;
    self.queuedReconcile = false;
    self.reconcile();
    return;
  }
  const targetDepth = depthOf(event.state);
  if (targetDepth === null) {
    if (self.desiredDepth() > 0) self.stepBackToDepth(0);
    self.reconcile();
    return;
  }
  if (self.desiredDepth() <= targetDepth) {
    self.reconcile();
    return;
  }
  self.isApplyingHistory = true;
  try {
    self.stepBackToDepth(targetDepth);
  } finally {
    self.isApplyingHistory = false;
  }
  self.reconcile();
}

export function stepBackToDepth(self, targetDepth) {
  let guard = 0;
  while (self.desiredDepth() > targetDepth && guard < 20) {
    self.stepBackOnce();
    guard += 1;
  }
}

export function stepBackOnce(self) {
  const current = self.currentUIState();
  const steps = openSteps(current);
  const top = steps[steps.length - 1];
  const target = stateAfterBack(current);
  self.applyBackStep(top, current, target);
}

export function applyBackStep(self, top, current, target) {
  if (!top) {
    self.goToOpeningView();
    return;
  }
  switch (top) {
    case 'search-bubble':
      self.goToOpeningView();
      return;
    case 'dock':
      self.closeDockByBack();
      return;
    case 'search-strip':
      self.restoreSearchBubble();
      return;
    case 'flip-modes':
      self.showFlipList();
      return;
    case 'card-fullscreen':
    case 'card-full':
      // Flip shares its Back transitions with the Icon Button, including focus restoration.
      if (current.isFlip) {
        self.stepBackOrCloseFlipCard();
        return;
      }
      if (target.card) {
        self.setCardState(target.card.state);
      } else {
        self.closeCardByBack(current);
      }
      return;
    case 'card-peek':
      if (current.isFlip) {
        self.stepBackOrCloseFlipCard();
        return;
      }
      self.closeCardByBack(current);
      return;
    case 'route-fullscreen':
    case 'route-full':
      self.setCardState(target.routeCard.state);
      return;
    case 'route-peek':
      self.onRouteCardDismissed?.();
      return;
    case 'following':
      self.onFollowingEnded?.();
      return;
    case 'query':
      self.clearQuery();
      return;
    case 'category':
      self.onRemoveCategory?.();
      return;
    case 'results-panel':
      self.closeResults();
      return;
    default:
      self.goToOpeningView();
  }
}

// A dock above a card is its own visible step: close the dock and leave the covered card alone.
export function closeDockByBack(self) {
  self.isResultsCompacted = false;
  self.areResultsMinimized = false;
  self.flipDockScreen = null;
  self.cardFromDock = false;
  self.setView('closed');
}

export function closeCardByBack(self, currentState) {
  const fromDock = !!currentState.card?.fromDock;
  self.cardFromDock = fromDock;
  self.onCardSwipedAway?.();
  // Closing a Flip card opened from the dock returns to the dock list.
  if (fromDock && self.isFlip) {
    self.isResultsCompacted = false;
    self.areResultsMinimized = false;
    self.setView('dock');
  }
}

export function goToOpeningView(self) {
  self.isResultsCompacted = false;
  self.areResultsMinimized = false;
  self.flipDockScreen = null;
  self.cardFromDock = false;
  if (!self.placeCard.element.hidden) {
    self.onCardSwipedAway?.();
    return;
  }
  if (self.view !== 'closed') self.setView('closed');
  else self.reconcile();
}
