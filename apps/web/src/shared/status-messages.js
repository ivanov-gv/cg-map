// What the location status lines say. Pure: no DOM, storage or network.
import {
  POSITION_APPROXIMATE_METRES,
  USABLE_POSITION_STATES,
  formatPositionAge,
  hasUsablePosition
} from './core.js';

export {USABLE_POSITION_STATES, hasUsablePosition};

// States the person must act on after asking for their location; each becomes a visible error.
export const FAILED_POSITION_STATES = [
  'denied',
  'unavailable',
  'timeout',
  'outside',
  'insecure',
  'unsupported'
];
// Asking for a position again cannot help in these states: something else has to change first.
export const BLOCKED_POSITION_STATES = ['denied', 'insecure', 'unsupported', 'outside'];
// States that always carry a fix inside the map, so the status already explains where the person is.
const LOCATED_POSITION_STATES = ['live', 'approximate', 'stale'];

// The location condition alone, for the status line and for errors. snapshot is PositionTracker's.
export function positionMessage({state, fix, age}) {
  const accuracy = fix ? `±${Math.round(fix.accuracy)} m` : '';
  const messages = {
    idle: 'Checking location…',
    insecure: 'Location needs a secure (HTTPS) page',
    unsupported: 'This browser cannot share location',
    prompt: 'Allow location to see where you are',
    acquiring: 'Finding your location…',
    live: `You are here · ${accuracy}`,
    approximate: `Approximate location · ${accuracy} (over ${POSITION_APPROXIMATE_METRES} m)`,
    stale: `Location not updating · last fix ${formatPositionAge(age ?? 0)} ago`,
    denied: 'Location blocked in browser settings',
    unavailable: 'Location unavailable · check device settings',
    timeout: 'No location fix within 15 s',
    outside: 'You are outside the map (Montenegro)'
  };
  return messages[state] ?? messages.unavailable;
}

// D-06: the status always names the location condition. Until the person explores, a map with no fix inside it shows
// the default view, and the status says so.
export function positionStatusText(snapshot, hasExplored) {
  const {state, fix} = snapshot;
  const hasFixInsideMap = fix && state !== 'outside';
  const isDefaultView = !hasExplored && !hasFixInsideMap && !LOCATED_POSITION_STATES.includes(state);
  return positionMessage(snapshot) + (isDefaultView ? ' · default view: Podgorica' : '');
}

// The badge's symbol: nothing for a live fix, '!' for any problem.
export function positionIndicator(state) {
  const indicators = {idle: '…', prompt: '?', acquiring: '…', approximate: '≈', stale: '◷', live: ''};
  return indicators[state] ?? '!';
}

// Returns 'Follow your location' when a fix is usable, 'Locate me' otherwise.
// While following, or away from the position, followButtonLabel() names the next press instead.
export function positionActionLabel(state) {
  return hasUsablePosition(state) ? 'Follow your location' : 'Locate me';
}
