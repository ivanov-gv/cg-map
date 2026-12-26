import test from 'node:test';
import assert from 'node:assert/strict';
import {STEP, depthOf, historyMarker, openSteps, stateAfterBack} from './history-steps.js';

const opening = {view: 'closed', flipDockScreen: null, resultsCompacted: false, card: null};

test('opening view has no steps', () => {
  assert.deepEqual(openSteps(opening), []);
  assert.deepEqual(stateAfterBack(opening), opening);
  assert.deepEqual(historyMarker(0), {depth: 0});
  assert.deepEqual(historyMarker(2), {depth: 2});
  assert.equal(depthOf({depth: 1}), 1);
  assert.equal(depthOf({}), null);
  assert.equal(depthOf(null), null);
});

test('search bubble is one step and Back closes it', () => {
  const state = {...opening, view: 'search'};
  assert.deepEqual(openSteps(state), [STEP.SEARCH_BUBBLE]);
  assert.deepEqual(stateAfterBack(state), opening);
});

test('compacted results strip is a step above the bubble and Back returns to the bubble', () => {
  const strip = {...opening, view: 'search', resultsCompacted: true};
  assert.deepEqual(openSteps(strip), [STEP.SEARCH_BUBBLE, STEP.SEARCH_STRIP]);
  assert.deepEqual(stateAfterBack(strip), {...opening, view: 'search'});
  assert.deepEqual(stateAfterBack({...opening, view: 'search'}), opening);
});

test('phone card over search steps peek, full, fullscreen', () => {
  const peek = {...opening, view: 'search', card: {state: 'peek', fromDock: false}};
  const full = {...opening, view: 'search', card: {state: 'full', fromDock: false}};
  const fullscreen = {...opening, view: 'search', card: {state: 'fullscreen', fromDock: false}};
  assert.deepEqual(openSteps(peek), [STEP.SEARCH_BUBBLE, STEP.CARD_PEEK]);
  assert.deepEqual(openSteps(full), [STEP.SEARCH_BUBBLE, STEP.CARD_PEEK, STEP.CARD_FULL]);
  assert.deepEqual(openSteps(fullscreen), [
    STEP.SEARCH_BUBBLE,
    STEP.CARD_PEEK,
    STEP.CARD_FULL,
    STEP.CARD_FULLSCREEN
  ]);
  assert.deepEqual(stateAfterBack(fullscreen), full);
  assert.deepEqual(stateAfterBack(full), peek);
  assert.deepEqual(stateAfterBack(peek), {...opening, view: 'search'});
  assert.deepEqual(stateAfterBack({...opening, view: 'search'}), opening);
});

test('map-tap card has no Peek step: Back from Full closes it', () => {
  const full = {...opening, card: {state: 'full', fromDock: false}};
  const fullscreen = {...opening, card: {state: 'fullscreen', fromDock: false}};
  assert.deepEqual(openSteps(full), [STEP.CARD_FULL]);
  assert.deepEqual(openSteps(fullscreen), [STEP.CARD_FULL, STEP.CARD_FULLSCREEN]);
  assert.deepEqual(stateAfterBack(fullscreen), full);
  assert.deepEqual(stateAfterBack(full), opening);
});

test('dock and Flip modes chain', () => {
  const dock = {...opening, view: 'dock', flipDockScreen: 'list'};
  const modes = {...opening, view: 'dock', flipDockScreen: 'modes'};
  assert.deepEqual(openSteps(dock), [STEP.DOCK]);
  assert.deepEqual(openSteps(modes), [STEP.DOCK, STEP.FLIP_MODES]);
  assert.deepEqual(stateAfterBack(modes), dock);
  assert.deepEqual(stateAfterBack(dock), opening);
});

