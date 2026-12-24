// The states of the location button and what they are called. Pure: no DOM, storage or network.
import {positionActionLabel, positionStatusText} from '../shared/status-messages.js';

export const FOLLOW_MODE = Object.freeze({
  NONE: 'none',
  // The position stays in the middle of the map, whose direction does not change.
  CENTRED: 'centred',
  // The map tilts and turns, so the way ahead is always up, as in a GPS navigator.
  THIRD_PERSON: 'third-person'
});

const modeAfterPress = {
  [FOLLOW_MODE.NONE]: FOLLOW_MODE.CENTRED,
  [FOLLOW_MODE.CENTRED]: FOLLOW_MODE.THIRD_PERSON,
  [FOLLOW_MODE.THIRD_PERSON]: FOLLOW_MODE.NONE
};

export function nextFollowMode(mode) {
  return modeAfterPress[mode];
}

export function followIconId(mode) {
  return mode === FOLLOW_MODE.THIRD_PERSON ? 'i-third-person' : 'i-locate';
}

// Names what a press does and which state is on, so the button has no aria-pressed: it could not express three states.
export function followButtonLabel(mode, snapshot, hasExploredMap) {
  const actionByMode = {
    [FOLLOW_MODE.NONE]: positionActionLabel(snapshot.state),
    [FOLLOW_MODE.CENTRED]: 'Turn the map with me. The map follows you',
    [FOLLOW_MODE.THIRD_PERSON]: 'Stop following. The map turns with you'
  };
  return `${actionByMode[mode]}. ${positionStatusText(snapshot, hasExploredMap)}`;
}
