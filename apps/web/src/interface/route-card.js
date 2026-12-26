// The route card shares one shell with the place card: the same steps, gestures and history. It stays open under a
// chosen place, search or the dock, and returns when they close, so looking something up never loses the route.

// Adopts the card's steps: the card comes up far enough to show its choices. A card already on screen keeps its step,
// because a start that was still being found can arrive at any time.
export function openRouteCard(self) {
  self.isRouteOpen = true;
  if (!self.isRouteCardVisible) delete self.routeCard.element.dataset.state;
  self.syncRouteCard();
  self.syncLocateClearance();
  self.notifyViewport();
  self.reconcile();
}

// The person turned from search to the route or to their position, so in the Desktop layout Back leaves that first.
export function moveSearchBelowRoute(self) {
  self.isSearchAboveRoute = false;
}

export function closeRouteCard(self) {
  if (!self.isRouteOpen) return;
  const hasFocus = self.routeCard.element.contains(document.activeElement);
  self.isRouteOpen = false;
  self.isNavigating = false;
  self.syncRouteCard();
  if (hasFocus) self.restoreFocus(self.menu);
  self.clearCardStep(self.routeCard);
  self.syncLocateClearance();
  self.reconcile();
}

// Navigation keeps the card on screen: it cannot be pulled away, and Back returns to the plan it started from.
export function setNavigating(self, isNavigating) {
  self.isNavigating = isNavigating;
  if (isNavigating) self.moveSearchBelowRoute();
  const nextState = isNavigating ? 'peek' : self.routeCard.element.dataset.state;
  if (self.isRouteCardVisible && self.isPhoneLayout) self.setCardState(nextState);
  else self.reconcile();
}

// Decides from the current panels whether the route card shows. Call it whenever a card, the view or the device changes.
export function syncRouteCard(self) {
  const card = self.routeCard.element;
  const isUnderPlace = !self.placeCard.element.hidden;
  const isUnderPanel = self.isPhoneLayout && self.view !== 'closed';
  const isVisible = self.isRouteOpen && !isUnderPlace && !isUnderPanel;
  const hasChangedVisibility = card.hidden === isVisible;
  card.hidden = !isVisible;
  if (self.isRouteOpen) self.syncRouteCardStep();
  if (!hasChangedVisibility) return;
  if (isVisible && card.dataset.state)
    self.setCardState(card.dataset.state, {notify: false, skipReconcile: true});
  self.syncMobileCardPresentation();
  self.syncMenuIcon();
}

// Each device class has its own steps. A hidden card needs a valid one too, because history counts it.
export function syncRouteCardStep(self) {
  const card = self.routeCard.element;
  if (self.isDesktop) {
    self.clearCardStep(self.routeCard);
    return;
  }
  if (self.isFlip) {
    card.dataset.state = card.dataset.state === 'fullscreen' ? 'fullscreen' : 'peek';
    return;
  }
  card.dataset.state ??= 'full';
}

// On Flip the close button, a pull that may close the card, and the Icon Button in Fullscreen take the step Back would
// take.
export function stepBackRouteCard(self) {
  if (self.card.dataset.state === 'fullscreen') {
    self.setCardState('peek');
    self.restoreFocus(self.menu);
    return;
  }
  self.onRouteCardDismissed?.();
}
