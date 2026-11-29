// Browser-side interface harness. Playwright replaces __APP_BASE__ with Web's own origin, so this module imports the
// built interface modules that app.js uses. Real index.html markup and style.css stay in place; only app.js, MapLibre
// and the archive are absent. Small callbacks record what the interface asks the app to do and mirror its card wiring.
import {categories} from '__APP_BASE__shared/core.js';
import {deviceClass} from '__APP_BASE__shared/device-class.js';
import {MapInterface} from '__APP_BASE__interface/interface.js';

const element = id => document.getElementById(id);
const categoryNames = categories;

let state;
let interfaceInstance;

function syncDeviceClass() {
  document.body.dataset.device = deviceClass(matchMedia);
}

function renderCategories() {
  const categories = element('categories');
  categories.replaceChildren();
  for (const [value, label] of Object.entries({all: 'All', ...categoryNames})) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'category';
    button.dataset.category = value;
    button.setAttribute('aria-pressed', String(state.category === value));
    if (value === 'all') button.setAttribute('aria-label', 'All categories');
    button.textContent = label;
    categories.append(button);
  }
}

function renderResults() {
  const results = element('results');
  results.replaceChildren();
  for (let index = 1; index <= state.resultCount; index += 1) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'result';
    row.dataset.id = `node/${index}`;
    row.innerHTML = '<span class="symbol">C</span><strong></strong>';
    row.querySelector('strong').textContent = `Cafe ${index}`;
    results.append(row);
  }
}

function fillCard({title = 'Cafe 1', tall = false} = {}) {
  element('place-name').textContent = title;
  element('place-category').textContent = 'Cafe';
  element('place-subtitle').textContent = 'Podgorica';
  const details = element('place-details');
  details.replaceChildren();
  if (tall) {
    for (let paragraph = 1; paragraph <= 12; paragraph += 1) {
      const line = document.createElement('p');
      line.textContent = `Details section ${paragraph}`;
      details.append(line);
    }
  }
}

// place-selection hides the card before asking the interface to reset; keep that order so Flip origin handling matches.
function closeCardFromApp() {
  element('place-card').hidden = true;
  state.cardOpen = false;
  interfaceInstance.resetCardState();
}

function openCardFromApp(options = {}) {
  const card = element('place-card');
  const wasOpen = state.cardOpen;
  state.cardOpen = true;
  card.hidden = false;
  fillCard(options);
  const returnRow = options.returnRowId
    ? [...document.querySelectorAll('.result')].find(row => row.dataset.id === options.returnRowId)
    : null;
  interfaceInstance.placeCardOpened({
    returnFocusElement: returnRow ?? null,
    isCardReplacingSelection: wasOpen
  });
}

function wireAppEvents() {
  element('results').addEventListener('click', event => {
    const row = event.target.closest('.result');
    if (row) openCardFromApp({returnRowId: row.dataset.id});
  });
  element('close-place').addEventListener('click', () => {
    if (interfaceInstance.hasFlipCard) interfaceInstance.stepBackOrCloseFlipCard();
    else closeCardFromApp();
  });
  // Mirrors app.js: Escape is the shared step-back for a Flip card, then the dock, then search/card states.
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const card = element('place-card');
    if (!card.hidden) {
      if (interfaceInstance.hasFlipCard) interfaceInstance.stepBackOrCloseFlipCard();
      else closeCardFromApp();
    } else if (interfaceInstance.view === 'dock') {
      interfaceInstance.close(true);
    } else if (interfaceInstance.isDesktop && interfaceInstance.state === 'filled') {
      interfaceInstance.clearQuery();
      interfaceInstance.restoreFocus(element('search'));
    } else if (interfaceInstance.isDesktop && interfaceInstance.state === 'open') {
      interfaceInstance.closeResults();
    } else if (interfaceInstance.view !== 'closed') {
      interfaceInstance.close(true);
    }
  });
}