test('an open dock is the top step even when a card is behind it', () => {
  const fullBehindDock = {
    ...opening,
    view: 'dock',
    flipDockScreen: 'list',
    card: {state: 'full', fromDock: false}
  };
  const peekBehindDock = {...fullBehindDock, card: {state: 'peek', fromDock: false}};

  assert.deepEqual(openSteps(fullBehindDock), [STEP.CARD_FULL, STEP.DOCK]);
  assert.deepEqual(stateAfterBack(fullBehindDock), {
    ...opening,
    card: {state: 'full', fromDock: false}
  });
  // A Peek card cannot stay in Peek once the results behind it close with the dock.
  assert.deepEqual(stateAfterBack(peekBehindDock), {
    ...opening,
    card: {state: 'full', fromDock: false}
  });
});

test('Flip card opened from dock returns to dock when the card closes', () => {
  const peek = {
    ...opening,
    view: 'search',
    card: {state: 'peek', fromDock: true}
  };
  const full = {
    ...opening,
    view: 'search',
    card: {state: 'full', fromDock: true}
  };
  assert.deepEqual(openSteps(full), [STEP.SEARCH_BUBBLE, STEP.CARD_PEEK, STEP.CARD_FULL]);
  assert.deepEqual(stateAfterBack(full), peek);
  assert.deepEqual(stateAfterBack(peek), {...opening, view: 'dock', flipDockScreen: 'list'});
});

test('Flip card steps backs from Fullscreen to Peek and then to its own origin', () => {
  const mapPeek = {...opening, isFlip: true, card: {state: 'peek', fromDock: false}};
  const mapFullscreen = {...mapPeek, card: {state: 'fullscreen', fromDock: false}};
  const dockPeek = {...opening, isFlip: true, card: {state: 'peek', fromDock: true}};

  assert.deepEqual(openSteps(mapPeek), [STEP.CARD_PEEK]);
  assert.deepEqual(openSteps(mapFullscreen), [STEP.CARD_PEEK, STEP.CARD_FULL]);
  assert.deepEqual(stateAfterBack(mapFullscreen), mapPeek);
  assert.deepEqual(stateAfterBack(mapPeek), opening);

  assert.deepEqual(openSteps(dockPeek), [STEP.DOCK, STEP.CARD_PEEK]);
  assert.deepEqual(stateAfterBack(dockPeek), {...opening, view: 'dock', flipDockScreen: 'list'});
});

test('an open route is the layer below a place or search, so Back uncovers it before stepping it down', () => {
  const routeCard = {state: 'full', isNavigating: false};
  const route = {...opening, routeCard};
  const placeOverRoute = {...route, card: {state: 'full', fromDock: false}};
  assert.deepEqual(openSteps(placeOverRoute), [STEP.ROUTE_PEEK, STEP.ROUTE_FULL, STEP.CARD_FULL]);
  assert.deepEqual(stateAfterBack(placeOverRoute), route);
  assert.deepEqual(stateAfterBack({...route, view: 'search'}), route);
  assert.deepEqual(stateAfterBack(route), {...opening, routeCard: {...routeCard, state: 'peek'}});
  assert.deepEqual(stateAfterBack(stateAfterBack(route)), {...opening, routeCard: null});
});

test('Back from the lowest navigation step returns to the plan instead of closing the route', () => {
  const navigating = {...opening, routeCard: {state: 'peek', isNavigating: true}};
  assert.deepEqual(openSteps(navigating), [STEP.ROUTE_PLAN, STEP.ROUTE_PEEK]);
  assert.deepEqual(stateAfterBack(navigating), {...opening, routeCard: {state: 'peek', isNavigating: false}});
});

test('a filter stays on the map after search closes, so Back clears the query and then the category', () => {
  const filtered = {...opening, hasCategory: true, hasQuery: true};
  const searching = {...filtered, view: 'search'};
  assert.deepEqual(openSteps(searching), [STEP.CATEGORY, STEP.QUERY, STEP.SEARCH_BUBBLE]);
  assert.deepEqual(stateAfterBack(searching), filtered);
  assert.deepEqual(stateAfterBack(filtered), {...filtered, hasQuery: false});
  assert.deepEqual(stateAfterBack(stateAfterBack(filtered)), {...opening, hasCategory: false, hasQuery: false});
});

