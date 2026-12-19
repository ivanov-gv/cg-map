import {cardDragFrame, cardStateAfterDrag, flipCardActionAfterPull, flipCardDragFrame, touchVelocityPixelsPerMillisecond} from './cards.js';
import {CARD_PULL_THRESHOLD_PIXELS, DRAG_START_PIXELS, FLICK_VELOCITY_WINDOW_MILLISECONDS, WHEEL_GESTURE_MILLISECONDS} from './constants.js';

export function wireCardGestures(self) {
  self.wirePointerCardGestures();
  self.wireTouchCardGestures();
  self.wireCardWheel();
}

// Pointer events handle non-touch drags; phone and Flip touches use the shared pull listener below.
export function wirePointerCardGestures(self) {
  let pointerDrag = null;
  self.card.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch' && self.isMobilePhone) return;
    if (
      self.isFlip ||
      self.isDesktop ||
      event.button ||
      event.target.closest('a, .point-actions')
    )
      return;
    const isOnCardHeader = !!event.target.closest('#card-handle, #place-head');
    if (!isOnCardHeader && self.card.scrollTop > 0) return;
    pointerDrag = {
      id: event.pointerId,
      startYPixels: event.clientY,
      startHeightPixels: self.card.offsetHeight,
      hasMoved: false
    };
  });
  self.card.addEventListener('pointermove', (event) => {
    if (event.pointerId !== pointerDrag?.id) return;
    const deltaYPixels = event.clientY - pointerDrag.startYPixels;
    if (!pointerDrag.hasMoved && Math.abs(deltaYPixels) < DRAG_START_PIXELS) return;
    if (!pointerDrag.hasMoved) {
      // Capturing only now leaves a plain tap to reach the handle as a normal click.
      pointerDrag.hasMoved = true;
      self.card.setPointerCapture(event.pointerId);
      self.card.classList.add('dragging');
    }
    const draggedHeightPixels = pointerDrag.startHeightPixels - deltaYPixels;
    const minimumHeightPixels = Math.min(self.cardPeekHeight(), pointerDrag.startHeightPixels);
    self.card.style.maxHeight = `${Math.max(minimumHeightPixels, draggedHeightPixels)}px`;
    self.card.style.transform =
      draggedHeightPixels < minimumHeightPixels
        ? `translateY(${minimumHeightPixels - draggedHeightPixels}px)`
        : '';
  });
  const finish = event => {
    if (event.pointerId !== pointerDrag?.id) return;
    const {hasMoved, startYPixels} = pointerDrag;
    pointerDrag = null;
    if (!hasMoved) return;
    self.card.classList.remove('dragging');
    self.card.style.removeProperty('max-height');
    self.card.style.removeProperty('transform');
    if (event.type === 'pointercancel') return;
    const deltaYPixels = event.clientY - startYPixels;
    if (deltaYPixels > CARD_PULL_THRESHOLD_PIXELS) self.swipeCard('down');
    else if (deltaYPixels < -CARD_PULL_THRESHOLD_PIXELS && self.canStepCardUp()) self.swipeCard('up');
  };
  self.card.addEventListener('pointerup', finish);
  self.card.addEventListener('pointercancel', finish);
}

// Phone and Flip touches share the drag listener. Only their steps and settle actions differ.
export function wireTouchCardGestures(self) {
  let cardDrag = null;
  const cancel = () => {
    if (!cardDrag) return;
    cardDrag = null;
    self.card.classList.remove('dragging');
    self.clearCardDragGeometry();
  };
  self.card.addEventListener('touchstart', (event) => {
    const hasPullLayout = self.isMobilePhone || self.isFlip;
    if (!hasPullLayout || self.card.hidden || event.touches.length !== 1) {
      cancel();
      return;
    }
    const touch = event.touches[0];
    // The Flip handle is both a Peek button and a pull target; other controls keep their tap behavior.
    const isControl = touch.target.closest('a, .point-actions, button:not(#card-handle)');
    const isPhoneFullScrollable =
      self.isMobilePhone &&
      self.card.dataset.state === 'full' &&
      self.card.scrollHeight > self.card.clientHeight + 1 &&
      !touch.target.closest('#place-head, #card-handle');
    if (!isControl && !isPhoneFullScrollable) cardDrag = self.newCardDrag(touch, event.timeStamp);
  }, {passive: true});
  self.card.addEventListener('touchmove', (event) => {
    const touch = self.matchingTouch(event.touches, cardDrag?.identifier);
    if (!touch) return;
    const wasMoving = cardDrag.hasMoved;
    if (!self.advanceCardDrag(cardDrag, touch)) return;
    event.preventDefault();
    cardDrag.lastYPixels = touch.clientY;
    self.recordCardVelocitySample(cardDrag, touch.clientY, event.timeStamp, wasMoving);
    const deltaYPixels = touch.clientY - cardDrag.pullStartYPixels;
    const frame = cardDrag.isFlip
      ? flipCardDragFrame({state: cardDrag.state, deltaYPixels, steps: cardDrag.steps})
      : cardDragFrame({
          state: cardDrag.state,
          deltaYPixels,
          resultsBehind: cardDrag.resultsBehind,
          steps: cardDrag.steps
        });
    if (frame) {
      cardDrag.lastFrame = frame;
      self.applyCardDragFrame(frame);
    }
  }, {passive: false});
  const finish = event => {
    const touch = self.matchingTouch(event.changedTouches, cardDrag?.identifier);
    const drag = cardDrag;
    cancel();
    if (drag) self.settleCardDrag(drag, touch, event.type === 'touchcancel');
  };
  self.card.addEventListener('touchend', finish);
  self.card.addEventListener('touchcancel', finish);
}

