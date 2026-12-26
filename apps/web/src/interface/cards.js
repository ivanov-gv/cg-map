// Card steps and gesture thresholds are pure decisions. The interface shell supplies measured steps and applies the
// returned state or rectangle; no DOM state is stored here.

import {stateAfterBack} from './history-steps.js';
import {CARD_FLICK_VELOCITY_PIXELS_PER_MILLISECOND, CARD_PULL_THRESHOLD_PIXELS, PHONE_CARD_INSET_PIXELS} from './constants.js';

// Swiping steps the phone card through peek, full and fullscreen. Swiping down
// from full returns to peek where the card has that step (above results, or a route), and closes any other card.
// A card that is not dismissible, such as active navigation, stays in peek instead of closing.
export function cardStateAfterSwipe({state, direction, hasPeekStep, isDismissible = true}) {
  if (direction === 'up') {
    if (state === 'peek') return 'full';
    return 'fullscreen';
  }
  if (state === 'fullscreen') return 'full';
  if (state === 'full' && hasPeekStep) return 'peek';
  return isDismissible ? 'closed' : state;
}

// Flip and other non-phone layouts keep the earlier two-step card: up opens full,
// down from full returns to peek where the card has that step, and down from peek closes.
export function cardStateAfterSwipeWithoutFullscreen({state, direction, hasPeekStep}) {
  if (direction === 'up') return 'full';
  return state === 'full' && hasPeekStep ? 'peek' : 'closed';
}

// All settled steps share one coordinate system: the map container, whose top is the phone screen top.
// The bottom anchor is the card's resting edge; fullscreen has no gutter and reaches the screen bottom.
export function phoneCardSteps({viewportHeight, bottomInset, peekHeight, fullHeight}) {
  const bottom = viewportHeight - bottomInset;
  return {
    peek: {top: bottom - peekHeight, height: peekHeight, bottom, inset: PHONE_CARD_INSET_PIXELS},
    full: {top: bottom - fullHeight, height: fullHeight, bottom, inset: PHONE_CARD_INSET_PIXELS},
    fullscreen: {top: 0, height: viewportHeight, bottom: viewportHeight, inset: 0},
    closed: {top: bottom, height: 0, bottom, inset: PHONE_CARD_INSET_PIXELS}
  };
}

// Interpolates the card's whole rectangle towards an adjacent step. Fullscreen grows upward under the finger;
// coming back it sinks downward, so its top edge uncovers the map instead of its bottom edge rising.
function interpolatedCardDragFrame(from, to, deltaYPixels, targetState) {
  const travelPixels = Math.abs(from.top - to.top);
  const progress = travelPixels ? Math.min(1, Math.abs(deltaYPixels) / travelPixels) : 1;
  const interpolate = (start, end) => start + (end - start) * progress;
  return {
    targetState,
    rect: {
      top: interpolate(from.top, to.top),
      height: interpolate(from.height, to.height),
      bottom: interpolate(from.bottom, to.bottom),
      inset: interpolate(from.inset, to.inset)
    }
  };
}

export function cardDragFrame({state, deltaYPixels, hasPeekStep, isDismissible, steps}) {
  const direction = deltaYPixels < 0 ? 'up' : 'down';
  const targetState = cardStateAfterSwipe({state, direction, hasPeekStep, isDismissible});
  if (targetState === state) return null;
  return interpolatedCardDragFrame(steps[state], steps[targetState], deltaYPixels, targetState);
}

// Flip has only Peek and Fullscreen: up opens, down closes Peek, and down from Fullscreen steps back to Peek.
export function flipCardDragFrame({state, deltaYPixels, isDismissible = true, steps}) {
  if (state === 'peek') {
    if (deltaYPixels >= 0 && !isDismissible) return null;
    const targetState = deltaYPixels < 0 ? 'fullscreen' : 'closed';
    return interpolatedCardDragFrame(steps[state], steps[targetState], deltaYPixels, targetState);
  }
  if (state === 'fullscreen' && deltaYPixels >= 0)
    return interpolatedCardDragFrame(steps.fullscreen, steps.peek, deltaYPixels, 'peek');
  return null;
}

// Velocity is measured over the recent part of a gesture, so a short final pause cannot hide a flick.
export function touchVelocityPixelsPerMillisecond(samples) {
  if (samples.length < 2) return 0;
  const first = samples[0];
  const last = samples[samples.length - 1];
  const elapsedMilliseconds = last.time - first.time;
  return elapsedMilliseconds > 0 ? (last.y - first.y) / elapsedMilliseconds : 0;
}

// A slow drag settles only after halfway; a flick settles one step in its own direction.
export function cardStateAfterDrag({
  state,
  deltaYPixels,
  velocityPixelsPerMillisecond,
  hasPeekStep,
  isDismissible,
  steps
}) {
  const isFlick = Math.abs(velocityPixelsPerMillisecond) >= CARD_FLICK_VELOCITY_PIXELS_PER_MILLISECOND;
  const movementPixels = isFlick ? velocityPixelsPerMillisecond : deltaYPixels;
  const direction = movementPixels < 0 ? 'up' : 'down';
  const targetState = cardStateAfterSwipe({state, direction, hasPeekStep, isDismissible});
  if (targetState === state || isFlick) return targetState;
  const travelPixels = Math.abs(steps[state].top - steps[targetState].top);
  return Math.abs(deltaYPixels) >= travelPixels / 2 ? targetState : state;
}

// A Flip pull asks for one of the same steps as the handle and Icon Button. A short slow pull is not an action;
// a flick moves a step from a short travel, just as it does on a phone.
export function flipCardActionAfterPull({
  state,
  deltaYPixels,
  velocityPixelsPerMillisecond,
  isDismissible = true
}) {
  const isFlick = Math.abs(velocityPixelsPerMillisecond) >= CARD_FLICK_VELOCITY_PIXELS_PER_MILLISECOND;
  if (!isFlick && Math.abs(deltaYPixels) < CARD_PULL_THRESHOLD_PIXELS) return null;
  const movementPixels = isFlick ? velocityPixelsPerMillisecond : deltaYPixels;
  if (movementPixels < 0) return state === 'peek' ? 'open' : null;
  if (state === 'peek') return isDismissible ? 'back' : null;
  return state === 'fullscreen' ? 'back' : null;
}

// Tapping Peek opens Fullscreen; the handle stays inert in Fullscreen.
export function flipCardStateAfterTap(state) {
  return state === 'peek' ? 'fullscreen' : state;
}

export function flipCardStateAfterClose(cardState) {
  const target = stateAfterBack({
    view: 'closed',
    isFlip: cardState === 'peek' || cardState === 'fullscreen',
    flipDockScreen: null,
    resultsCompacted: false,
    card: cardState === 'closed' ? null : {state: cardState, fromDock: false}
  });
  return target.card?.state ?? 'closed';
}

// A non-fullscreen card keeps its own right edge in map geometry so the desktop focus zone stays beside it.
export function detailsGeometryForMap(detailsRect, mapRect, {detailsTop, isFullscreenCard}) {
  if (!detailsRect || isFullscreenCard) return null;
  return {top: detailsTop - mapRect.top, right: detailsRect.right - mapRect.left};
}
