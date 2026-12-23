import {cardStateAfterSwipe, cardStateAfterSwipeWithoutFullscreen, flipCardStateAfterTap, phoneCardSteps as phoneCardStepsGeometry} from './cards.js';
import {doesCardReachLocateColumn} from './geometry.js';
import {
  FLIP_CARD_BOTTOM_GAP_PIXELS,
  PHONE_CARD_BOTTOM_GAP_PIXELS,
  PHONE_CARD_FULL_HEIGHT_RATIO,
  PHONE_CARD_INSET_PIXELS
} from './constants.js';

// Call after the card's content is in place and it is no longer hidden.
export function placeCardOpened(self, {returnFocusElement = null, isCardReplacingSelection = false} = {}) {
  self.syncRouteCard();
  if (self.isFlip) {
    self.openFlipCard({returnFocusElement, isCardReplacingSelection});
    return;
  }
  if (self.isMobilePhone && self.view === 'dock') {
    // A card chosen from the dock is presented in the search view.
    self.setView('search');
  }
  self.syncCardForLayout();
  self.syncLocateClearance();
}

// Choosing a dock row leaves the list intact and shows only the card's header over the map.
// A replacement selection keeps the origin and return row captured when the card was hidden.
export function openFlipCard(self, {returnFocusElement = null, isCardReplacingSelection = false} = {}) {
  if (isCardReplacingSelection) {
    if (returnFocusElement) {
      self.flipReturnFocusElement = returnFocusElement;
      self.flipReturnResultId = returnFocusElement.dataset.id ?? null;
    }
    self.cardFromDock = self.flipCardOrigin === 'dock';
  } else {
    self.flipCardOrigin = self.view === 'dock' ? 'dock' : 'map';
    self.cardFromDock = self.flipCardOrigin === 'dock';
    self.flipReturnFocusElement =
      self.flipCardOrigin === 'dock' ? returnFocusElement ?? self.menu : null;
    self.flipReturnResultId = self.flipReturnFocusElement?.dataset.id ?? null;
    if (self.view === 'dock') self.setView('closed');
  }
  self.setCardState('peek');
}

// The floating desktop card only pushes Locate when it reaches the button's right-hand column.
export function syncLocateClearance(self) {
  const cardBox = self.card.hidden ? null : self.card.getBoundingClientRect();
  const locateBox = document.getElementById('position-action').getBoundingClientRect();
  document.body.dataset.cardAtLocate = String(doesCardReachLocateColumn(cardBox, locateBox));
}

export function syncCardForLayout(self) {
  if (self.isFlip) {
    if (self.hasFlipCard && !['peek', 'fullscreen'].includes(self.card.dataset.state))
      self.setCardState('peek', {notify: false});
    self.syncFlipCardPresentation();
    return;
  }
  // Leaving the cover screen makes a stored Flip dock return target meaningless.
  self.flipCardOrigin = null;
  self.flipReturnFocusElement = null;
  self.flipReturnResultId = null;
  if (self.isDesktop) {
    self.resetCardState();
    return;
  }
  const initialState = self.view === 'search' ? 'peek' : 'full';
  self.setCardState(initialState, {notify: false});
}

export function setCardState(self, state, {notify = true, skipReconcile = false} = {}) {
  if (state === 'closed') {
    self.dismissCard();
    return;
  }
  self.clearCardDragGeometry();
  self.card.dataset.state = state;
  self.cardBody.inert = state === 'peek';
  if (self.view === 'search') {
    self.areResultsMinimized = state === 'full' || state === 'fullscreen';
    if (state === 'peek') self.areResultsMinimized = self.isResultsCompacted;
    if (state !== 'peek') self.isResultsCompacted = false;
  } else {
    self.isResultsMinimized = false;
    if (!self.isResultsCompacted) self.isResultsCompacted = false;
  }
  self.syncResultsVisibility();
  self.syncCardHandle();
  self.syncMobileCardPresentation();
  self.syncFlipCardPresentation();
  self.syncCardHeadSize();
  self.syncCardTouch();
  self.syncStandaloneChips();
  if (notify) self.notifyViewport({isDeviceClassChange: self.isApplyingDeviceClassChange});
  if (!skipReconcile) self.reconcile();
}

// Peek is exactly as tall as the head, so CSS needs the head's size whenever it changes.
export function syncCardHeadSize(self) {
  if (self.card.hidden) return;
  self.card.style.setProperty('--card-head', `${self.cardHeadBottom()}px`);
  self.card.style.setProperty('--card-peek', `${self.cardPeekHeight()}px`);
}

// The visible card's owner decides what closing means: a place is deselected, a route is ended.
export function dismissCard(self) {
  if (self.isRouteCardVisible) self.onRouteCardDismissed?.();
  else self.onCardSwipedAway?.();
}

