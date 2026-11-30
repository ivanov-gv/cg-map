// Search bar, chip and geometry rules. These stay pure so the same decision can be checked without a browser.

// The bar is Empty without results, Open with results and no query, and Filled with a query.
export function searchBarState({hasQuery, resultsVisible}) {
  if (hasQuery) return 'filled';
  return resultsVisible ? 'open' : 'empty';
}

// Flip reserves × for clearing a query; its Icon Button owns closing the dock.
export function isClearButtonVisible({state, isFlipLayout}) {
  if (isFlipLayout) return state === 'filled';
  return state !== 'empty';
}

// The map chip replaces the category row while that row is off screen; Fullscreen covers the map.
export function isActiveChipVisible({
  hasCategory,
  view,
  cardState,
  cardHidden,
  isDesktopLayout,
  isFlipLayout = false
}) {
  if (isDesktopLayout || !hasCategory || view !== 'closed') return false;
  if (isFlipLayout && !cardHidden) return false;
  // A phone Peek or Full card sits below the header, so the chip stays above the card with it.
  // Only Fullscreen hides the header, and Flip's own chips hide under every card state above.
  return cardHidden || cardState !== 'fullscreen';
}

// Flip uses the top row for a query only where the map is visible; the dock's own bar shows it otherwise.
export function isQueryChipVisible({hasQuery, view, cardHidden, isFlipLayout}) {
  return isFlipLayout && hasQuery && view === 'closed' && cardHidden;
}

// An active search filter is a non-empty query or a non-All category. Result marks follow that filter on every device,
// not the list's visibility or the panels covering it.
export function hasActiveSearchFilter({hasQuery, hasCategory}) {
  return hasQuery || hasCategory;
}

// All geometry is in CSS pixels in the map container, including the keyboard's visible viewport.
export function searchBounds({height, top = 0, inset = 12, barHeight = 54}) {
  // Header, fixed categories, and results occupy the upper half of the unobscured screen.
  // 16 px is the space between the bar and the panel below it.
  const gapBelowBar = 16;
  const headerBottom = inset + barHeight + gapBelowBar;
  return {top: top + headerBottom, maxHeight: Math.max(0, height / 2 - headerBottom)};
}
