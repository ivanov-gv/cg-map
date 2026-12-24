import {searchBounds} from '../search/search-state.js';
import {viewForDeviceClass, cardStateForDeviceClass} from './device-mapping.js';
import {isOnUncoveredMap, uncoveredMapArea, uncoveredMapOffset} from './geometry.js';
import {MINIMUM_KEYBOARD_HEIGHT_PIXELS, PHONE_CARD_FULL_HEIGHT_RATIO} from './constants.js';

export function handleDeviceClassChange(self) {
  const to = self.currentDeviceClass();
  const from = self.deviceClass;
  const sourceView = self.view;
  const hasCard = !self.placeCard.element.hidden;
  self.deviceClass = to;
  self.isApplyingDeviceClassChange = true;
  self.deviceChangeGeneration += 1;
  try {
    self.applyViewForDeviceClass({from, to, hasCard});
    self.applyCardForDeviceClass({to, from, sourceView});
    self.syncPanelPosition();
    self.syncDesktopSearchUI();
    self.syncClearButton();
    self.syncDockContent();
    self.syncMenuIcon();
    self.syncStandaloneChips();
    self.syncViewport();
    self.reconcile();
  } finally {
    self._endDeviceClassChangeSoon();
  }
}

export function onViewportResize(self) {
  // Resize can arrive before the media-query listener; map the new class here so reframing is held in time.
  if (self.currentDeviceClass() !== self.deviceClass) {
    self.handleDeviceClassChange();
    return;
  }
  self.syncViewport();
  self._endDeviceClassChangeSoon();
}

export function applyViewForDeviceClass(self, {from, to, hasCard}) {
  const mapped = viewForDeviceClass({
    view: self.view,
    flipDockScreen: self.flipDockScreen,
    flipCardOrigin: self.flipCardOrigin,
    hasCard,
    from,
    to
  });
  const hasChanged = mapped.view !== self.view || mapped.flipDockScreen !== self.flipDockScreen;
  if (!hasChanged) {
    self.syncDockContent();
    self.syncMenuIcon();
    return;
  }
  self.setView(mapped.view, {
    flipDockScreen: mapped.flipDockScreen,
    preserveCardState: true
  });
}

export function applyCardForDeviceClass(self, {to, from, sourceView}) {
  self.syncRouteCard();
  if (self.card.hidden) {
    self.syncMobileCardPresentation();
    return;
  }
  const state = cardStateForDeviceClass({
    state: self.card.dataset.state,
    to,
    from,
    view: self.view
  });
  if (!state) {
    self.resetCardState();
    return;
  }
  self._rememberFlipCardOrigin({from, to, sourceView});
  // Reapply even an unchanged step: the target view's results and card attributes must be rebuilt.
  self.setCardState(state, {notify: false, skipReconcile: true});
  self.syncMobileCardPresentation();
  self.syncFlipCardPresentation();
}

export function startCardObserver(self) {
  self.observer = new ResizeObserver(resizeObservations => {
    const isCardResize = resizeObservations.some(({target}) => target === self.card);
    self.syncCardTouch();
    self.notifyViewport({isDeviceClassChange: self.isApplyingDeviceClassChange, isCardResize});
    self._endDeviceClassChangeSoon();
  });
  self.observer.observe(self.bubble);
  for (const card of [self.placeCard, self.routeCard]) self.observer.observe(card.element);
  // A route's head keeps changing while the card is open: a result arrives, or the next turn needs two lines.
  new ResizeObserver(() => {
    self.syncCardHeadSize();
    self.syncMobileCardOffset();
  }).observe(self.routeCard.head);
}

export function syncInitialUI(self) {
  self.syncPanelPosition();
  self.syncDesktopSearchUI();
  self.syncViewport(false);
  self.syncStandaloneChips();
}

