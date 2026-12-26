// How route distances and durations read. Pure: no DOM, storage or network.
import {formatDistance} from './core.js';

const metresPerKilometre = 1000;
const secondsPerMinute = 60;
const minutesPerHour = 60;

// Routes are measured in metres; the rounding is the one every other distance uses.
export const formatRouteDistance = metres => formatDistance(metres / metresPerKilometre);

export function formatDuration(seconds) {
  const minutes = Math.max(1, Math.round(seconds / secondsPerMinute));
  if (minutes < minutesPerHour) return `${minutes} min`;
  const hours = Math.floor(minutes / minutesPerHour);
  const remainingMinutes = minutes % minutesPerHour;
  return remainingMinutes ? `${hours} h ${remainingMinutes} min` : `${hours} h`;
}