// Returns one card to the layout without steps, which Desktop uses and every closed card has.
export function clearCardStep(self, card) {
  delete card.element.dataset.state;
  self.clearCardDragGeometry(card.element);
  card.element.style.removeProperty('touch-action');
  card.body.inert = false;
}

// Ends the place card's steps after it is hidden; an open route then shows again.
export function resetCardState(self, {preserveFlipCardOrigin = false} = {}) {
  const restoreDock = !preserveFlipCardOrigin && !!(self.cardFromDock && self.isFlip);
  self.clearCardStep(self.placeCard);
  self.syncRouteCard();
  if (preserveFlipCardOrigin) {
    self.cardFromDock = self.flipCardOrigin === 'dock';
  } else {
    self.cardFromDock = false;
    self.flipCardOrigin = null;
    self.flipReturnFocusElement = null;
    self.flipReturnResultId = null;
  }
  self.areResultsMinimized = self.isResultsCompacted && self.view === 'search';
  if (self.view !== 'search') self.isResultsCompacted = false;
  self.syncMobileCardPresentation();
  self.syncFlipCardPresentation();
  self.syncDockContent();
  self.syncResultsVisibility();
  self.syncStandaloneChips();
  self.syncLocateClearance();
  if (restoreDock) self.setView('dock');
  else self.reconcile();
}

// Keep the shared Icon Button in step with the visible Flip card.
export function syncFlipCardPresentation(self) {
  self.syncDockContent();
  self.syncMenuIcon();
}

// Flip keeps the screen-reader close button but gives visible focus to the shared Icon Button.
export function focusCardControl(self) {
  if (self.isFlip) self.restoreFocus(self.menu);
  else document.getElementById('close-place').focus({preventScroll: true});
}

// The phone card can step up from Peek and Full; Flip's visible control is the shared Icon Button.
export function canStepCardUp(self) {
  const state = self.card.dataset.state;
  return state === 'peek' || (state === 'full' && self.isMobilePhone);
}

// The handle and header step the phone card; Flip pulls reuse this action and the Icon Button's step-back.
export function activateCardHandle(self) {
  const state = self.card.dataset.state;
  if (self.isFlip) {
    const nextState = flipCardStateAfterTap(state);
    if (nextState !== state) {
      self.setCardState(nextState);
      // The Peek handle is hidden in Fullscreen, so keep focus on the visible card control.
      self.restoreFocus(self.menu);
    }
    return;
  }
  if (self.isMobilePhone) {
    if (state === 'fullscreen') {
      self.setCardState('full');
      return;
    }
    const next = cardStateAfterSwipe({
      state,
      direction: 'up',
      hasPeekStep: self.hasPeekStep
    });
    if (next !== state) self.setCardState(next);
    return;
  }
  if (self.view === 'search' && state === 'peek') self.setCardState('full');
  else if (self.view === 'search' && state === 'full') self.setCardState('peek');
}

export function syncMobileCardPresentation(self) {
  const state = !self.card.hidden && self.isMobilePhone ? self.card.dataset.state : '';
  if (state) document.body.dataset.mobileCardState = state;
  else delete document.body.dataset.mobileCardState;
  self.syncMobileCardOffset();
}

// Map controls sit above the card by its visible height. Flip has room for that only above a route.
export function syncMobileCardOffset(self) {
  const doControlsSitAboveCard = self.isMobilePhone || (self.isFlip && self.isRouteCardVisible);
  if (!doControlsSitAboveCard || self.card.hidden) {
    document.documentElement.style.removeProperty('--mobile-card-visible-height');
    return;
  }
  const state = self.card.dataset.state;
  let visibleHeight = 0;
  if (state === 'peek') {
    visibleHeight = self.cardPeekHeight();
  } else if (state === 'full') {
    const renderedHeight = self.card.offsetHeight || self.cardRestingHeight();
    const restingHeight = self.cardRestingHeight();
    visibleHeight = Math.min(renderedHeight, restingHeight);
  }
  document.documentElement.style.setProperty('--mobile-card-visible-height', `${visibleHeight}px`);
}

// The handle stays available above results and, on Flip Peek, is the tap target that opens Fullscreen.
export function syncCardHandle(self) {
  const state = self.card.dataset.state;
  const isExpanded = state === 'full' || state === 'fullscreen';
  const isFlipHandleUsable = self.isFlip && state === 'peek';
  const isHandleUsable = isFlipHandleUsable || self.isMobilePhone || self.view === 'search';
  self.cardHandle.tabIndex = isHandleUsable ? 0 : -1;
  self.cardHandle.setAttribute('aria-hidden', String(!isHandleUsable));
  self.cardHandle.setAttribute('aria-expanded', String(isExpanded));
  if (self.isFlip) {
    self.cardHandle.setAttribute('aria-label', 'Open full details');
  } else if (self.isMobilePhone) {
    const label =
      state === 'peek' ? 'Show more' : state === 'full' ? 'Show full screen' : 'Show less';
    self.cardHandle.setAttribute('aria-label', label);
  } else {
    self.cardHandle.setAttribute('aria-label', isExpanded ? 'Show less' : 'Show full details');
  }
}