export function keyboardOpen(self) {
  const viewport = window.visualViewport;
  // A pinch-zoomed page also shrinks the visual viewport, without any keyboard.
  if (self.isDesktop || (viewport?.scale ?? 1) > 1.01) return false;
  const visibleHeight = viewport?.height ?? innerHeight;
  return innerHeight - visibleHeight > MINIMUM_KEYBOARD_HEIGHT_PIXELS;
}

export function syncViewport(self, notify = true) {
  const viewport = window.visualViewport;
  const height = viewport?.height ?? innerHeight;
  const top = viewport?.offsetTop ?? 0;
  const inset = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bar-inset'));
  const barHeight = document.querySelector('.search-bar').getBoundingClientRect().height;
  const bounds = searchBounds({height, top, inset, barHeight});
  const style = document.documentElement.style;
  style.setProperty('--visible-height', `${height}px`);
  style.setProperty('--visible-top', `${top}px`);
  style.setProperty('--phone-card-full-height-ratio', `${PHONE_CARD_FULL_HEIGHT_RATIO}`);
  // CSS 100dvh and visualViewport can disagree on screens with camera cut-outs, which left an empty band under the
  // dock, so the keyboard inset comes from one source: the layout viewport less the visible part.
  style.setProperty('--keyboard-inset', `${Math.max(0, innerHeight - height - top)}px`);
  style.setProperty('--search-top', `${bounds.top}px`);
  style.setProperty('--search-max-height', `${bounds.maxHeight}px`);
  // A viewport event must not overrule the Flip screen's own footer rule. Re-derive the whole dock content,
  // which also hides the footer here when a keyboard would cover it outside Flip.
  self.syncDockContent();
  self.syncLocateClearance();
  if (notify) self.notifyViewport({isDeviceClassChange: self.isApplyingDeviceClassChange});
}

export function mapGeometry(self) {
  const map = document.getElementById('map').getBoundingClientRect();
  const header = document.querySelector('.search-bar').getBoundingClientRect();
  const viewport = window.visualViewport;
  const details = self.card.hidden ? null : self.card.getBoundingClientRect();
  const isPhoneCard = !!details && self.isPhoneLayout;
  const isFullscreenCard = self.card.dataset.state === 'fullscreen';
  const detailsTop = isPhoneCard ? details.bottom - self.cardRestingHeight() : details?.top;
  const cardBox = details && {
    left: details.left - map.left,
    right: details.right - map.left,
    top: detailsTop - map.top,
    bottom: details.bottom - map.top
  };
  const searchPanel = self.areResultsMinimized ? self.strip : self.bubble;
  const isSearchUiVisible = self.view === 'search' && !isFullscreenCard;
  return {
    width: map.width,
    height: map.height,
    visibleTop: Math.max(0, (viewport?.offsetTop ?? 0) - map.top),
    visibleHeight: viewport?.height ?? innerHeight,
    headerBottom: isFullscreenCard ? 0 : header.bottom - map.top,
    header: {
      left: header.left - map.left,
      right: header.right - map.left,
      top: header.top - map.top,
      bottom: header.bottom - map.top
    },
    cornerMenuRight: self.isFlip && self.view === 'closed' ? header.right - map.left : 0,
    searchBottom: isSearchUiVisible ? searchPanel.getBoundingClientRect().bottom - map.top : 0,
    dockRight:
      !isFullscreenCard && (self.view === 'dock' || self._isDesktopResultsPanelVisible())
        ? document.querySelector('.sidebar').getBoundingClientRect().right - map.left
        : 0,
    details: isFullscreenCard ? null : cardBox,
    coversBottom: isPhoneCard,
    mobile: self.isPhoneLayout
  };
}

export function mapOffset(self) {
  return uncoveredMapOffset(self.mapGeometry());
}

export function mapArea(self) {
  return uncoveredMapArea(self.mapGeometry());
}

export function isPointOnFreeMap(self, point) {
  return isOnUncoveredMap(point, self.mapGeometry());
}
