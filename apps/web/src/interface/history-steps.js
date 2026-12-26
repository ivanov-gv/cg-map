// Pure mapping between the visible UI state and browser history depth.
// openSteps returns ordered steps away from the opening view; stateAfterBack returns
// the UI state one step back so Back and UI closes reach the same state.

export const STEP = Object.freeze({
  RESULTS_PANEL: 'results-panel',
  CATEGORY: 'category',
  QUERY: 'query',
  SEARCH_BUBBLE: 'search-bubble',
  SEARCH_STRIP: 'search-strip',
  CARD_PEEK: 'card-peek',
  CARD_FULL: 'card-full',
  CARD_FULLSCREEN: 'card-fullscreen',
  DOCK: 'dock',
  FLIP_MODES: 'flip-modes',
  ROUTE_PLAN: 'route-plan',
  ROUTE_PEEK: 'route-peek',
  ROUTE_FULL: 'route-full',
  ROUTE_FULLSCREEN: 'route-fullscreen',
  FOLLOWING: 'following'
});

export function historyMarker(depth) {
  return {depth};
}

export function depthOf(marker) {
  return typeof marker?.depth === 'number' ? marker.depth : null;
}

// UI state:
// {
//   view: 'closed' | 'search' | 'dock',
//   isDesktop?: boolean, // the Desktop layout shows its panels beside each other, also on a wide touch screen
//   isFlip: boolean, // Flip has no Full step: Fullscreen steps directly back to Peek
//   flipDockScreen: 'list' | 'modes' | null,
//   resultsCompacted: boolean, // true when search bubble is compacted to the strip
//   card: null | { state: 'peek' | 'full' | 'fullscreen', fromDock: boolean },
//   routeCard?: null | { state: 'peek' | 'full' | 'fullscreen', isNavigating: boolean },
//   hasCategory?: boolean, hasQuery?: boolean, // a filter marks the map also while search is closed
//   hasResultsPanel?: boolean, // the Desktop layout's results are open below the search bar, on a touch screen
//   isSearchAboveRoute?: boolean, // the Desktop layout's search was used after the route was opened
//   isFollowing?: boolean // the map follows the person
// }
// The layers lie on each other in this order, and Back always takes a step out of the top one. A place, search or the
// dock covers an open route and the followed position. A filter lies below everything, because it stays on the map when
// the panels close.
export function openSteps(state) {
  if (!state) return [];
  const layers = [filterSteps(state), routeAndFollowingSteps(state)];
  if (state.isSearchAboveRoute) layers.reverse();
  return [...layers.flat(), ...panelSteps(state)];
}

// A Fullscreen route card hides the map. Ending following behind it would look like a Back that does nothing, so the
// card steps down first.
function routeAndFollowingSteps(state) {
  const steps = routeSteps(state);
  const coveringSteps = isRouteCoveringMap(state) ? steps.splice(-1) : [];
  return [...steps, ...followingSteps(state), ...coveringSteps];
}

function isRouteCoveringMap({routeCard}) {
  return routeCard?.state === 'fullscreen';
}

function filterSteps({hasResultsPanel, hasCategory, hasQuery}) {
  const steps = [];
  if (hasResultsPanel) steps.push(STEP.RESULTS_PANEL);
  if (hasCategory) steps.push(STEP.CATEGORY);
  if (hasQuery) steps.push(STEP.QUERY);
  return steps;
}

// Navigation always follows the person, so leaving it is one step and not two.
function followingSteps({isFollowing, routeCard}) {
  return isFollowing && !routeCard?.isNavigating ? [STEP.FOLLOWING] : [];
}

function routeSteps({routeCard, isFlip}) {
  if (!routeCard) return [];
  // Navigation starts from a plan, so leaving its lowest step returns to that plan.
  const steps = routeCard.isNavigating ? [STEP.ROUTE_PLAN, STEP.ROUTE_PEEK] : [STEP.ROUTE_PEEK];
  if (routeCard.state === 'peek') return steps;
  steps.push(STEP.ROUTE_FULL);
  // As for a place, Flip's expanded card shares the Full step, so Back returns to Peek.
  if (routeCard.state === 'fullscreen' && !isFlip) steps.push(STEP.ROUTE_FULLSCREEN);
  return steps;
}