test('Back ends following before it steps the route or the filter below it', () => {
  const plan = {state: 'peek', isNavigating: false};
  const following = {...opening, hasQuery: true, routeCard: plan, isFollowing: true};
  assert.deepEqual(openSteps(following), [STEP.QUERY, STEP.ROUTE_PEEK, STEP.FOLLOWING]);
  assert.deepEqual(stateAfterBack({...following, view: 'search'}), following);
  assert.deepEqual(stateAfterBack(following), {...following, isFollowing: false});
  assert.deepEqual(stateAfterBack(stateAfterBack(following)), {...opening, hasQuery: true, routeCard: null, isFollowing: false});
});

test('a Fullscreen route card hides the map, so Back lowers it before it ends following', () => {
  const plan = {...opening, routeCard: {state: 'fullscreen', isNavigating: false}, isFollowing: true};
  assert.deepEqual(openSteps(plan), [STEP.ROUTE_PEEK, STEP.ROUTE_FULL, STEP.FOLLOWING, STEP.ROUTE_FULLSCREEN]);
  const lowered = stateAfterBack(plan);
  assert.deepEqual(lowered, {...plan, routeCard: {state: 'full', isNavigating: false}});
  assert.deepEqual(stateAfterBack(lowered), {...lowered, isFollowing: false});
});

test('on a wide touch screen the results panel closes last, after the query typed into it', () => {
  const searching = {...opening, hasResultsPanel: true, hasQuery: true, card: {state: 'peek', fromDock: false}};
  assert.deepEqual(openSteps(searching), [STEP.RESULTS_PANEL, STEP.QUERY, STEP.CARD_PEEK]);
  const withoutCard = stateAfterBack(searching);
  assert.deepEqual(withoutCard, {...opening, hasResultsPanel: true, hasQuery: true});
  const withoutQuery = stateAfterBack(withoutCard);
  assert.deepEqual(withoutQuery, {...opening, hasResultsPanel: true, hasQuery: false});
  assert.deepEqual(stateAfterBack(withoutQuery), {...opening, hasResultsPanel: false, hasQuery: false});
});

test('on a wide touch screen search opened during navigation closes before navigation ends', () => {
  const navigating = {...opening, routeCard: {state: 'peek', isNavigating: true}, isFollowing: true};
  const searching = {...navigating, isSearchAboveRoute: true, hasResultsPanel: true, hasQuery: true};
  assert.deepEqual(openSteps(searching), [STEP.ROUTE_PLAN, STEP.ROUTE_PEEK, STEP.RESULTS_PANEL, STEP.QUERY]);
  const withoutQuery = stateAfterBack(searching);
  assert.deepEqual(withoutQuery, {...searching, hasQuery: false});
  const withoutPanel = stateAfterBack(withoutQuery);
  assert.deepEqual(withoutPanel, {...searching, hasQuery: false, hasResultsPanel: false});
  assert.deepEqual(stateAfterBack(withoutPanel).routeCard, {state: 'peek', isNavigating: false});
});

test('in the Desktop layout a card closes before the dock beside it', () => {
  const dockAndCard = {...opening, view: 'dock', flipDockScreen: 'list', isDesktop: true, card: {state: 'peek', fromDock: false}};
  assert.deepEqual(openSteps(dockAndCard), [STEP.DOCK, STEP.CARD_PEEK]);
  const dock = stateAfterBack(dockAndCard);
  assert.deepEqual(dock, {...opening, view: 'dock', flipDockScreen: 'list'});
  assert.deepEqual(stateAfterBack(dock), opening);
});

test('every step Back takes leaves exactly one step fewer, so no step has to be added to the history', () => {
  const navigating = {
    ...opening,
    view: 'search',
    card: {state: 'fullscreen', fromDock: false},
    routeCard: {state: 'fullscreen', isNavigating: true},
    hasResultsPanel: true,
    hasCategory: true,
    hasQuery: true,
    isFollowing: true
  };
  let state = navigating;
  for (let depth = openSteps(navigating).length; depth > 0; depth -= 1) {
    assert.equal(openSteps(state).length, depth);
    state = stateAfterBack(state);
  }
  assert.deepEqual(openSteps(state), []);
});
