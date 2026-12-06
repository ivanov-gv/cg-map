// Device-class decisions are pure: the interface shell supplies the current view, card and layout.
// They live apart from DOM work so folding rules stay testable without a browser.

// The Flip screen owns the footer: only ◇ Modes shows it, regardless of results or keyboard.
// Elsewhere the footer stays available unless the keyboard would cover it.
export function isDockFooterVisible({isFlipLayout, isDockOpen, flipDockScreen, isKeyboardOpen}) {
  if (isFlipLayout && isDockOpen) return flipDockScreen === 'modes';
  return !isKeyboardOpen;
}

// A phone that folds keeps its open work, but each device class owns a different way to show panels.
// Search and dock are one Flip dock; the Flip modes menu returns to the Mobile dock. An open card owns the
// Flip screen, so its dock stays only as a return target; unfolding restores Mobile's results behind the card.
export function viewForDeviceClass({view, flipDockScreen, flipCardOrigin, hasCard, from, to}) {
  if (from === to) return {view, flipDockScreen};
  if (from === 'mobile' && to === 'flip') {
    if (hasCard) return {view: 'closed', flipDockScreen: null};
    if (view === 'search' || view === 'dock') return {view: 'dock', flipDockScreen: 'list'};
    return {view: 'closed', flipDockScreen: null};
  }
  if (from === 'flip' && to === 'mobile') {
    if (hasCard) {
      return {view: flipCardOrigin === 'dock' ? 'search' : view, flipDockScreen: null};
    }
    if (view === 'dock' || flipCardOrigin === 'dock') return {view: 'dock', flipDockScreen: null};
    return {view, flipDockScreen: null};
  }
  if (to === 'desktop' && view === 'search') return {view: 'dock', flipDockScreen: null};
  return {view, flipDockScreen};
}

// Mobile Full becomes Flip Peek; Fullscreen survives both directions. A Flip Peek returns as a Mobile Peek.
// Desktop has no card steps; a layout without steps opens the card at the target phone's default step.
export function cardStateForDeviceClass({state, to, from, view = 'closed'}) {
  if (to === 'desktop') return null;
  if (to === 'flip') return state === 'fullscreen' ? 'fullscreen' : 'peek';
  if (to === 'mobile') {
    if (from === 'flip') return ['peek', 'fullscreen'].includes(state) ? state : 'peek';
    if (state === 'peek' || state === 'fullscreen') return state;
    return view === 'search' ? 'peek' : 'full';
  }
  return state;
}