function panelSteps(state) {
  const steps = [];
  if (state.view === 'search') {
    steps.push(STEP.SEARCH_BUBBLE);
    if (state.resultsCompacted && !state.card) {
      steps.push(STEP.SEARCH_STRIP);
      return steps;
    }
    if (state.card) appendCardSteps(steps, state.card, {overSearch: true, isFlip: !!state.isFlip});
    return steps;
  }
  if (state.view === 'dock' && state.isDesktop) {
    // The dock stands beside the card that was chosen in it.
    return state.card ? [STEP.DOCK, STEP.CARD_PEEK] : [STEP.DOCK];
  }
  if (state.view === 'dock') {
    // A visible dock sits above a card behind it, so the dock is the top step to Back out of.
    if (state.card) appendCardSteps(steps, state.card, {overSearch: false, isFlip: !!state.isFlip});
    steps.push(STEP.DOCK);
    if (state.flipDockScreen === 'modes') steps.push(STEP.FLIP_MODES);
    return steps;
  }
  if (state.card?.fromDock) {
    // A Flip card opened from the dock hides the dock, but its step still sits above it.
    steps.push(STEP.DOCK);
  }
  if (state.card) appendCardSteps(steps, state.card, {overSearch: false, isFlip: !!state.isFlip});
  return steps;
}

function appendCardSteps(steps, card, {overSearch, isFlip}) {
  // A non-Flip card outside search has no Peek step: Back from Full closes it.
  if (overSearch || isFlip || card.state === 'peek') steps.push(STEP.CARD_PEEK);
  if (card.state === 'peek') return;
  steps.push(STEP.CARD_FULL);
  // Flip's expanded card is Fullscreen; it shares the Full step so Back returns to Peek.
  if (card.state === 'fullscreen' && !isFlip) steps.push(STEP.CARD_FULLSCREEN);
}

export function stateAfterBack(state) {
  const layersBelowPanels = pickLayersBelowPanels(state);
  if (panelSteps(state).length > 0) return {...panelsAfterBack(state), ...layersBelowPanels};
  return {...openingState(), ...layersBelowPanels, ...lowerLayerAfterBack(state)};
}

// Only the layers this state names, so a caller that does not know a layer gets none back.
function pickLayersBelowPanels(state) {
  const names = ['isSearchAboveRoute', 'hasResultsPanel', 'hasCategory', 'hasQuery', 'routeCard', 'isFollowing'];
  return Object.fromEntries(names.filter(name => name in state).map(name => [name, state[name]]));
}

function lowerLayerAfterBack(state) {
  const layers = [routeLayerAfterBack(state), filterLayerAfterBack(state)];
  if (state.isSearchAboveRoute) layers.reverse();
  return layers.find(Boolean) ?? {};
}

function routeLayerAfterBack(state) {
  if (followingSteps(state).length > 0 && !isRouteCoveringMap(state)) return {isFollowing: false};
  return state.routeCard ? routeAfterBack(state) : null;
}

function filterLayerAfterBack(state) {
  if (state.hasQuery) return {hasQuery: false};
  if (state.hasCategory) return {hasCategory: false};
  return state.hasResultsPanel ? {hasResultsPanel: false} : null;
}

// Navigation takes following with it, so the plan does not need another step for that.
function routeAfterBack(state) {
  const routeCard = routeCardAfterBack(state);
  const isLeavingNavigation = state.routeCard.isNavigating && !routeCard.isNavigating;
  return isLeavingNavigation && state.isFollowing ? {routeCard, isFollowing: false} : {routeCard};
}

function routeCardAfterBack({routeCard, isFlip}) {
  if (routeCard.state === 'fullscreen' && !isFlip) return {...routeCard, state: 'full'};
  if (routeCard.state !== 'peek') return {...routeCard, state: 'peek'};
  return routeCard.isNavigating ? {state: 'peek', isNavigating: false} : null;
}

function panelsAfterBack(state) {
  const steps = panelSteps(state);
  const top = steps[steps.length - 1];
  switch (top) {
    case STEP.SEARCH_BUBBLE:
      return openingState();
    case STEP.SEARCH_STRIP:
      return {...openingState(), view: 'search'};
    case STEP.CARD_PEEK:
      // Closing a card returns to whatever launched it on Flip, or stands beside it on Desktop: dock, search, or the map.
      if (state.card?.fromDock || state.view === 'dock') return {...openingState(), view: 'dock', flipDockScreen: 'list'};
      if (state.view === 'search') return {...openingState(), view: 'search'};
      return openingState();
    case STEP.CARD_FULL:
      if (steps.includes(STEP.CARD_PEEK)) return withCardState(state, 'peek');
      return openingState();
    case STEP.CARD_FULLSCREEN:
      return withCardState(state, 'full');
    case STEP.DOCK:
      if (state.view === 'dock' && state.card) {
        // Closing a visible dock uncovers the card behind it; a Peek needs the results that a view change removes.
        const card = {...state.card, state: state.card.state === 'peek' ? 'full' : state.card.state};
        return {...openingState(), card};
      }
      return openingState();
    case STEP.FLIP_MODES:
      return {...openingState(), view: 'dock', flipDockScreen: 'list'};
    default:
      return openingState();
  }
}

function openingState() {
  return {view: 'closed', flipDockScreen: null, resultsCompacted: false, card: null};
}

function withCardState(state, cardState) {
  return {
    ...state,
    card: state.card ? {...state.card, state: cardState} : {state: cardState, fromDock: false}
  };
}