export function cardHeadBottom(self) {
  return self.cardHead.offsetTop + self.cardHead.offsetHeight;
}

export function cardPeekHeight(self) {
  return self.cardHeadBottom() + 2 * self.card.clientTop;
}

export function cardFullHeight(self) {
  const borders = self.card.offsetHeight - self.card.clientHeight;
  const maximumHeightPixels = (window.visualViewport?.height ?? innerHeight) * PHONE_CARD_FULL_HEIGHT_RATIO;
  return Math.min(self.card.scrollHeight + borders, maximumHeightPixels);
}

export function syncCardTouch(self) {
  const state = self.card.dataset.state;
  const isFullscreenScrollable =
    state === 'fullscreen' && self.card.scrollHeight > self.card.clientHeight + 1;
  if (isFullscreenScrollable) self.card.style.touchAction = 'pan-y';
  else self.card.style.removeProperty('touch-action');
  self.syncMobileCardOffset();
}

export function revealFocusedCardContent(self, target) {
  if (!self.isMobilePhone || self.card.dataset.state !== 'full' || !self.cardBody.contains(target)) return;
  const cardBox = self.card.getBoundingClientRect();
  const targetBox = target.getBoundingClientRect();
  if (targetBox.bottom <= cardBox.bottom + 1 && targetBox.top >= cardBox.top - 1) return;
  self.setCardState('fullscreen');
  self.scrollCardTargetIntoView(target);
}

export function scrollCardTargetIntoView(self, target) {
  const reveal = () => target.scrollIntoView({block: 'nearest'});
  const animations = self.card.getAnimations();
  if (!animations.length) {
    reveal();
    return;
  }
  Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
    if (target.isConnected) reveal();
  });
}

export function cardRestingHeight(self) {
  const state = self.card.dataset.state;
  if (state === 'peek') return self.cardPeekHeight();
  if (state === 'fullscreen') return window.visualViewport?.height ?? innerHeight;
  return self.cardFullHeight();
}

export function cardRestingBottomInset() {
  const keyboardInset = parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue('--keyboard-inset')
  );
  return (Number.isFinite(keyboardInset) ? keyboardInset : 0) + PHONE_CARD_BOTTOM_GAP_PIXELS;
}

export function phoneCardSteps(self) {
  const containerRect = self.card.parentElement.getBoundingClientRect();
  return phoneCardStepsGeometry({
    viewportHeight: containerRect.height,
    bottomInset: self.cardRestingBottomInset(),
    peekHeight: self.cardPeekHeight(),
    fullHeight: self.cardFullHeight()
  });
}

export function flipCardSteps(self) {
  const viewportHeight = self.card.parentElement.getBoundingClientRect().height;
  const bottom = viewportHeight - FLIP_CARD_BOTTOM_GAP_PIXELS;
  const peekHeight = self.cardPeekHeight();
  return {
    peek: {top: bottom - peekHeight, height: peekHeight, bottom, inset: PHONE_CARD_INSET_PIXELS},
    fullscreen: {top: 0, height: viewportHeight, bottom: viewportHeight, inset: 0},
    closed: {top: bottom, height: 0, bottom, inset: PHONE_CARD_INSET_PIXELS}
  };
}

export function applyCardDragFrame(self, frame) {
  const style = self.card.style;
  style.top = `${frame.rect.top}px`;
  style.height = `${frame.rect.height}px`;
  style.maxHeight = 'none';
  style.bottom = 'auto';
  style.left = `${frame.rect.inset}px`;
  style.right = `${frame.rect.inset}px`;
}

export function applyCardStepGeometry(self, step) {
  const style = self.card.style;
  style.top = `${step.top}px`;
  style.height = `${step.height}px`;
  style.maxHeight = 'none';
  style.bottom = `${step.bottom}px`;
  style.left = `${step.inset}px`;
  style.right = `${step.inset}px`;
}

export function clearCardDragGeometry(self, card = self.card) {
  for (const property of ['top', 'height', 'max-height', 'bottom', 'left', 'right'])
    card.style.removeProperty(property);
}

export function swipeCard(self, direction) {
  // Flip touches call the button steps directly; pointer and wheel input never swipe its card.
  if (self.isFlip) return;
  const state = self.card.dataset.state;
  const {hasPeekStep, isCardDismissible: isDismissible} = self;
  const next = self.isMobilePhone
    ? cardStateAfterSwipe({state, direction, hasPeekStep, isDismissible})
    : cardStateAfterSwipeWithoutFullscreen({state, direction, hasPeekStep});
  if (next === state) return;
  if (next === 'closed') self.dismissCard();
  else self.setCardState(next);
}
