// The MapInterface shell owns DOM queries, the event wiring order and true private state. Feature modules hold the
// decisions and DOM work behind named methods, so layout, history, cards, gestures and viewport rules stay testable
// without changing the public behaviour or the app's debug getters.
import {deviceClass, FLIP_MEDIA_QUERY, TOUCH_MEDIA_QUERY} from '../shared/device-class.js';
import {searchBarState} from '../search/search-state.js';
import {DEVICE_CHANGE_SETTLE_MILLISECONDS} from './constants.js';
import * as dock from './dock.js';
import * as history from './history.js';
import * as viewport from './viewport.js';
import * as cardBehaviour from './card-behaviour.js';
import * as gestures from './gestures.js';
import * as routeCard from './route-card.js';

// One card shell serves places and routes; these are the parts its steps and gestures work on.
function findCard({cardId, headId, bodyId, handleId}) {
  return {
    element: document.getElementById(cardId),
    head: document.getElementById(headId),
    body: document.getElementById(bodyId),
    handle: document.getElementById(handleId)
  };
}

export class MapInterface {
  constructor({
    onSearch,
    onResultsRefreshed,
    onChange,
    onViewport,
    onCardSwipedAway,
    onRouteCardDismissed,
    onResultsClosed,
    onRemoveCategory,
    activeCategoryLabel,
    isFollowing,
    onFollowingEnded,
    onFlipCardClosed,
    resultsLabel
  }) {
    Object.assign(this, {
      onSearch,
      onResultsRefreshed,
      onChange,
      onViewport,
      onCardSwipedAway,
      onRouteCardDismissed,
      onResultsClosed,
      onRemoveCategory,
      activeCategoryLabel,
      isFollowing,
      onFollowingEnded,
      onFlipCardClosed,
      resultsLabel
    });
    this.initQueries();
    this.findControls();
    this.initState();
    this.installHistory();
    this.wireInterfaceEvents();
    this.syncInitialUI();
  }

  initQueries() {
    this.mobileLayoutQuery = matchMedia('(max-width: 720px)');
    this.flipLayoutQuery = matchMedia(FLIP_MEDIA_QUERY);
    this.touchQuery = matchMedia(TOUCH_MEDIA_QUERY);
  }

  findControls() {
    this.search = document.getElementById('search');
    this.menu = document.getElementById('menu-toggle');
    this.panel = document.getElementById('browse-panel');
    this.dock = document.getElementById('dock-content');
    this.dockMain = document.getElementById('dock-main');
    this.bubble = document.getElementById('search-bubble');
    this.strip = document.getElementById('results-strip');
    this.placeCard = findCard({
      cardId: 'place-card',
      headId: 'place-head',
      bodyId: 'place-body',
      handleId: 'card-handle'
    });
    this.routeCard = findCard({
      cardId: 'route-card',
      headId: 'route-head',
      bodyId: 'route-body',
      handleId: 'route-card-handle'
    });
    this.clearButton = document.getElementById('clear-search');
    this.activeChip = document.getElementById('active-category-chip');
    this.activeChipLabel = document.getElementById('active-category-chip-label');
    this.activeChipRemove = document.getElementById('active-category-chip-remove');
    this.queryChip = document.getElementById('query-chip');
    this.queryChipLabel = document.getElementById('query-chip-label');
    this.queryChipRemove = document.getElementById('query-chip-remove');
    this.desktopSearchPanel = document.getElementById('desktop-search-panel');
    this.footer = document.querySelector('.dock-footer');
  }

  initState() {
    this.view = 'closed';
    this.isResultsPanelOpen = false;
    // The Desktop layout shows its results beside a route, so only the last use tells which of them Back closes first.
    this.isSearchAboveRoute = false;
    this.areResultsMinimized = false;
    this.trigger = this.menu;
    this.isRestoringFocus = false;
    // On Flip, the menu button cycles through three screens; elsewhere it toggles the dock.
    // 'list' → dock open, results shown; 'modes' → dock open, modes menu shown.
    // When the dock is closed, flipDockScreen is null and view === 'closed'.
    this.flipDockScreen = null; // 'list' | 'modes' | null, meaningful only on Flip
    this.isResultsCompacted = false;
    this.cardFromDock = false;
    this.isRouteOpen = false;
    this.isNavigating = false;
    this.isApplyingHistory = false;
    this.pendingHistoryBacks = 0;
    this.queuedReconcile = false;
    // A Flip card opened from the dock returns there; a map pick returns to the bare map.
    this.flipCardOrigin = null; // 'map' | 'dock' | null
    this.flipReturnFocusElement = null;
    // Result rows are rebuilt after camera moves, so keep the listing id as well as the node.
    this.flipReturnResultId = null;
    this.deviceClass = this.currentDeviceClass();
    this.isApplyingDeviceClassChange = false;
    this.deviceChangeGeneration = 0;
    this.deviceChangeTimer = null;
  }

