import path from 'node:path';
import {pinnedDataRoot} from '../tests/pinned-data.mjs';

// Uses the app pin unless a caller selects a candidate package explicitly.
export function resolveDataRoot() {
  if ('MAP_DATA_ROOT' in process.env && !process.env.MAP_DATA_ROOT) {
    throw new Error('MAP_DATA_ROOT is set but empty; it must resolve @ivanov-gv/map-data');
  }
  return process.env.MAP_DATA_ROOT ? path.resolve(process.env.MAP_DATA_ROOT) : pinnedDataRoot;
}
