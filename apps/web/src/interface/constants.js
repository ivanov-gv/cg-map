// Named thresholds shared by the interface shell and its feature modules.

export const PHONE_CARD_INSET_PIXELS = 12;
export const PHONE_CARD_BOTTOM_GAP_PIXELS = 20;
export const PHONE_CARD_FULL_HEIGHT_RATIO = 1 / 3;
// Flip Peek keeps the 12 px gutter from its CSS; only the phone card leaves 20 px.
export const FLIP_CARD_BOTTOM_GAP_PIXELS = 12;
// Only the last moments of a gesture decide whether it was a flick.
export const FLICK_VELOCITY_WINDOW_MILLISECONDS = 100;
// A quick flick moves one step even when the finger barely travelled.
export const CARD_FLICK_VELOCITY_PIXELS_PER_MILLISECOND = 0.35;
// A slow pull or non-touch drag must cross this gap before it counts as an action.
export const CARD_PULL_THRESHOLD_PIXELS = 24;

export const DRAG_START_PIXELS = 6;
// One trackpad gesture fires many wheel events; it may change the card state only once.
export const WHEEL_GESTURE_MILLISECONDS = 600;
// A smaller gap can be browser chrome rather than an on-screen keyboard.
export const MINIMUM_KEYBOARD_HEIGHT_PIXELS = 100;
// The browser can deliver resize events after the media-query change; hold the fold reason through that burst.
export const DEVICE_CHANGE_SETTLE_MILLISECONDS = 100;