export function matchingTouch(self, touchList, identifier) {
  return identifier === undefined
    ? null
    : Array.from(touchList).find(candidate => candidate.identifier === identifier);
}

export function newCardDrag(self, touch, timeMilliseconds) {
  const isFlip = self.isFlip;
  return {
    identifier: touch.identifier,
    isFlip,
    state: self.card.dataset.state,
    resultsBehind: self.view === 'search',
    steps: isFlip ? self.flipCardSteps() : self.phoneCardSteps(),
    hasMoved: false,
    startYPixels: touch.clientY,
    lastYPixels: touch.clientY,
    pullStartYPixels: touch.clientY,
    samples: [{y: touch.clientY, time: timeMilliseconds}]
  };
}

export function recordCardVelocitySample(self, drag, yPixels, timeMilliseconds, wasMoving) {
  // Scrolling in Fullscreen is not part of the pull; its velocity must not carry into the settle.
  if (!wasMoving && drag.state === 'fullscreen') drag.samples = [];
  drag.samples.push({y: yPixels, time: timeMilliseconds});
  while (
    drag.samples.length > 2 &&
    timeMilliseconds - drag.samples[0].time > FLICK_VELOCITY_WINDOW_MILLISECONDS
  )
    drag.samples.shift();
}

// Fullscreen owns vertical touches until its content is back at the top; then a downward pull moves the card.
export function advanceCardDrag(self, drag, touch) {
  if (drag.hasMoved) return true;
  const deltaYPixels = touch.clientY - drag.startYPixels;
  if (drag.state === 'fullscreen' && (self.card.scrollTop > 0 || deltaYPixels <= 0)) return false;
  if (Math.abs(deltaYPixels) < DRAG_START_PIXELS) return false;
  drag.hasMoved = true;
  self.cardSettleToken = (self.cardSettleToken ?? 0) + 1;
  drag.pullStartYPixels = touch.clientY;
  self.card.classList.add('dragging');
  return true;
}

export function settleCardDrag(self, drag, touch, isCancelled) {
  if (!drag.hasMoved) return;
  const lastYPixels = touch?.clientY ?? drag.lastYPixels;
  const deltaYPixels = lastYPixels - drag.pullStartYPixels;
  const velocityPixelsPerMillisecond = touchVelocityPixelsPerMillisecond(drag.samples);
  self.card.classList.remove('dragging');
  if (drag.isFlip) {
    const action = isCancelled
      ? null
      : flipCardActionAfterPull({state: drag.state, deltaYPixels, velocityPixelsPerMillisecond});
    // Reuse the button paths so a pull has their focus and history behavior, not a parallel state change.
    if (action === 'open') self.activateCardHandle();
    else if (action === 'back') self.stepBackOrCloseFlipCard();
    return;
  }
  const nextState = isCancelled
    ? drag.state
    : cardStateAfterDrag({
        state: drag.state,
        deltaYPixels,
        velocityPixelsPerMillisecond,
        resultsBehind: drag.resultsBehind,
        steps: drag.steps
      });
  if (nextState === 'closed') {
    self.onCardSwipedAway?.();
    return;
  }
  self.setCardState(nextState);
  if (isCancelled) return;
  const fromFrame = drag.lastFrame;
  if (fromFrame) self.settleCardGeometry(fromFrame, drag.steps[nextState], nextState);
}

export function settleCardGeometry(self, fromFrame, targetStep, targetState) {
  const token = (self.cardSettleToken ?? 0) + 1;
  self.cardSettleToken = token;
  // setCardState reads layout with CSS geometry; restore the dragged rectangle and resolve it before moving on.
  self.applyCardDragFrame(fromFrame);
  self.card.getBoundingClientRect();
  self.applyCardStepGeometry(targetStep);
  const animations = self.card.getAnimations();
  if (!animations.length) {
    self.clearCardDragGeometry();
    return;
  }
  Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
    if (self.cardSettleToken === token && self.card.dataset.state === targetState)
      self.clearCardDragGeometry();
  });
}

export function wireCardWheel(self) {
  let wheelGestureEndsMilliseconds = 0;
  self.card.addEventListener(
    'wheel',
    event => {
      if (self.isFlip || self.isDesktop) return;
      const isSteppingUp = event.deltaY > 0 && self.canStepCardUp();
      const isSwipingDown = event.deltaY < 0 && self.card.scrollTop === 0;
      if (!isSteppingUp && !isSwipingDown) return;
      event.preventDefault();
      if (performance.now() < wheelGestureEndsMilliseconds) return;
      wheelGestureEndsMilliseconds = performance.now() + WHEEL_GESTURE_MILLISECONDS;
      self.swipeCard(isSteppingUp ? 'up' : 'down');
    },
    {passive: false}
  );
}

// The phone category strip has no scrollbar, so a mouse wheel scrolls it sideways.
export function wireCategoryWheel(self) {
  const strip = document.getElementById('categories');
  strip.addEventListener(
    'wheel',
    (event) => {
      if (self.isDesktop || !event.deltaY || event.deltaX) return;
      event.preventDefault();
      strip.scrollLeft += event.deltaY;
    },
    {passive: false}
  );
}