  currentDeviceClass() {
    return deviceClass(query =>
      query === FLIP_MEDIA_QUERY ? this.flipLayoutQuery : this.mobileLayoutQuery
    );
  }

  get isMobilePhone() {
    return this.currentDeviceClass() === 'mobile';
  }

  get isFlip() {
    return this.currentDeviceClass() === 'flip';
  }

  get isDesktop() {
    return this.currentDeviceClass() === 'desktop';
  }

  // Mobile and Flip share the narrow phone layout used by CSS and map geometry.
  get isPhoneLayout() {
    return this.currentDeviceClass() !== 'desktop';
  }

  // Whether system Back steps through everything open. With a mouse, Back leaves the page as on any other site.
  get hasBackSteps() {
    return this.isPhoneLayout || this.touchQuery.matches;
  }

  // Only one card shows at a time. Steps, gestures and map geometry always work on that one.
  get isRouteCardVisible() {
    return !this.routeCard.element.hidden;
  }

  get #visibleCard() {
    return this.isRouteCardVisible ? this.routeCard : this.placeCard;
  }

  get card() {
    return this.#visibleCard.element;
  }

  get cardHead() {
    return this.#visibleCard.head;
  }

  get cardBody() {
    return this.#visibleCard.body;
  }

  get cardHandle() {
    return this.#visibleCard.handle;
  }

  // A place opened from the map closes from Full. Results or a route stay one step below it.
  get hasPeekStep() {
    return this.view === 'search' || this.isRouteCardVisible;
  }

  get isCardDismissible() {
    return !(this.isRouteCardVisible && this.isNavigating);
  }

  get hasFlipCard() {
    return this.isFlip && !this.card.hidden;
  }

  // A route in Peek leaves the Flip Icon Button to the menu, because the other endpoint may come from search.
  get doesFlipCardClaimMenu() {
    const isRouteInPeek = this.isRouteCardVisible && this.card.dataset.state === 'peek';
    return this.hasFlipCard && !isRouteInPeek;
  }

  get state() {
    return searchBarState({hasQuery: this.hasQuery(), resultsVisible: this.areResultsVisible()});
  }

  notifyViewport({isDeviceClassChange = false, isCardResize = false} = {}) {
    this.onViewport?.({isDeviceClassChange, isCardResize});
  }

  wireInterfaceEvents() {
    this.menu.addEventListener('click', () => this.activateMenu());
    this.clearButton.addEventListener('click', () => this.clearQueryOrCloseResults());
    this.activeChipLabel.addEventListener('click', () => this.openChipTarget());
    this.activeChipRemove.addEventListener('click', () => this.onRemoveCategory?.());
    this.queryChipLabel.addEventListener('click', () => this.openChipTarget());
    this.queryChipRemove.addEventListener('click', () => this.clearQuery());
    this.strip.addEventListener('click', () => {
      if (this.isResultsCompacted && this.card.hidden) {
        this.restoreSearchBubble();
        return;
      }
      this.setCardState('peek');
    });
    for (const card of [this.placeCard, this.routeCard]) this.wireCard(card);
    this.wireSearchEvents();
    this.mobileLayoutQuery.addEventListener('change', () => this.handleDeviceClassChange());
    this.flipLayoutQuery.addEventListener('change', () => this.handleDeviceClassChange());
    window.visualViewport?.addEventListener('resize', () => this.onViewportResize());
    window.visualViewport?.addEventListener('scroll', () => this.syncViewport());
    window.addEventListener('resize', () => this.onViewportResize());
    this.startCardObserver();
    this.wireCategoryWheel();
  }

  wireCard(card) {
    card.handle.addEventListener('click', () => this.activateCardHandle());
    card.element.addEventListener('focusin', event => this.revealFocusedCardContent(event.target));
    card.head.addEventListener('click', event => {
      if ((!this.isMobilePhone && !this.hasFlipCard) || event.target.closest('button, a')) return;
      this.activateCardHandle();
    });
    this.wireCardGestures(card.element);
  }

  wireSearchEvents() {
    for (const type of ['focus', 'click']) {
      this.search.addEventListener(type, () => {
        if (this.isRestoringFocus) return;
        if (this.isFlip && this.flipDockScreen === 'modes') {
          this.showFlipList();
          this.onSearch?.();
          return;
        }
        this.openSearch();
      });
    }
    this.search.addEventListener('keydown', event => {
      const isSearchKey = event.key === 'Enter' && !event.isComposing;
      if (!isSearchKey || !this.isPhoneLayout) return;
      // The phone keyboard's Search key hides the keyboard; the bubble or dock keeps the results.
      // Enter during IME composition confirms a candidate and must leave the field focused.
      event.preventDefault();
      this.search.blur();
    });
    this.search.addEventListener('input', () => {
      if (this.isFlip && this.flipDockScreen === 'modes') this.showFlipList();
      this.syncClearButton();
      this.syncDesktopSearchUI();
      this.syncStandaloneChips();
      this.reconcile();
    });
  }

  restoreFocus(element) {
    this.isRestoringFocus = true;
    element?.focus({preventScroll: true});
    this.isRestoringFocus = false;
  }

  // Every resize in the burst restarts the timer; only the last one ends the device-change reason.
  #endDeviceClassChangeSoon() {
    const generation = this.deviceChangeGeneration;
    clearTimeout(this.deviceChangeTimer);
    this.deviceChangeTimer = setTimeout(() => {
      if (generation === this.deviceChangeGeneration) this.isApplyingDeviceClassChange = false;
    }, DEVICE_CHANGE_SETTLE_MILLISECONDS);
  }

  _endDeviceClassChangeSoon() {
    return this.#endDeviceClassChangeSoon();
  }

  #panelTargetFor(view) {
    if (view === 'search') return this.bubble;
    if (this.isDesktop && view === 'closed') return this.desktopSearchPanel;
    return this.dockMain;
  }

  _panelTargetFor(view) {
    return this.#panelTargetFor(view);
  }

  // A saved row can be detached by a results rebuild; the listing id finds its replacement after the dock returns.
  #visibleFlipReturnFocus(savedElement, resultId) {
    if (savedElement?.isConnected && savedElement.getClientRects().length > 0) return savedElement;
    if (!resultId) return null;
    const replacementRow = [...document.getElementById('results').querySelectorAll('.result')].find(
      row => row.dataset.id === resultId
    );
    return replacementRow?.getClientRects().length > 0 ? replacementRow : null;
  }

  _visibleFlipReturnFocus(savedElement, resultId) {
    return this.#visibleFlipReturnFocus(savedElement, resultId);
  }

  // A card folded from Mobile keeps its search or dock as the Flip return target. A card unfolded from Flip
  // keeps that origin so folding back returns to the same place; a desktop card has no origin to keep.
  #rememberFlipCardOrigin({from, to, sourceView}) {
    if (to !== 'flip') return;
    const hasPhonePanels = from === 'mobile' && (sourceView === 'search' || sourceView === 'dock');
    if (!hasPhonePanels && this.flipCardOrigin !== 'dock') return;
    this.flipCardOrigin = 'dock';
    this.cardFromDock = true;
  }

  _rememberFlipCardOrigin(options) {
    return this.#rememberFlipCardOrigin(options);
  }

  #isDesktopResultsPanelVisible() {
    return this.isDesktop &&
      !this.desktopSearchPanel.hidden &&
      this.desktopSearchPanel.dataset.state !== 'empty';
  }

  _isDesktopResultsPanelVisible() {
    return this.#isDesktopResultsPanelVisible();
  }
}

// Each feature module exports methods that take the interface instance as their first argument. A thin wrapper passes
// the receiver into that argument, so calls stay ordinary `this.method()` calls on the shell and in other modules.
for (const behaviour of [dock, history, viewport, cardBehaviour, gestures, routeCard]) {
  for (const [name, method] of Object.entries(behaviour)) {
    if (typeof method === 'function')
      MapInterface.prototype[name] = function (...args) {
        return method(this, ...args);
      };
  }
}