function snapshot() {
  const card = element('place-card');
  const box = card.getBoundingClientRect();
  const menuIcon = element('menu-toggle').querySelector('use');
  return {
    view: interfaceInstance.view,
    device: document.body.dataset.device,
    isApplyingDeviceClassChange: interfaceInstance.isApplyingDeviceClassChange,
    flipDockScreen: interfaceInstance.flipDockScreen,
    state: interfaceInstance.state,
    cardHidden: card.hidden,
    cardState: card.hidden ? null : (card.dataset.state ?? null),
    cardTop: Math.round(box.top),
    cardHeight: Math.round(box.height),
    cardInlineTop: card.style.top || null,
    cardScrollTop: card.scrollTop,
    cardScrollable: card.scrollHeight > card.clientHeight + 1,
    cardTouchAction: card.style.touchAction || null,
    bodyMobileCardState: document.body.dataset.mobileCardState ?? null,
    visibleHeight: getComputedStyle(document.documentElement).getPropertyValue('--visible-height').trim(),
    keyboardInset: getComputedStyle(document.documentElement).getPropertyValue('--keyboard-inset').trim(),
    searchTop: getComputedStyle(document.documentElement).getPropertyValue('--search-top').trim(),
    dockHidden: element('dock-content').hidden,
    dockMainHidden: element('dock-main').hidden,
    resultsHidden: element('results').hidden,
    footerHidden: document.querySelector('.dock-footer').hidden,
    menuLabel: element('menu-toggle').getAttribute('aria-label'),
    menuIcon: menuIcon.getAttribute('href'),
    menuAriaExpanded: element('menu-toggle').getAttribute('aria-expanded'),
    clearVisible: element('clear-search').dataset.clearVisible,
    clearAriaHidden: element('clear-search').getAttribute('aria-hidden'),
    activeChipHidden: element('active-category-chip').hidden,
    activeChipLabel: element('active-category-chip-label').textContent,
    queryChipHidden: element('query-chip').hidden,
    queryChipLabel: element('query-chip-label').textContent,
    searchExpanded: element('search').getAttribute('aria-expanded'),
    searchValue: element('search').value,
    resultsStripLabel: element('results-strip-label').textContent,
    panelParent: element('browse-panel').parentElement.id,
    categoriesScrollLeft: element('categories').scrollLeft,
    focusedId: document.activeElement?.id ?? null,
    cardAtLocate: document.body.dataset.cardAtLocate ?? null,
    callbacks: {...state.callbacks}
  };
}

export function installInterfaceHarness(options = {}) {
  state = {
    category: options.category ?? 'all',
    resultCount: options.resultCount ?? 4,
    cardOpen: false,
    callbacks: {search: 0, refreshed: 0, change: 0, viewport: 0, swipedAway: 0, resultsClosed: 0, categoryRemoved: 0, flipCardClosed: 0}
  };
  syncDeviceClass();
  renderCategories();
  renderResults();
  element('search').value = options.query ?? '';
  window.addEventListener('resize', syncDeviceClass);

  interfaceInstance = new MapInterface({
    onSearch: () => {
      state.callbacks.search += 1;
    },
    onResultsRefreshed: () => {
      state.callbacks.refreshed += 1;
    },
    onChange: () => {
      state.callbacks.change += 1;
    },
    onViewport: () => {
      state.callbacks.viewport += 1;
    },
    onCardSwipedAway: () => {
      state.callbacks.swipedAway += 1;
      closeCardFromApp();
    },
    onResultsClosed: () => {
      state.callbacks.resultsClosed += 1;
      closeCardFromApp();
    },
    onRemoveCategory: () => {
      state.callbacks.categoryRemoved += 1;
      state.category = 'all';
      renderCategories();
      interfaceInstance.syncStandaloneChips();
    },
    activeCategoryLabel: () => categoryNames[state.category] ?? '',
    onFlipCardClosed: ({restoreDock}) => {
      state.callbacks.flipCardClosed += 1;
      closeCardFromApp();
      if (restoreDock) interfaceInstance.setView('dock');
    },
    resultsLabel: () => {
      const categoryLabel = categoryNames[state.category] ?? 'All';
      const query = element('search').value.trim();
      return query ? `${categoryLabel} · “${query}”` : categoryLabel;
    }
  });
  wireAppEvents();

  window.interfaceHarness = {
    snapshot,
    openCard: openCardFromApp,
    closeCard: closeCardFromApp,
    setCategory(value) {
      state.category = value;
      renderCategories();
      interfaceInstance.syncStandaloneChips();
    },
    setCardState(value) {
      interfaceInstance.setCardState(value);
    },
    setView(value) {
      interfaceInstance.setView(value);
    },
    tapEmptyMap() {
      return interfaceInstance.handleEmptyMapTap();
    },
    setKeyboardHeight(pixels, offsetTop = 0) {
      Object.defineProperty(window.visualViewport, 'height', {
        configurable: true,
        value: Math.max(100, innerHeight - pixels)
      });
      Object.defineProperty(window.visualViewport, 'offsetTop', {configurable: true, value: offsetTop});
      window.visualViewport.dispatchEvent(new Event('resize'));
    },
    clearKeyboard() {
      delete window.visualViewport.height;
      window.visualViewport.dispatchEvent(new Event('resize'));
    },
    isApplyingDeviceClassChange: () => interfaceInstance.isApplyingDeviceClassChange,
    mapArea: () => interfaceInstance.mapArea()
  };
}
